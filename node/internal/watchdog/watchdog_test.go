package watchdog

import (
	"io"
	"log/slog"
	"testing"

	"github.com/AlexZihaoXu/inference-v1/node/internal/config"
	"github.com/AlexZihaoXu/inference-v1/node/internal/stats"
)

type fakeEngine struct {
	running bool
	reason  string
	hard    bool
}

func (f *fakeEngine) Running() bool { return f.running }
func (f *fakeEngine) Trip(reason string, hard bool) bool {
	if !f.running {
		return false
	}
	f.running, f.reason, f.hard = false, reason, hard
	return true
}

func setup(t *testing.T) (*Watchdog, *stats.Fixture, *fakeEngine, *[]stats.Disk) {
	fx := stats.NewFixture(t.TempDir())
	eng := &fakeEngine{running: true}
	disks := &[]stats.Disk{{Role: "root", FreeBytes: 100 << 30}}
	w := &Watchdog{Limits: config.Defaults().Watchdog, FS: stats.FS{Root: fx.Root}, Engine: eng,
		Disks: func() []stats.Disk { return *disks }, Log: slog.New(slog.NewTextHandler(io.Discard, nil))}
	w.ResetBaseline()
	return w, fx, eng, disks
}

func TestTwoReadingsTrip(t *testing.T) {
	w, fx, eng, _ := setup(t)
	if w.Check() {
		t.Fatal("normal readings tripped")
	}
	fx.SetGPUTemps(96, 80, 80) // edge over 95
	if w.Check() {
		t.Fatal("one reading must not trip")
	}
	fx.SetGPUTemps(60, 80, 80)
	if w.Check() {
		t.Fatal("strikes must reset after a good reading")
	}
	fx.SetGPUTemps(96, 80, 80)
	w.Check()
	if !w.Check() || eng.running || eng.hard || eng.reason != "GPU edge 96 C" {
		t.Fatalf("second reading must trip with SIGTERM: %+v", eng)
	}
	ev := w.Events()
	if len(ev) != 1 || ev[0].Level != "trip" {
		t.Fatalf("events: %+v", ev)
	}
}

func TestVRAMWarnThenStop(t *testing.T) {
	w, fx, eng, _ := setup(t)
	fx.SetGPUTemps(60, 80, 94)
	w.Check()
	w.Check()
	if !eng.running || len(w.Events()) != 1 || w.Events()[0].Level != "warning" {
		t.Fatalf("94 C warns only once and keeps running: %+v", w.Events())
	}
	fx.SetGPUTemps(60, 80, 99)
	w.Check()
	if !w.Check() || eng.reason != "GPU memory 99 C" {
		t.Fatalf("99 C stops: %+v", eng)
	}
}

func TestRAMFloorIsImmediateAndHard(t *testing.T) {
	w, fx, eng, _ := setup(t)
	fx.SetMemory(48<<20, 1<<20, 8<<20, 8<<20) // 1 GiB available
	if !w.Check() || !eng.hard {
		t.Fatalf("RAM floor must trip at once with SIGKILL: %+v", eng)
	}
}

func TestSwapGrowthAndDisk(t *testing.T) {
	w, fx, eng, disks := setup(t)
	fx.SetMemory(48<<20, 30<<20, 8<<20, 5<<20) // 3 GiB swap used, baseline 0
	w.Check()
	if !w.Check() || eng.reason != "swapping: grew 3.00 GiB" || eng.hard {
		t.Fatalf("swap: %+v", eng)
	}

	w, _, eng, disks = setup(t)
	*disks = []stats.Disk{{Role: "checkpoints", FreeBytes: 10 << 30}}
	for i := 0; i < 11; i++ { // disk is read every 10th round; two such readings trip
		w.Check()
	}
	if eng.running || eng.reason == "" {
		t.Fatalf("disk: %+v", eng)
	}
}

func TestPreflight(t *testing.T) {
	w, fx, _, _ := setup(t)
	if r := w.Preflight(); r != "" {
		t.Fatalf("normal machine refused: %s", r)
	}
	fx.SetGPUTemps(60, 110, 80)
	if w.Preflight() == "" {
		t.Fatal("hot GPU must refuse a start")
	}
}

func TestIdleWhenEngineStopped(t *testing.T) {
	w, fx, eng, _ := setup(t)
	eng.running = false
	fx.SetMemory(48<<20, 1<<20, 8<<20, 8<<20)
	if w.Check() {
		t.Fatal("nothing to stop")
	}
}
