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
	again   int // calls of StartAgain
}

func (f *fakeEngine) Running() bool { return f.running }
func (f *fakeEngine) StartAgain()   { f.again++ }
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
	if w.Check() || eng.again != 1 {
		t.Fatal("nothing to stop, only perhaps to start again")
	}
}

func TestNearLimit(t *testing.T) {
	const gib = 1 << 20 // kB
	fx := stats.NewFixture(t.TempDir())
	w := &Watchdog{Limits: config.Defaults().Watchdog, FS: stats.FS{Root: fx.Root}}
	near := func(availGiB uint64, want bool) {
		t.Helper()
		fx.SetMemory(64*gib, availGiB*gib, 0, 0)
		if w.NearLimit() != want {
			t.Errorf("%d GiB available: %v", availGiB, !want)
		}
	}
	near(4, false)
	near(2, true)
	// The unit's own limit (MemoryMax=): files in the cache don't count, the rest does.
	fx.Set("/proc/self/cgroup", "0::/system.slice/node.service\n")
	dir := "/sys/fs/cgroup/system.slice/node.service/"
	fx.Set(dir+"memory.max", "10737418240\n")
	fx.Set(dir+"memory.current", "10737418240\n")
	fx.Set(dir+"memory.stat", "anon 1\nfile 3000000000\ninactive_file 1500000000\nactive_file 1500000000\n")
	near(30, false)
	fx.Set(dir+"memory.stat", "anon 1\nfile 3000000000\ninactive_file 100000000\nactive_file 0\n")
	near(30, true)
	fx.Set(dir+"memory.max", "max\n")
	near(30, false)
}
