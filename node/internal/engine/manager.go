package engine

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"os/exec"
	"strconv"
	"sync"
	"syscall"
	"time"

	"github.com/AlexZihaoXu/inference-v1/node/internal/config"
	"github.com/AlexZihaoXu/inference-v1/node/internal/logbuf"
)

// State of the engine.
type State string

const (
	Stopped  State = "stopped"
	Starting State = "starting"
	Ready    State = "ready"
	Draining State = "draining" // finishing running requests, refusing new ones
	Stopping State = "stopping"
	Failed   State = "failed"  // did not start, or exited on its own
	Tripped  State = "tripped" // stopped by the watchdog
	NoEngine State = "none"    // a proxy-only node (adapter "none"): there is no engine
)

// Errors for callers.
var (
	ErrUnavailable = errors.New("engine is not ready")
	ErrQueueFull   = errors.New("all slots are busy and the queue is full")
	ErrQueueWait   = errors.New("waited too long for a free slot")
	ErrBusy        = errors.New("another engine operation is running")
)

// ExitInfo describes how the engine process ended.
type ExitInfo struct {
	Time   time.Time `json:"time"`
	Code   int       `json:"code"`
	Signal string    `json:"signal,omitempty"`
	Reason string    `json:"reason"`
}

// Status is the engine state as the API shows it.
type Status struct {
	State           State      `json:"state"`
	Since           time.Time  `json:"since"`
	Adapter         string     `json:"adapter"`
	Engine          Info       `json:"engine"`
	Slots           int        `json:"slots"`
	MaxContext      int        `json:"max_context"`
	SlotsBusy       int        `json:"slots_busy"`
	Queued          int        `json:"queued"`
	Operation       string     `json:"operation,omitempty"`
	LastError       string     `json:"last_error,omitempty"`
	LastExit        *ExitInfo  `json:"last_exit,omitempty"`
	RestartRequired bool       `json:"restart_required"`
	StartedAt       *time.Time `json:"started_at,omitempty"`
	LastTrip        *Trip      `json:"last_trip,omitempty"`
}

type process struct {
	cmd    *exec.Cmd
	done   chan struct{}
	reason string // why we stopped it; "" if it exited on its own
}

type waiter struct{ ch chan error }

// Manager supervises one engine process.
type Manager struct {
	Adapter      Adapter
	Store        *config.Store
	Logs         *logbuf.Buffer
	Log          *slog.Logger
	StartTimeout time.Duration
	StopTimeout  time.Duration
	MaxQueue     int
	QueueTimeout time.Duration
	// Preflight returns a reason not to start (for example a watchdog limit already passed), or "".
	Preflight func() string
	// OnLaunch runs right after the process starts (the watchdog resets its swap baseline).
	OnLaunch func()
	// RestartLowRAM: after a stop for low RAM the engine starts again by itself (again.go), when FreeRAM (GiB) has shown for
	// AgainPause that it has room and KeepFreeGiB are left.
	RestartLowRAM bool
	FreeRAM       func() (float64, bool)
	KeepFreeGiB   float64
	AgainPause    time.Duration
	// OnSlots runs when a request takes a slot or leaves it. The manager is locked meanwhile: it may not wait or call back.
	OnSlots func()

	mu        sync.Mutex
	state     State
	since     time.Time
	op        string
	opDone    chan struct{}
	proc      *process
	lastError string
	lastExit  *ExitInfo
	startedAt *time.Time
	info      Info
	slots     int
	maxCtx    int
	busy      int
	away      int // requests that wait inside the engine for a slot that is large enough
	waiters   []*waiter
	report    *SlotReport
	reportAt  time.Time
	runCtx    context.Context
	runCancel context.CancelFunc
	recent    *Recent
	trip      *Trip
	again     again
}

