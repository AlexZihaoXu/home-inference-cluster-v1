package stats

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"
)

func TestSnapshotFromFixture(t *testing.T) {
	fx := NewFixture(t.TempDir())
	c := &Collector{FS: FS{Root: fx.Root}, Dirs: map[string]string{"root": "/"},
		Disk: func(string) (uint64, uint64, bool) { return 100 << 30, 500 << 30, true }}
	c.SampleCPU()
	stat := "cpu  1500 0 1500 8000 0 0 0 0 0 0\n" // +1000 busy, +0 idle: 100 %
	for i := 0; i < 16; i++ {
		stat += fmt.Sprintf("cpu%d 90 0 90 530 0 0 0 0 0 0\n", i) // +60 busy, +30 idle
	}
	fx.Set("/proc/stat", stat)
	c.SampleCPU()
	s := c.Snapshot()

	if s.CPU.Cores != 16 || s.CPU.UsagePct != 100 || len(s.CPU.PerCorePct) != 16 || s.CPU.PerCorePct[0] != 66.7 {
		t.Fatalf("cpu: %+v", s.CPU)
	}
	if s.CPU.TempC == nil || *s.CPU.TempC != 55.25 || len(s.CPU.Load) != 3 {
		t.Fatalf("cpu temp/load: %+v", s.CPU)
	}
	if s.Memory.TotalBytes != 48<<30 || s.Memory.AvailableBytes != 30<<30 || s.Memory.SwapUsedBytes != 0 {
		t.Fatalf("memory: %+v", s.Memory)
	}
	if len(s.GPUs) != 2 {
		t.Fatalf("want the dGPU and the iGPU, got %d", len(s.GPUs))
	}
	g, ok := PickGPU(s.GPUs, "")
	if !ok || g.PCI != "0000:06:00.0" {
		t.Fatalf("auto pick should take the card with most VRAM: %+v", g)
	}
	if *g.TempEdgeC != 60 || *g.TempHotspotC != 75 || *g.TempMemC != 80 || *g.PowerW != 250 || *g.PowerLimitW != 303 ||
		*g.FanRPM != 1500 || *g.FanPct != 40 || *g.SclkMHz != 2400 || *g.MclkMHz != 1250 || *g.BusyPct != 87 {
		t.Fatalf("gpu values: %s", js(g))
	}
	ig, _ := PickGPU(s.GPUs, "0000:67:00.0")
	if ig.TempEdgeC != nil || ig.VRAMTotalBytes == nil {
		t.Fatalf("igpu: missing values must be null: %s", js(ig))
	}
	if len(s.Disks) != 1 || s.Disks[0].Role != "root" || s.Disks[0].FreeGiB() != 100 {
		t.Fatalf("disks: %+v", s.Disks)
	}
	out := js(s)
	for _, k := range []string{`"usage_pct"`, `"per_core_pct"`, `"vram_used_bytes"`, `"temp_hotspot_c"`, `"power_limit_w"`, `"fan_pct"`, `"swap_used_bytes"`, `"checkpoints"`} {
		if !strings.Contains(out, k) {
			t.Errorf("missing %s in %s", k, out)
		}
	}
}

func js(v any) string { b, _ := json.Marshal(v); return string(b) }
