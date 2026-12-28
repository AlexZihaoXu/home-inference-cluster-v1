package engine

import (
	"fmt"
	"time"
)

// After the watchdog stopped the engine because RAM ran low, the node starts it again by itself: the RAM comes back with
// the engine's end, or when another program is done. Nothing else is started again: heat or a full disk need a person.

// How often it does that, before it leaves the engine off for a person to look at.
const (
	againPerHour    = 3
	againPerSixHour = 6
)

// Trip is the watchdog's last stop, as the API shows it.
type Trip struct {
	Time   time.Time `json:"time"`
	Reason string    `json:"reason"`
	LowRAM bool      `json:"low_ram"`
	// Restarts: the engine is off, and the node starts it again by itself once there is enough RAM.
	Restarts bool `json:"restarts"`
}

// RAMNeeder is an adapter that knows from its settings how much RAM the engine takes.
type RAMNeeder interface {
	// NeedsRAM in GiB; 0: these settings don't say it.
	NeedsRAM(settings map[string]any) float64
}

// again is what the manager remembers for it. All of it is guarded by Manager.mu and forgotten when the node ends.
type again struct {
	wanted bool        // the engine is off and should start again
	roomAt time.Time   // since when there is enough RAM; zero: there isn't
	tries  []time.Time // when it was started by itself, in the last six hours
	own    bool        // such a start is running
	off    string      // why that start is to end at once: an admin stopped it meanwhile
	closed bool        // the node ends
	took   float64     // RAM that was gone when the engine was ready, GiB
}

// mayAgain tells whether one more start is allowed, and how many there were in the last hour. m.mu is held.
func (m *Manager) mayAgain(now time.Time) (bool, int) {
	hour, six := 0, m.again.tries[:0]
	for _, t := range m.again.tries {
		if now.Sub(t) < 6*time.Hour {
			six = append(six, t)
		}
		if now.Sub(t) < time.Hour {
			hour++
		}
	}
	m.again.tries = six
	return m.RestartLowRAM && !m.again.closed && hour < againPerHour && len(six) < againPerSixHour, hour
}

// planAgain is called when low RAM, or a start of our own that failed, left the engine off. It returns what to say about
// it. m.mu is held.
func (m *Manager) planAgain() string {
	if !m.RestartLowRAM || m.again.closed {
		return ""
	}
	ok, _ := m.mayAgain(time.Now())
	m.again.wanted, m.again.roomAt = ok, time.Time{}
	if m.trip != nil {
		m.trip.Restarts = ok
	}
	if !ok {
		return fmt.Sprintf("; it stays off, after %d starts by itself in 6 hours", len(m.again.tries))
	}
	return fmt.Sprintf("; it starts again by itself when %.1f GiB are free", m.needGiB())
}

// noAgain: a person decides from here on. m.mu is held.
func (m *Manager) noAgain() {
	m.again.wanted, m.again.tries = false, nil
	if m.trip != nil {
		m.trip.Restarts = false
	}
}

// needGiB is how much RAM has to be free for a start by itself: what the engine takes, by its settings or else as measured
// at its last start, and what the watchdog wants to see left. m.mu is held.
func (m *Manager) needGiB() float64 {
	need := m.again.took
	if a, ok := m.Adapter.(RAMNeeder); ok {
		if n := a.NeedsRAM(m.Store.Get().Active); n > 0 {
			need = n
		}
	}
	return need + m.KeepFreeGiB
}

func (m *Manager) freeRAM() (float64, bool) {
	if m.FreeRAM == nil {
		return 0, false
	}
	return m.FreeRAM()
}

// StartAgain starts the engine if it's off for low RAM and enough has been free for a while. The watchdog calls it every
// round in which no engine runs.
func (m *Manager) StartAgain() {
	m.mu.Lock()
	waits := m.again.wanted && m.op == "" && m.proc == nil
	m.mu.Unlock()
	if !waits {
		return
	}
	free, ok := m.freeRAM()
	// Whatever else would refuse a start (heat, a full disk) is waited for too.
	ok = ok && (m.Preflight == nil || m.Preflight() == "")

	m.mu.Lock()
	defer m.mu.Unlock()
	if !m.again.wanted || m.op != "" || m.proc != nil {
		return // an admin was faster
	}
	now := time.Now()
	if !ok || free < m.needGiB() {
		m.again.roomAt = time.Time{}
		return
	}
	if m.again.roomAt.IsZero() {
		m.again.roomAt = now
	}
	may, hour := m.mayAgain(now)
	// Each further one within an hour waits four times as long.
	if !may || now.Sub(m.again.roomAt) < m.AgainPause<<(2*hour) || m.beginOp("start") != nil {
		return
	}
	m.again.own = true
	m.again.tries = append(m.again.tries, now)
	m.Log.Info("starting the engine again after low RAM", "free_gib", round2(free), "starts_in_6h", len(m.again.tries))
	go func() {
		defer m.endOp()
		m.doStartAgain()
	}()
}

// doStartAgain brings back what ran before. Settings that wait for a restart stay for the admin who saved them.
func (m *Manager) doStartAgain() {
	err := m.launch(m.Store.Get().Active)
	m.mu.Lock()
	off := m.again.off
	if off == "" {
		m.again.own = false
		if err != nil && m.state != Tripped { // else Trip has planned the next one
			m.setState(Failed)
			m.lastError = err.Error() + m.planAgain()
			m.Log.Error("engine did not start again", "error", m.lastError)
		}
		m.mu.Unlock()
		return
	}
	m.mu.Unlock()
	m.doStop(0, off) // if it got ready in the same moment
	m.mu.Lock()
	m.again.own, m.again.off = false, ""
	m.setState(Stopped)
	m.lastError = ""
	m.mu.Unlock()
}

// callOff keeps the engine off when it's only off, or about to run, because of a start by itself. False: neither is so.
// m.mu is held.
func (m *Manager) callOff(reason string) bool {
	waited, own := m.again.wanted, m.again.own
	m.noAgain()
	switch {
	case own:
		m.again.off = reason
		if p := m.proc; p != nil {
			go m.kill(p, reason, false)
		}
	case waited && m.op == "" && m.proc == nil:
		m.setState(Stopped)
		m.lastError = ""
	default:
		return false
	}
	return true
}
