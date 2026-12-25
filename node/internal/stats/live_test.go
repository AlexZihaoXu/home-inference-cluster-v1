package stats

import (
	"math/rand"
	"testing"
	"time"
)

func reading(w, t float64, busy int) Reading {
	return Reading{GPUW: &w, TempHotspotC: &t, SlotsBusy: busy}
}

// walk takes readings for a while, each when the last one said, and counts them and those that asked for the next at once.
func walk(p *pace, now *time.Time, d time.Duration, r func() Reading) (n, fast int) {
	for end := now.Add(d); now.Before(end); {
		wait := p.next(r(), *now, false)
		if n++; wait == fastEvery {
			fast++
		}
		*now = now.Add(wait)
	}
	return
}

func TestPace(t *testing.T) {
	var p pace
	now := time.Unix(1000, 0)
	rnd := rand.New(rand.NewSource(1))
	idle := func() Reading { return reading(18+rnd.Float64()*4, 58+rnd.Float64(), 0) }
	if n, fast := walk(&p, &now, 5*time.Minute, idle); fast != 0 || n < 299 || n > 301 {
		t.Fatalf("calm: once a second, got %d, %d fast", n, fast)
	}
	if n, _ := walk(&p, &now, 5*time.Minute, idle); n < 149 || n > 151 {
		t.Fatalf("after 5 minutes: every 2 s, got %d", n)
	}
	if n, _ := walk(&p, &now, 5*time.Minute, idle); n < 74 || n > 77 {
		t.Fatalf("after 10 minutes: every 4 s, got %d", n)
	}
	// Something else uses the card: seen with the next reading, although they are far apart.
	if wait := p.next(reading(150, 58, 0), now, false); wait != fastEvery {
		t.Fatalf("a jump of the power: %v", wait)
	}
	// It writes: 250 W with a swing of a twentieth, for a long time.
	now = now.Add(fastEvery)
	writing := func() Reading { return reading(300+16*rnd.NormFloat64(), 64+rnd.Float64(), 1) }
	walk(&p, &now, 15*time.Second, writing)
	n, fast := walk(&p, &now, 10*time.Minute, writing)
	if fast > 60 || n < 590 || n > 660 {
		t.Fatalf("writing steadily: about once a second and never fewer, got %d, %d fast", n, fast)
	}
	// It ends: fast until the power is down, then calm, and the five minutes begin.
	if n, _ := walk(&p, &now, 2*time.Second, func() Reading { return reading(70, 62, 0) }); n < 19 {
		t.Fatalf("after the end: 10 a second, got %d", n)
	}
	walk(&p, &now, 10*time.Second, idle)
	if wait := p.next(idle(), now, false); wait != calmEvery {
		t.Fatalf("calm again: %v", wait)
	}
	// Heat alone, and one request that ends as another begins.
	now = now.Add(calmEvery)
	if wait := p.next(reading(20, 66, 0), now, false); wait != fastEvery {
		t.Fatalf("a jump of the heat: %v", wait)
	}
	walk(&p, &now, 20*time.Second, idle)
	if wait := p.next(idle(), now, true); wait != fastEvery {
		t.Fatalf("a request began: %v", wait)
	}
}

func TestLiveReading(t *testing.T) {
	fx := NewFixture(t.TempDir())
	soc := "/sys/bus/pci/devices/0000:67:00.0/hwmon/hwmon7/"
	fx.Set(soc+"power1_input", "7583000")
	fx.Set(soc+"temp1_label", "edge")
	fx.Set(soc+"temp1_input", "61000")
	f := FS{Root: fx.Root}
	files := f.findSensors()
	r, ok := f.read(files)
	if want := `{"gpu_w":250,"soc_w":7.6,"temp_edge_c":61,"temp_hotspot_c":75,"temp_mem_c":80,"slots_busy":0}`; !ok || js(r) != want {
		t.Fatalf("got %s", js(r))
	}
	for _, g := range f.ReadGPUs() {
		if g.Integrated != (g.PCI == "0000:67:00.0") {
			t.Fatalf("integrated: %s", js(g))
		}
	}
	if r, ok := (FS{Root: t.TempDir()}).read(files); ok || r.GPUW != nil || r.TempMemC != nil {
		t.Fatalf("files gone: %s", js(r))
	}
}

func TestLiveSharedAndStops(t *testing.T) {
	fx := NewFixture(t.TempDir())
	l := NewLive(FS{Root: fx.Root}, func() int { return 1 })
	get := func(ch <-chan Reading) Reading {
		t.Helper()
		select {
		case r := <-ch:
			return r
		case <-time.After(3 * time.Second):
			t.Fatal("no reading")
		}
		return Reading{}
	}
	a, stopA := l.Follow()
	if r := get(a); *r.GPUW != 250 || r.SlotsBusy != 1 {
		t.Fatalf("first: %s", js(r))
	}
	b, stopB := l.Follow()
	get(b) // at once, not with the next second
	stopA()
	began := time.Now()
	l.Changed()
	get(b)
	if d := time.Since(began); d > 500*time.Millisecond {
		t.Fatalf("a change must be told at once, took %v", d)
	}
	stopB()
	for i := 0; ; i++ {
		l.mu.Lock()
		running := l.running
		l.mu.Unlock()
		if !running {
			break
		}
		if i > 200 {
			t.Fatal("still reading with nobody there")
		}
		time.Sleep(10 * time.Millisecond)
	}
	c, stopC := l.Follow()
	defer stopC()
	get(c)
}