// Init prepares the manager; call once before use.
func (m *Manager) Init() {
	m.state, m.since = Stopped, time.Now().UTC()
	if m.Adapter.Name() == "none" {
		m.state = NoEngine
	}
	m.runCtx, m.runCancel = context.WithCancel(context.Background())
	m.runCancel()
	m.recent = NewRecent(20)
	if m.AgainPause == 0 {
		m.AgainPause = 15 * time.Second
	}
	if m.Log == nil {
		m.Log = slog.Default()
	}
	s := m.Store.Get().Active
	m.slots, m.maxCtx = m.Adapter.Capacity(s)
}

func (m *Manager) setState(s State) {
	m.state, m.since = s, time.Now().UTC()
}

// Status returns the current state.
func (m *Manager) Status() Status {
	m.mu.Lock()
	defer m.mu.Unlock()
	var trip *Trip
	if m.trip != nil {
		t := *m.trip // it changes
		trip = &t
	}
	return Status{
		State: m.state, Since: m.since, Adapter: m.Adapter.Name(), Engine: m.info,
		Slots: m.slots, MaxContext: m.maxCtx, SlotsBusy: min(m.busy, m.slots), Queued: len(m.waiters) + m.away,
		Operation: m.op, LastError: m.lastError, LastExit: m.lastExit, StartedAt: m.startedAt,
		RestartRequired: m.Store.Get().Pending != nil, LastTrip: trip,
	}
}

// Recent returns recent request speeds.
func (m *Manager) Recent() *Recent { return m.recent }

// Place is a request's place among those the engine works on. Release must be called when the request ends.
type Place struct {
	Ctx context.Context // cancelled when the engine stops, or when the request waited too long inside the engine

	m      *Manager
	cancel context.CancelCauseFunc
	stop   func() bool
	mu     sync.Mutex
	timer  *time.Timer // running while the request waits inside the engine
	done   bool
}

// Release gives the place back; more than once is fine.
func (p *Place) Release() {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.done {
		return
	}
	p.done = true
	p.stop()
	p.cancel(nil)
	if p.timer != nil {
		p.timer.Stop()
		p.m.count(0, -1)
		return
	}
	p.m.count(-1, 0)
}

// Wait says that the request waits inside the engine (on), for a slot that is large enough for it, or no longer does.
// Meanwhile another request can have its place: one that fits in a slot that is free.
func (p *Place) Wait(on bool) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.done || on == (p.timer != nil) {
		return
	}
	if on {
		p.timer = time.AfterFunc(p.m.QueueTimeout, func() { p.cancel(ErrQueueWait) })
		p.m.count(-1, 1)
		return
	}
	p.timer.Stop()
	p.timer = nil
	p.m.count(1, -1) // for a moment there can be one more than slots: the engine lets that one wait
}

// maxAway is how many requests may wait inside the engine: each keeps a connection open there, and it has a few more
// than this (slots + 28). Others wait here meanwhile.
const maxAway = 24

// Acquire waits for a free slot and returns the request's place. onQueue (may be nil) runs once if the request has to
// wait, before it starts waiting, so a streaming reply can send its headers and keep-alives.
func (m *Manager) Acquire(ctx context.Context, onQueue func()) (*Place, error) {
	m.mu.Lock()
	if m.state != Ready {
		m.mu.Unlock()
		return nil, ErrUnavailable
	}
	if m.busy < m.slots && m.away < maxAway && len(m.waiters) == 0 {
		m.busy++
		m.slotsChanged()
		return m.grant(ctx), nil
	}
	if len(m.waiters)+m.away >= m.MaxQueue {
		m.mu.Unlock()
		return nil, ErrQueueFull
	}
	w := &waiter{ch: make(chan error, 1)}
	m.waiters = append(m.waiters, w)
	m.mu.Unlock()
	if onQueue != nil {
		onQueue()
	}

	timer := time.NewTimer(m.QueueTimeout)
	defer timer.Stop()
	var cause error
	select {
	case err := <-w.ch:
		if err != nil {
			return nil, err
		}
		m.mu.Lock()
		return m.grant(ctx), nil
	case <-ctx.Done():
		cause = ctx.Err()
	case <-timer.C:
		cause = ErrQueueWait
	}
	m.mu.Lock()
	for i, x := range m.waiters {
		if x == w {
			m.waiters = append(m.waiters[:i], m.waiters[i+1:]...)
			m.mu.Unlock()
			return nil, cause
		}
	}
	m.mu.Unlock()
	if err := <-w.ch; err == nil { // a slot was handed over just as we gave up: give it back
		m.count(-1, 0)
	}
	return nil, cause
}

