// Package watchdog stops the engine before the machine gets into trouble.
//
// It is a port of the experiments' guard.py, with the same limits. Two readings in a row past a limit stop the
// engine; the RAM floor stops it at once. RAM trips use SIGKILL (freeing memory cannot wait), the others SIGTERM.
// After a stop for low RAM the engine starts again by itself when there is enough (engine/again.go); after any other it
// stays off until a person starts it.
// It only ever stops the engine the node started. It never touches the GPU power limit or the fan.
package watchdog

import (
	"fmt"
	"log/slog"
	"sync"
	"time"

	"github.com/AlexZihaoXu/inference-v1/node/internal/config"
	"github.com/AlexZihaoXu/inference-v1/node/internal/stats"
)

// Event is a warning or a trip.
type Event struct {
	Time   time.Time `json:"time"`
	Level  string    `json:"level"` // "warning" or "trip"
	Reason string    `json:"reason"`
	Hard   bool      `json:"hard,omitempty"`
}

// Reading is what one check looked at.
type Reading struct {
	RAMAvailGiB   float64
	SwapUsedGiB   float64
	HaveRAM       bool
	EdgeC         *float64
	HotspotC      *float64
	VRAMC         *float64
	Disks         []stats.Disk
	DiskCheckedAt bool
}

// Stopper is the engine manager.
type Stopper interface {
	Trip(reason string, lowRAM bool) bool
	Running() bool
	// StartAgain starts the engine by itself if low RAM was why it was stopped, and there is enough again.
	StartAgain()
}

// Watchdog checks limits every interval while the engine runs.
type Watchdog struct {
	Limits config.WatchdogConfig
	FS     stats.FS
	Disks  func() []stats.Disk
	Engine Stopper
	Log    *slog.Logger

	mu       sync.Mutex
	swap0    float64
	strikes  map[string]int
	warned   bool
	events   []Event
	n        int
	lastRead Reading
}

// Limits as the API shows them (read-only).
type Limits struct {
	Enabled          bool    `json:"enabled"`
	MinRAMGiB        float64 `json:"min_ram_gib"`
	FloorRAMGiB      float64 `json:"floor_ram_gib"`
	MaxSwapGrowthGiB float64 `json:"max_swap_growth_gib"`
	MaxEdgeC         float64 `json:"max_edge_c"`
	MaxHotspotC      float64 `json:"max_hotspot_c"`
	WarnVRAMC        float64 `json:"warn_vram_c"`
	MaxVRAMC         float64 `json:"max_vram_c"`
	MinDiskGiB       float64 `json:"min_disk_gib"`
	RestartOnLowRAM  bool    `json:"restart_on_low_ram"`
}

// PublicLimits returns the limits for the API.
func (w *Watchdog) PublicLimits() Limits {
	l := w.Limits
	return Limits{l.Enabled, l.MinRAMGiB, l.FloorRAMGiB, l.MaxSwapGrowthGiB, l.MaxEdgeC, l.MaxHotspotC, l.WarnVRAMC, l.MaxVRAMC, l.MinDiskGiB, l.RestartOnLowRAM}
}

// Events returns the last events, oldest first.
func (w *Watchdog) Events() []Event {
	w.mu.Lock()
	defer w.mu.Unlock()
	return append([]Event{}, w.events...)
}

func (w *Watchdog) record(e Event) {
	w.events = append(w.events, e)
	if len(w.events) > 100 {
		w.events = w.events[1:]
	}
}

// ResetBaseline is called when the engine starts: swap growth is counted from here, strikes start over.
func (w *Watchdog) ResetBaseline() {
	m, _ := w.FS.ReadMemory()
	w.mu.Lock()
	defer w.mu.Unlock()
	w.swap0 = m.SwapUsedGiB()
	w.strikes = map[string]int{}
	w.warned = false
	w.n = 0
}

func (w *Watchdog) read(withDisk bool) Reading {
	r := Reading{}
	if m, ok := w.FS.ReadMemory(); ok {
		r.HaveRAM, r.RAMAvailGiB, r.SwapUsedGiB = true, m.AvailableGiB(), m.SwapUsedGiB()
	}
	if g, ok := stats.PickGPU(w.FS.ReadGPUs(), w.Limits.GPUPCI); ok {
		r.EdgeC, r.HotspotC, r.VRAMC = g.TempEdgeC, g.TempHotspotC, g.TempMemC
	}
	if withDisk && w.Disks != nil {
		r.Disks, r.DiskCheckedAt = w.Disks(), true
	}
	return r
}

// From here on memory that isn't needed is given up: this much above the RAM limit, or so much left below the unit's own.
const (
	marginGiB     = 0.5
	cgroupRoomGiB = 0.75
)

// NearLimit tells whether so little RAM is left that the engine could soon be stopped, by the watchdog or by the system.
func (w *Watchdog) NearLimit() bool {
	if room, ok := w.FS.ReadCgroupRoom(); ok && room < cgroupRoomGiB {
		return true
	}
	m, ok := w.FS.ReadMemory()
	return ok && w.Limits.Enabled && m.AvailableGiB() < w.Limits.MinRAMGiB+marginGiB
}

