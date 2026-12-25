package stats

import (
	"math"
	"path/filepath"
	"strconv"
	"sync"
	"sync/atomic"
	"time"
)

// Reading is what changes from moment to moment: power, temperatures and the slots in use. What no card reports is null.
type Reading struct {
	GPUW         *float64 `json:"gpu_w"` // the graphics cards
	SoCW         *float64 `json:"soc_w"` // the chip in the processor: its sensor covers the whole processor
	TempEdgeC    *float64 `json:"temp_edge_c"`
	TempHotspotC *float64 `json:"temp_hotspot_c"`
	TempMemC     *float64 `json:"temp_mem_c"`
	SlotsBusy    int      `json:"slots_busy"`
}

// sensors are the files a Reading is made of. They are looked up once, so that a reading opens nothing else.
type sensors struct {
	card, soc       []string
	edge, hot, memT []string
}

func (f FS) findSensors() sensors {
	var s sensors
	for _, g := range f.ReadGPUs() {
		hws, _ := filepath.Glob(f.path("/sys/bus/pci/devices/" + g.PCI + "/hwmon/hwmon*"))
		if len(hws) == 0 {
			continue
		}
		hw := "/sys/bus/pci/devices/" + g.PCI + "/hwmon/" + filepath.Base(hws[0])
		if g.PowerW != nil {
			p := hw + "/power1_average"
			if _, ok := f.readInt(p); !ok {
				p = hw + "/power1_input"
			}
			if g.Integrated {
				s.soc = append(s.soc, p)
			} else {
				s.card = append(s.card, p)
			}
		}
		for i := 1; i <= 8; i++ {
			t := hw + "/temp" + strconv.Itoa(i)
			switch label, _ := f.readString(t + "_label"); label {
			case "edge":
				s.edge = append(s.edge, t+"_input")
			case "junction":
				s.hot = append(s.hot, t+"_input")
			case "mem":
				s.memT = append(s.memT, t+"_input")
			}
		}
	}
	return s
}

// read gives the powers added up and the highest of each temperature. Not ok: a file is gone, so look them up again.
func (f FS) read(s sensors) (Reading, bool) {
	all := true
	each := func(files []string, div float64, join func(a, b float64) float64) *float64 {
		var out *float64
		for _, p := range files {
			n, ok := f.readInt(p)
			if !ok {
				all = false
				continue
			}
			v := float64(n) / div
			if out != nil {
				v = join(*out, v)
			}
			out = &v
		}
		if out != nil {
			*out = round1(*out)
		}
		return out
	}
	add := func(a, b float64) float64 { return a + b }
	return Reading{
		GPUW: each(s.card, 1e6, add), SoCW: each(s.soc, 1e6, add),
		TempEdgeC: each(s.edge, 1000, math.Max), TempHotspotC: each(s.hot, 1000, math.Max), TempMemC: each(s.memT, 1000, math.Max),
	}, all
}

func (r Reading) watts() float64 {
	var w float64
	for _, p := range []*float64{r.GPUW, r.SoCW} {
		if p != nil {
			w += *p
		}
	}
	return w
}

func (r Reading) heat() float64 {
	var t float64
	for _, p := range []*float64{r.TempEdgeC, r.TempHotspotC, r.TempMemC} {
		if p != nil {
			t = math.Max(t, *p)
		}
	}
	return t
}

// How often a reading is taken. The thresholds come from a recording of the real card at 50 Hz: while it writes, its power
// swings by about a twentieth around the average, with single readings far off, which isn't a change.
const (
	fastEvery  = 100 * time.Millisecond
	calmEvery  = time.Second
	quietEvery = 2 * time.Second // after quietAfter without a change and without a request
	restEvery  = 4 * time.Second // after restAfter
	quietAfter = 5 * time.Minute
	restAfter  = 10 * time.Minute
	fastFor    = 2 * time.Second // after the last change

	shortS, longS = 0.3, 2.0 // seconds that the two running averages of the power look back
	moveW         = 20.0     // the short one this far from the long one is a change,
	movePart      = 0.2      // and at least this part of it
	moveC         = 3.0      // the same for the highest temperature
)