// grant is called with m.mu held and a slot counted in m.busy; it unlocks.
func (m *Manager) grant(ctx context.Context) *Place {
	run := m.runCtx
	m.mu.Unlock()
	rctx, cancel := context.WithCancelCause(ctx)
	return &Place{Ctx: rctx, m: m, cancel: cancel, stop: context.AfterFunc(run, func() { cancel(nil) })}
}

// SlotReport is what the running engine says of its slots, at most a second old; nil when it does not say.
func (m *Manager) SlotReport() *SlotReport {
	ad, ok := m.Adapter.(SlotReporter)
	m.mu.Lock()
	if !ok || (m.state != Ready && m.state != Draining) {
		m.mu.Unlock()
		return nil
	}
	if time.Since(m.reportAt) < time.Second {
		defer m.mu.Unlock()
		return m.report
	}
	m.reportAt = time.Now() // others get the last one meanwhile
	run := m.runCtx
	m.mu.Unlock()
	ctx, cancel := context.WithTimeout(run, time.Second)
	defer cancel()
	r, err := ad.SlotReport(ctx)
	if err != nil {
		r = nil
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.runCtx == run {
		m.report = r
	}
	return r
}

// count changes how many requests the engine works on and how many wait inside it, and lets the next ones in.
func (m *Manager) count(busy, away int) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.busy += busy
	m.away += away
	for len(m.waiters) > 0 && m.state == Ready && m.busy < m.slots && m.away < maxAway {
		w := m.waiters[0]
		m.waiters = m.waiters[1:]
		m.busy++
		w.ch <- nil
	}
	m.slotsChanged()
}

func (m *Manager) slotsChanged() {
	if m.OnSlots != nil {
		m.OnSlots()
	}
}

// failWaiters is called with m.mu held.
func (m *Manager) failWaiters() {
	for _, w := range m.waiters {
		w.ch <- ErrUnavailable
	}
	m.waiters = nil
}

// beginOp marks an operation as running. Called with m.mu held.
func (m *Manager) beginOp(name string) error {
	if m.op != "" {
		return ErrBusy
	}
	m.op, m.opDone = name, make(chan struct{})
	return nil
}

func (m *Manager) endOp() {
	m.mu.Lock()
	m.op = ""
	close(m.opDone)
	m.mu.Unlock()
}

// Wait blocks until the running operation (if any) ends.
func (m *Manager) Wait() {
	m.mu.Lock()
	ch := m.opDone
	m.mu.Unlock()
	if ch != nil {
		<-ch
	}
}

