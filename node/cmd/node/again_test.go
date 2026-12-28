package main

import (
	"strings"
	"testing"
	"time"

	"github.com/AlexZihaoXu/inference-v1/node/internal/config"
	"github.com/AlexZihaoXu/inference-v1/node/internal/engine"
)

const gib = 1 << 20 // in kB, as /proc/meminfo has it

func (h *harness) freeGiB(n uint64) { h.fx.SetMemory(48*gib, n*gib, 8*gib, 8*gib) }

// until checks as the watchdog does, round after round, until the engine is in this state.
func (h *harness) until(s engine.State) engine.Status {
	h.t.Helper()
	for end := time.Now().Add(8 * time.Second); time.Now().Before(end); time.Sleep(10 * time.Millisecond) {
		h.node.Watchdog.Check()
		if st := h.node.Engine.Status(); st.State == s && (s == engine.Ready || !h.node.Engine.Running()) {
			h.node.Engine.Wait()
			return h.node.Engine.Status()
		}
	}
	h.t.Fatalf("never %s: %+v", s, h.node.Engine.Status())
	return engine.Status{}
}

// rounds: so many checks, in which nothing may start.
func (h *harness) staysOff(why string) {
	h.t.Helper()
	for i := 0; i < 30; i++ {
		h.node.Watchdog.Check()
		if h.node.Engine.Running() || h.node.Engine.Status().Operation != "" {
			h.t.Fatalf("started again: %s", why)
		}
		time.Sleep(5 * time.Millisecond)
	}
}

func lowRAM(t *testing.T, o opts) *harness {
	t.Helper()
	h := newHarness(t, o)
	h.node.Engine.AgainPause = time.Millisecond
	h.freeGiB(1)
	h.until(engine.Tripped)
	return h
}

func TestStartsAgainAfterLowRAM(t *testing.T) {
	h := lowRAM(t, opts{})
	trip := func() map[string]any {
		_, m := h.do("GET", "/v1/node/load", h.inf, nil)
		l, _ := m["last_trip"].(map[string]any)
		return l
	}
	if l := trip(); l["low_ram"] != true || l["restarts"] != true || l["time"] == nil || !strings.HasPrefix(l["reason"].(string), "RAM floor") {
		t.Fatalf("load: %v", l)
	}
	if st := h.node.Engine.Status(); !strings.HasSuffix(st.LastError, "; it starts again by itself when 3.5 GiB are free") {
		t.Fatalf("last_error: %q", st.LastError)
	}
	h.freeGiB(3) // enough for the watchdog, too little for a start by itself
	h.staysOff("RAM is still short")
	h.fx.SetGPUTemps(60, 110, 80)
	h.freeGiB(30)
	h.staysOff("the card is too hot")
	h.fx.SetGPUTemps(60, 70, 80)

	// What an admin saved for the next restart still waits for one.
	s := h.node.Engine.Store.Get().Active
	s["ctx"] = 16384.0
	if resp, m := h.do("PUT", "/v1/admin/settings", h.adm, map[string]any{"settings": s}); resp.StatusCode != 200 {
		t.Fatalf("settings: %v", m)
	}
	if st := h.until(engine.Ready); st.MaxContext != 8192 || !st.RestartRequired || st.LastError != "" || st.LastTrip == nil || st.LastTrip.Restarts {
		t.Fatalf("back: %+v %+v", st, st.LastTrip)
	}
	if resp, _ := h.do("POST", "/v1/chat/completions", h.inf, chatBody("hi", nil)); resp.StatusCode != 200 {
		t.Fatal("not serving")
	}
	// Admins' starts and stops are as ever.
	if resp, _ := h.do("POST", "/v1/admin/engine/stop", h.adm, nil); resp.StatusCode != 202 {
		t.Fatal("stop")
	}
	h.node.Engine.Wait()
	h.staysOff("an admin stopped it")
}

func TestStaysOffAfterOtherTrips(t *testing.T) {
	h := newHarness(t, opts{})
	h.node.Engine.AgainPause = time.Millisecond
	h.fx.SetGPUTemps(60, 110, 80)
	h.until(engine.Tripped)
	h.fx.SetGPUTemps(60, 70, 80)
	h.staysOff("it was too hot")
	if l := h.node.Engine.Status().LastTrip; l == nil || l.LowRAM || l.Restarts {
		t.Fatalf("last trip: %+v", l)
	}

	h = lowRAM(t, opts{cfgHook: func(c *config.Config) { c.Watchdog.RestartOnLowRAM = false }})
	h.freeGiB(30)
	h.staysOff("it's turned off")
	if st := h.node.Engine.Status(); st.LastTrip.Restarts || strings.Contains(st.LastError, ";") {
		t.Fatalf("turned off: %+v", st)
	}
}