// pace decides when the next reading is due.
type pace struct {
	begun             bool
	last, fastTil     time.Time
	calmSince         time.Time
	short, long, heat float64
	busy              int
}

// next takes a reading and says how long until the next one. event: a request began or ended since the last reading.
func (p *pace) next(r Reading, now time.Time, event bool) time.Duration {
	w, t := r.watts(), r.heat()
	if !p.begun {
		*p = pace{begun: true, last: now, calmSince: now, short: w, long: w, heat: t, busy: r.SlotsBusy}
	}
	// Readings further apart count as a second apart, or the long average would have followed the change at once.
	gap := min(now.Sub(p.last), time.Second).Seconds()
	follow := func(avg *float64, v, s float64) { *avg += (v - *avg) * (1 - math.Exp(-gap/s)) }
	follow(&p.short, w, shortS)
	follow(&p.long, w, longS)
	follow(&p.heat, t, longS)
	if event || r.SlotsBusy != p.busy || math.Abs(p.short-p.long) > max(moveW, movePart*p.long) || math.Abs(t-p.heat) >= moveC {
		p.fastTil = now.Add(fastFor)
	}
	p.last, p.busy = now, r.SlotsBusy
	if now.Before(p.fastTil) {
		p.calmSince = now
		return fastEvery
	}
	if r.SlotsBusy > 0 { // the electricity of a request is measured with these
		p.calmSince = now
	}
	switch calm := now.Sub(p.calmSince); {
	case calm >= restAfter:
		return restEvery
	case calm >= quietAfter:
		return quietEvery
	}
	return calmEvery
}

// Live reads the sensors for all who listen, and only while someone does.
type Live struct {
	FS   FS
	Busy func() int // slots in use

	mu        sync.Mutex
	listeners map[chan Reading]struct{}
	running   bool
	event     atomic.Bool // a request began or ended since the last reading
	bell      chan struct{}
}

// NewLive makes one; busy says how many slots are in use.
func NewLive(f FS, busy func() int) *Live {
	return &Live{FS: f, Busy: busy, listeners: map[chan Reading]struct{}{}, bell: make(chan struct{}, 1)}
}

// Changed says that a request began or ended: the next reading comes at once. It never waits and takes no lock.
func (l *Live) Changed() {
	l.event.Store(true)
	l.ring()
}

func (l *Live) ring() {
	select {
	case l.bell <- struct{}{}:
	default:
	}
}

// Follow gives every reading from now on, the first at once. One who is slow gets the newest. Call stop when done.
func (l *Live) Follow() (readings <-chan Reading, stop func()) {
	ch := make(chan Reading, 1)
	l.mu.Lock()
	defer l.mu.Unlock()
	l.listeners[ch] = struct{}{}
	if !l.running {
		l.running = true
		go l.run()
	} else {
		l.ring()
	}
	return ch, func() {
		l.mu.Lock()
		delete(l.listeners, ch)
		l.mu.Unlock()
		l.ring() // the last one gone: the readings end
	}
}

// tell gives a reading to everyone; false when nobody listens any more.
func (l *Live) tell(r Reading) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	if len(l.listeners) == 0 {
		l.running = false
		return false
	}
	for ch := range l.listeners {
		select {
		case <-ch: // not taken yet: it gets the newer one
		default:
		}
		ch <- r
	}
	return true
}

func (l *Live) run() {
	files := l.FS.findSensors()
	var p pace
	t := time.NewTimer(time.Hour)
	defer t.Stop()
	for {
		now, event := time.Now(), l.event.Swap(false)
		r, ok := l.FS.read(files)
		if !ok {
			files = l.FS.findSensors()
		}
		r.SlotsBusy = l.Busy()
		if !l.tell(r) {
			return
		}
		wait := p.next(r, now, event)
		t.Reset(time.Until(now.Add(wait)))
		select {
		case <-t.C:
		case <-l.bell:
			// Never more often than 10 times a second, also when many requests begin and end.
			time.Sleep(time.Until(now.Add(fastEvery)))
		}
	}
}