// Start starts the engine in the background with the pending settings (or the active ones).
func (m *Manager) Start() error {
	if m.Adapter.Name() == "none" {
		return ErrNoEngine
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.proc != nil {
		return fmt.Errorf("engine is already %s", m.state)
	}
	if err := m.beginOp("start"); err != nil {
		return err
	}
	m.noAgain()
	go func() {
		defer m.endOp()
		m.doStart()
	}()
	return nil
}

// Stop drains (up to drain), then stops the engine, in the background.
func (m *Manager) Stop(drain time.Duration) error {
	if m.Adapter.Name() == "none" {
		return ErrNoEngine
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.callOff("stopped by admin") {
		return nil
	}
	if m.proc == nil {
		return fmt.Errorf("engine is not running (%s)", m.state)
	}
	if err := m.beginOp("stop"); err != nil {
		return err
	}
	go func() {
		defer m.endOp()
		m.doStop(drain, "stopped by admin")
	}()
	return nil
}

// Restart drains, stops and starts again; pending settings take effect.
func (m *Manager) Restart(drain time.Duration) error {
	if m.Adapter.Name() == "none" {
		return ErrNoEngine
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := m.beginOp("restart"); err != nil {
		return err
	}
	m.noAgain()
	running := m.proc != nil
	go func() {
		defer m.endOp()
		if running {
			m.doStop(drain, "restarted by admin")
		}
		m.doStart()
	}()
	return nil
}

// Shutdown stops the engine and waits; for node exit.
func (m *Manager) Shutdown(drain time.Duration) {
	m.mu.Lock()
	m.again.closed = true
	m.callOff("node shutting down")
	m.mu.Unlock()
	m.Wait()
	m.mu.Lock()
	running := m.proc != nil
	if running {
		_ = m.beginOp("shutdown")
	}
	m.mu.Unlock()
	if running {
		m.doStop(drain, "node shutting down")
		m.endOp()
	}
}

func (m *Manager) doStart() {
	st := m.Store.Get()
	cand := st.Active
	if st.Pending != nil {
		cand = st.Pending
	}
	if m.Preflight != nil {
		if reason := m.Preflight(); reason != "" {
			m.mu.Lock()
			m.setState(Failed)
			m.lastError = "not started: " + reason
			m.mu.Unlock()
			m.Log.Warn("engine start refused", "reason", reason)
			return
		}
	}
	err := m.launch(cand)
	if err == nil {
		_, _ = m.Store.Update(func(s *config.SettingsState) error {
			s.Active, s.LastGood, s.Pending = cand, cand, nil
			return nil
		})
		return
	}
	m.mu.Lock()
	tripped := m.state == Tripped
	m.mu.Unlock()
	if tripped {
		return
	}
	m.Log.Error("engine did not start", "error", err.Error())
	if st.LastGood == nil || config.Equal(cand, st.LastGood) {
		_, _ = m.Store.Update(func(s *config.SettingsState) error {
			s.LastFailed = &config.FailedRecord{Settings: cand, Error: err.Error(), Time: time.Now().UTC()}
			return nil
		})
		m.mu.Lock()
		m.setState(Failed)
		m.lastError = err.Error()
		m.mu.Unlock()
		return
	}
	m.Log.Warn("rolling back to the last working settings")
	_, _ = m.Store.Update(func(s *config.SettingsState) error {
		s.LastFailed = &config.FailedRecord{Settings: cand, Error: err.Error(), Time: time.Now().UTC()}
		s.Pending, s.Active = nil, s.LastGood
		return nil
	})
	if err2 := m.launch(st.LastGood); err2 != nil {
		m.mu.Lock()
		if m.state != Tripped {
			m.setState(Failed)
			m.lastError = fmt.Sprintf("new settings failed (%v); last working settings failed too (%v)", err, err2)
		}
		m.mu.Unlock()
		return
	}
	m.mu.Lock()
	m.lastError = "new settings failed and were rolled back: " + err.Error()
	m.mu.Unlock()
}

// launch starts the process and waits until it is healthy.
func (m *Manager) launch(settings map[string]any) error {
	l, err := m.Adapter.Launch(settings)
	if err != nil {
		return err
	}
	if l.Port > 0 {
		ln, err := net.Listen("tcp", net.JoinHostPort("127.0.0.1", strconv.Itoa(l.Port)))
		if err != nil {
			return fmt.Errorf("engine port %d is already in use by another program", l.Port)
		}
		ln.Close()
	}
	free, measured := m.freeRAM()
	cmd := exec.Command(l.Path, l.Args...)
	cmd.Env, cmd.Dir = l.Env, l.Dir
	w := m.Logs.Writer("engine")
	cmd.Stdout, cmd.Stderr = w, w
	// Own process group, so stop reaches every child; killed if the node dies.
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true, Pdeathsig: syscall.SIGKILL}

	m.mu.Lock()
	m.setState(Starting)
	m.lastError = ""
	m.again.wanted = false
	if m.trip != nil {
		m.trip.Restarts = false
	}
	m.mu.Unlock()
	if err := cmd.Start(); err != nil {
		return fmt.Errorf("could not start the engine: %w", err)
	}
	p := &process{cmd: cmd, done: make(chan struct{})}
	m.mu.Lock()
	m.proc = p
	m.mu.Unlock()
	m.Log.Info("engine process started", "pid", cmd.Process.Pid, "adapter", m.Adapter.Name())
	go m.reap(p)
	if m.OnLaunch != nil {
		m.OnLaunch()
	}

	deadline := time.Now().Add(m.StartTimeout)
	tick := time.NewTicker(500 * time.Millisecond)
	defer tick.Stop()
	for {
		select {
		case <-p.done:
			return fmt.Errorf("engine exited while starting: %s", exitText(cmd))
		case <-tick.C:
		}
		hctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		err := m.Adapter.Health(hctx)
		cancel()
		if err == nil {
			break
		}
		if time.Now().After(deadline) {
			m.kill(p, "start timed out", false)
			<-p.done
			return fmt.Errorf("engine not healthy after %s: %v", m.StartTimeout, err)
		}
	}
	ictx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	info := m.Adapter.Info(ictx)
	cancel()
	slots, maxCtx := m.Adapter.Capacity(settings)
	left, ok := m.freeRAM()
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.proc != p { // stopped or tripped meanwhile
		return errors.New("engine stopped while starting")
	}
	if measured && ok {
		m.again.took = max(0, free-left)
	}
	now := time.Now().UTC()
	m.info, m.slots, m.maxCtx, m.startedAt = info, slots, maxCtx, &now
	m.report, m.reportAt = nil, time.Time{}
	m.runCtx, m.runCancel = context.WithCancel(context.Background())
	m.setState(Ready)
	m.Log.Info("engine ready", "engine", info.Name, "version", info.Version, "slots", slots, "max_context", maxCtx)
	return nil
}

// reap waits for the process and records how it ended.
func (m *Manager) reap(p *process) {
	_ = p.cmd.Wait()
	m.mu.Lock()
	defer m.mu.Unlock()
	close(p.done)
	if m.proc != p {
		return
	}
	m.proc = nil
	reason := p.reason
	if reason == "" {
		reason = "exited on its own"
	}
	m.lastExit = &ExitInfo{Time: time.Now().UTC(), Reason: reason}
	if ws, ok := p.cmd.ProcessState.Sys().(syscall.WaitStatus); ok {
		m.lastExit.Code = ws.ExitStatus()
		if ws.Signaled() {
			m.lastExit.Signal = ws.Signal().String()
		}
	}
	m.runCancel()
	m.failWaiters()
	m.startedAt = nil
	switch m.state {
	case Ready, Draining, Starting:
		if p.reason == "" {
			m.setState(Failed)
			m.lastError = "engine " + exitText(p.cmd)
		}
	}
	m.Log.Warn("engine process ended", "reason", reason, "status", exitText(p.cmd))
}

func exitText(cmd *exec.Cmd) string {
	if cmd.ProcessState == nil {
		return "still running"
	}
	return cmd.ProcessState.String()
}

// kill signals the process group: SIGKILL when hard, else SIGTERM and SIGKILL after StopTimeout.
func (m *Manager) kill(p *process, reason string, hard bool) {
	m.mu.Lock()
	if p.reason == "" {
		p.reason = reason
	}
	m.mu.Unlock()
	pgid := -p.cmd.Process.Pid
	if hard {
		_ = syscall.Kill(pgid, syscall.SIGKILL)
		return
	}
	_ = syscall.Kill(pgid, syscall.SIGTERM)
	go func() {
		select {
		case <-p.done:
		case <-time.After(m.StopTimeout):
			_ = syscall.Kill(pgid, syscall.SIGKILL)
		}
	}()
}

func (m *Manager) doStop(drain time.Duration, reason string) {
	m.mu.Lock()
	p := m.proc
	if p == nil {
		m.mu.Unlock()
		return
	}
	m.setState(Draining)
	m.failWaiters()
	m.mu.Unlock()
	m.Log.Info("draining", "timeout", drain.String())
	deadline := time.Now().Add(drain)
	for {
		m.mu.Lock()
		busy := m.busy + m.away
		m.mu.Unlock()
		if busy == 0 || time.Now().After(deadline) {
			if busy > 0 {
				m.Log.Warn("drain timed out; cancelling running requests", "running", busy)
			}
			break
		}
		time.Sleep(100 * time.Millisecond)
	}
	m.mu.Lock()
	m.runCancel()
	m.setState(Stopping)
	m.mu.Unlock()
	m.kill(p, reason, false)
	<-p.done
	m.mu.Lock()
	if m.state == Stopping {
		m.setState(Stopped)
	}
	m.mu.Unlock()
}

// Trip stops the engine at once for the watchdog. With lowRAM by SIGKILL, as freeing memory can't wait, and then it may
// start again by itself.
func (m *Manager) Trip(reason string, lowRAM bool) bool {
	m.mu.Lock()
	p := m.proc
	if p == nil {
		m.mu.Unlock()
		return false
	}
	m.setState(Tripped)
	m.lastError = "stopped by the watchdog: " + reason
	m.trip = &Trip{Time: time.Now().UTC(), Reason: reason, LowRAM: lowRAM}
	m.again.wanted = false
	// Not when somebody is stopping it already.
	if lowRAM && p.reason == "" && m.op != "stop" && m.op != "shutdown" && m.again.off == "" {
		m.lastError += m.planAgain()
	}
	restarts := m.trip.Restarts
	m.runCancel()
	m.failWaiters()
	m.mu.Unlock()
	m.Log.Error("watchdog stopped the engine", "reason", reason, "hard", lowRAM, "restarts", restarts)
	m.kill(p, "watchdog: "+reason, lowRAM)
	return true
}

// Running reports whether an engine process exists.
func (m *Manager) Running() bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.proc != nil
}

// Recent keeps the speeds of the last requests.
type Recent struct {
	mu    sync.Mutex
	items []Timings
	n     int
	total uint64
	fails uint64
}

// NewRecent keeps the last n requests.
func NewRecent(n int) *Recent { return &Recent{n: n} }

// Add records a finished request.
func (r *Recent) Add(t Timings) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.total++
	r.items = append(r.items, t)
	if len(r.items) > r.n {
		r.items = r.items[1:]
	}
}