func TestAdminStopIsNotUndone(t *testing.T) {
	h := lowRAM(t, opts{})
	if resp, _ := h.do("POST", "/v1/admin/engine/stop", h.adm, nil); resp.StatusCode != 202 {
		t.Fatalf("stop while it waits: %d", resp.StatusCode)
	}
	h.freeGiB(30)
	h.staysOff("an admin stopped it while it waited")
	if st := h.node.Engine.Status(); st.State != engine.Stopped || st.LastTrip.Restarts {
		t.Fatalf("stopped: %+v", st)
	}

	h = newHarness(t, opts{})
	h.node.Engine.AgainPause = time.Millisecond
	h.cfg.Engine.Env["FAKE_START_MS"] = "3000"
	h.freeGiB(1)
	h.until(engine.Tripped)
	h.freeGiB(30)
	for !h.node.Engine.Running() {
		h.node.Watchdog.Check()
		time.Sleep(5 * time.Millisecond)
	}
	if resp, _ := h.do("POST", "/v1/admin/engine/stop", h.adm, nil); resp.StatusCode != 202 {
		t.Fatalf("stop during its own start: %d", resp.StatusCode)
	}
	h.node.Engine.Wait()
	if st := h.node.Engine.Status(); st.State != engine.Stopped || st.LastExit.Reason != "stopped by admin" {
		t.Fatalf("stopped: %+v %+v", st, st.LastExit)
	}
	h.staysOff("an admin stopped it while it started")

	// From then on an admin's start is like any other, and so is the next trip.
	h.cfg.Engine.Env["FAKE_START_MS"] = "0"
	h.start()
	h.freeGiB(1)
	if h.until(engine.Tripped); !h.node.Engine.Status().LastTrip.Restarts {
		t.Fatal("the next one counts again")
	}
}

func TestStartsAgainOnlySoOften(t *testing.T) {
	h := lowRAM(t, opts{})
	for i := 0; i < 3; i++ {
		h.freeGiB(30)
		h.until(engine.Ready)
		h.freeGiB(1)
		h.until(engine.Tripped)
	}
	h.freeGiB(30)
	h.staysOff("three times in an hour is all")
	if st := h.node.Engine.Status(); st.LastTrip.Restarts || !strings.Contains(st.LastError, "; it stays off, after 3 starts") {
		t.Fatalf("gave up: %+v", st)
	}
	h.start() // a person does it, and it counts anew
	h.freeGiB(1)
	h.until(engine.Tripped)
	h.freeGiB(30)
	h.until(engine.Ready)
}

func TestFailedStartIsTriedAgain(t *testing.T) {
	h := lowRAM(t, opts{})
	h.cfg.Engine.Env["FAKE_FAIL_CTX"] = "8192"
	h.freeGiB(30)
	st := h.until(engine.Failed)
	if !st.LastTrip.Restarts || !strings.Contains(st.LastError, "exited while starting") || !strings.Contains(st.LastError, "; it starts again") {
		t.Fatalf("failed: %+v", st)
	}
	delete(h.cfg.Engine.Env, "FAKE_FAIL_CTX")
	h.until(engine.Ready)
}

func TestTripWhileStarting(t *testing.T) {
	h := newHarness(t, opts{noStart: true})
	h.node.Engine.AgainPause = time.Millisecond
	h.cfg.Engine.Env["FAKE_START_MS"] = "700"
	if err := h.node.Engine.Start(); err != nil {
		t.Fatal(err)
	}
	for !h.node.Engine.Running() {
		time.Sleep(5 * time.Millisecond)
	}
	h.freeGiB(1)
	h.until(engine.Tripped)
	h.freeGiB(30)
	h.until(engine.Ready)
}

func TestNeedsWhatItTookLastTime(t *testing.T) {
	h := newHarness(t, opts{noStart: true})
	free := 40.0
	h.node.Engine.FreeRAM = func() (float64, bool) { f := free; free = 10; return f, true } // it takes 30 GiB
	h.node.Engine.AgainPause = time.Millisecond
	h.start()
	h.freeGiB(1)
	if st := h.until(engine.Tripped); !strings.HasSuffix(st.LastError, "when 33.5 GiB are free") {
		t.Fatalf("last_error: %q", st.LastError)
	}
	h.freeGiB(30)
	free = 33
	h.node.Engine.FreeRAM = func() (float64, bool) { return free, true }
	h.staysOff("33 GiB are too little")
	free = 34
	h.until(engine.Ready)
}