// Preflight returns a reason not to start the engine now, or "". Every limit counts, without waiting for a second
// reading.
func (w *Watchdog) Preflight() string {
	if !w.Limits.Enabled {
		return ""
	}
	r := w.read(true)
	l := w.Limits
	switch {
	case r.HaveRAM && r.RAMAvailGiB < l.MinRAMGiB:
		return fmt.Sprintf("low RAM: %.2f GiB available (limit %.1f)", r.RAMAvailGiB, l.MinRAMGiB)
	case over(r.EdgeC, l.MaxEdgeC):
		return fmt.Sprintf("GPU edge %.0f C (limit %.0f)", *r.EdgeC, l.MaxEdgeC)
	case over(r.HotspotC, l.MaxHotspotC):
		return fmt.Sprintf("GPU hotspot %.0f C (limit %.0f)", *r.HotspotC, l.MaxHotspotC)
	case r.VRAMC != nil && *r.VRAMC >= l.WarnVRAMC:
		return fmt.Sprintf("GPU memory %.0f C (warning level %.0f)", *r.VRAMC, l.WarnVRAMC)
	}
	for _, d := range r.Disks {
		if d.FreeGiB() < l.MinDiskGiB {
			return fmt.Sprintf("disk nearly full (%s): %.1f GiB free (limit %.0f)", d.Role, d.FreeGiB(), l.MinDiskGiB)
		}
	}
	return ""
}

func over(v *float64, limit float64) bool { return v != nil && *v > limit }

// startRoomGiB is how much more than the RAM limit has to stay free beside an engine that starts by itself: right at the limit
// it would be stopped again soon.
const startRoomGiB = 1

// KeepFreeGiB is the RAM that has to be left beside such an engine.
func (w *Watchdog) KeepFreeGiB() float64 { return w.Limits.MinRAMGiB + startRoomGiB }

// FreeRAM is the RAM that programs can still have, in GiB.
func (w *Watchdog) FreeRAM() (float64, bool) {
	m, ok := w.FS.ReadMemory()
	return m.AvailableGiB(), ok
}

// Check runs one round. It returns true if it stopped the engine.
func (w *Watchdog) Check() bool {
	if !w.Limits.Enabled {
		return false
	}
	if !w.Engine.Running() {
		w.Engine.StartAgain()
		return false
	}
	w.mu.Lock()
	if w.strikes == nil {
		w.strikes = map[string]int{}
	}
	withDisk := w.n%10 == 0
	w.n++
	w.mu.Unlock()
	r := w.read(withDisk)
	l := w.Limits

	w.mu.Lock()
	w.lastRead = r
	if r.HaveRAM && r.RAMAvailGiB < l.FloorRAMGiB {
		w.mu.Unlock()
		return w.trip(fmt.Sprintf("RAM floor: %.2f GiB available", r.RAMAvailGiB), true)
	}
	growth := r.SwapUsedGiB - w.swap0
	if growth < 0 {
		growth = 0
	}
	type check struct {
		key, reason string
		bad, hard   bool
	}
	checks := []check{
		{"ram", fmt.Sprintf("low RAM: %.2f GiB available", r.RAMAvailGiB), r.HaveRAM && r.RAMAvailGiB < l.MinRAMGiB, true},
		{"swap", fmt.Sprintf("swapping: grew %.2f GiB", growth), r.HaveRAM && growth > l.MaxSwapGrowthGiB, false},
	}
	if r.EdgeC != nil {
		checks = append(checks, check{"edge", fmt.Sprintf("GPU edge %.0f C", *r.EdgeC), *r.EdgeC > l.MaxEdgeC, false})
	}
	if r.HotspotC != nil {
		checks = append(checks, check{"hot", fmt.Sprintf("GPU hotspot %.0f C", *r.HotspotC), *r.HotspotC > l.MaxHotspotC, false})
	}
	if r.VRAMC != nil {
		checks = append(checks, check{"vramt", fmt.Sprintf("GPU memory %.0f C", *r.VRAMC), *r.VRAMC >= l.MaxVRAMC, false})
		if *r.VRAMC >= l.WarnVRAMC && !w.warned {
			w.warned = true
			reason := fmt.Sprintf("GPU memory %.0f C, stops at %.0f C", *r.VRAMC, l.MaxVRAMC)
			w.record(Event{Time: time.Now().UTC(), Level: "warning", Reason: reason})
			w.Log.Warn("watchdog warning", "reason", reason)
		}
	}
	if r.DiskCheckedAt {
		for _, d := range r.Disks {
			checks = append(checks, check{"disk-" + d.Role, fmt.Sprintf("disk nearly full (%s): %.1f GiB free", d.Role, d.FreeGiB()), d.FreeGiB() < l.MinDiskGiB, false})
		}
	}
	for _, c := range checks {
		if c.bad {
			w.strikes[c.key]++
		} else {
			w.strikes[c.key] = 0
		}
		if w.strikes[c.key] >= 2 {
			w.mu.Unlock()
			return w.trip(c.reason, c.hard)
		}
	}
	w.mu.Unlock()
	return false
}

func (w *Watchdog) trip(reason string, hard bool) bool {
	if !w.Engine.Trip(reason, hard) {
		return false
	}
	w.mu.Lock()
	w.record(Event{Time: time.Now().UTC(), Level: "trip", Reason: reason, Hard: hard})
	w.strikes = map[string]int{}
	w.mu.Unlock()
	return true
}

// Run checks every interval until stop is closed.
func (w *Watchdog) Run(stop <-chan struct{}) {
	t := time.NewTicker(time.Duration(w.Limits.IntervalMs) * time.Millisecond)
	defer t.Stop()
	for {
		select {
		case <-stop:
			return
		case <-t.C:
			w.Check()
		}
	}
}