// Fail counts a failed request.
func (r *Recent) Fail() {
	r.mu.Lock()
	r.total++
	r.fails++
	r.mu.Unlock()
}

// Speeds is the token-weighted prompt and write speed over recent requests.
type Speeds struct {
	Requests      int      `json:"requests"`
	PromptTokS    *float64 `json:"prompt_tok_s"`
	WriteTokS     *float64 `json:"write_tok_s"`
	RequestsTotal uint64   `json:"requests_total"`
	FailedTotal   uint64   `json:"failed_total"`
}

// Speeds sums the window.
func (r *Recent) Speeds() Speeds {
	r.mu.Lock()
	defer r.mu.Unlock()
	var pn, pd, wn, wd float64
	for _, t := range r.items {
		if t.PromptN > 0 && t.PromptMs > 0 {
			pn += float64(t.PromptN)
			pd += t.PromptMs
		}
		if t.PredictedN > 0 && t.PredictedMs > 0 {
			wn += float64(t.PredictedN)
			wd += t.PredictedMs
		}
	}
	s := Speeds{Requests: len(r.items), RequestsTotal: r.total, FailedTotal: r.fails}
	if pd > 0 {
		v := round2(pn * 1000 / pd)
		s.PromptTokS = &v
	}
	if wd > 0 {
		v := round2(wn * 1000 / wd)
		s.WriteTokS = &v
	}
	return s
}

func round2(v float64) float64 { return float64(int64(v*100+0.5)) / 100 }
