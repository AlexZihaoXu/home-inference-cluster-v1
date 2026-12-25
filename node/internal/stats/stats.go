// Package stats reads machine statistics from /proc and sysfs: CPU, memory, AMD GPUs and disks.
//
// All paths are read under Root, so tests can feed fixture files. Readers never write anything: the GPU power
// limit and fan are reported, never changed.
package stats

import (
	"bufio"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

const gib = 1 << 30

// FS reads files under a root ("/" on a real machine).
type FS struct{ Root string }

func (f FS) path(p string) string { return filepath.Join(f.Root, p) }

func (f FS) readString(p string) (string, bool) {
	b, err := os.ReadFile(f.path(p))
	if err != nil {
		return "", false
	}
	return strings.TrimSpace(string(b)), true
}

func (f FS) readInt(p string) (int64, bool) {
	s, ok := f.readString(p)
	if !ok {
		return 0, false
	}
	v, err := strconv.ParseInt(s, 10, 64)
	return v, err == nil
}

// Memory in bytes.
type Memory struct {
	TotalBytes     uint64 `json:"total_bytes"`
	AvailableBytes uint64 `json:"available_bytes"`
	UsedBytes      uint64 `json:"used_bytes"`
	SwapTotalBytes uint64 `json:"swap_total_bytes"`
	SwapUsedBytes  uint64 `json:"swap_used_bytes"`
}

// ReadCgroupRoom is how much more memory, in GiB, the process's cgroup (systemd's MemoryMax=) lets it and its children take.
// Cached files don't count as taken. Not ok: there is no limit.
func (f FS) ReadCgroupRoom() (float64, bool) {
	own, _ := f.readString("/proc/self/cgroup")
	path, found := strings.CutPrefix(own, "0::/")
	if !found || strings.Contains(path, "\n") {
		return 0, false
	}
	dir := filepath.Join("/sys/fs/cgroup", path)
	limit, ok := f.readInt(filepath.Join(dir, "memory.max")) // "max" is none
	taken, ok2 := f.readInt(filepath.Join(dir, "memory.current"))
	stat, ok3 := f.readString(filepath.Join(dir, "memory.stat"))
	if !ok || !ok2 || !ok3 {
		return 0, false
	}
	for _, line := range strings.Split(stat, "\n") {
		if k, v, _ := strings.Cut(line, " "); k == "active_file" || k == "inactive_file" {
			n, _ := strconv.ParseInt(v, 10, 64)
			taken -= n
		}
	}
	return float64(limit-taken) / gib, true
}

// AvailableGiB is MemAvailable in GiB.
func (m Memory) AvailableGiB() float64 { return float64(m.AvailableBytes) / gib }

// SwapUsedGiB is swap in use in GiB.
func (m Memory) SwapUsedGiB() float64 { return float64(m.SwapUsedBytes) / gib }

// ReadMemory reads /proc/meminfo.
func (f FS) ReadMemory() (Memory, bool) {
	file, err := os.Open(f.path("/proc/meminfo"))
	if err != nil {
		return Memory{}, false
	}
	defer file.Close()
	v := map[string]uint64{}
	sc := bufio.NewScanner(file)
	for sc.Scan() {
		k, rest, ok := strings.Cut(sc.Text(), ":")
		if !ok {
			continue
		}
		fields := strings.Fields(rest)
		if len(fields) == 0 {
			continue
		}
		n, err := strconv.ParseUint(fields[0], 10, 64)
		if err != nil {
			continue
		}
		v[k] = n * 1024
	}
	if v["MemTotal"] == 0 {
		return Memory{}, false
	}
	return Memory{
		TotalBytes: v["MemTotal"], AvailableBytes: v["MemAvailable"], UsedBytes: v["MemTotal"] - v["MemAvailable"],
		SwapTotalBytes: v["SwapTotal"], SwapUsedBytes: v["SwapTotal"] - v["SwapFree"],
	}, true
}

// cpuTimes is one /proc/stat line: busy and total jiffies.
type cpuTimes struct{ busy, total uint64 }

func (f FS) readCPUTimes() ([]cpuTimes, bool) {
	file, err := os.Open(f.path("/proc/stat"))
	if err != nil {
		return nil, false
	}
	defer file.Close()
	var out []cpuTimes
	sc := bufio.NewScanner(file)
	for sc.Scan() {
		fields := strings.Fields(sc.Text())
		if len(fields) < 5 || !strings.HasPrefix(fields[0], "cpu") {
			continue
		}
		var t cpuTimes
		for i, s := range fields[1:] {
			n, _ := strconv.ParseUint(s, 10, 64)
			if i >= 8 { // guest time is already in user time
				break
			}
			t.total += n
			if i != 3 && i != 4 { // idle, iowait
				t.busy += n
			}
		}
		out = append(out, t)
	}
	return out, len(out) > 0
}

// ReadLoad reads /proc/loadavg.
func (f FS) ReadLoad() []float64 {
	s, ok := f.readString("/proc/loadavg")
	if !ok {
		return nil
	}
	fields := strings.Fields(s)
	var out []float64
	for i := 0; i < 3 && i < len(fields); i++ {
		v, _ := strconv.ParseFloat(fields[i], 64)
		out = append(out, v)
	}
	return out
}

// ReadCPUTemp returns the CPU package temperature from k10temp, zenpower or coretemp.
func (f FS) ReadCPUTemp() *float64 {
	dirs, _ := filepath.Glob(f.path("/sys/class/hwmon/hwmon*"))
	sort.Strings(dirs)
	for _, d := range dirs {
		rel, _ := filepath.Rel(f.Root, d)
		name, _ := f.readString("/" + rel + "/name")
		switch name {
		case "k10temp", "zenpower", "coretemp":
			if v, ok := f.readInt("/" + rel + "/temp1_input"); ok {
				c := float64(v) / 1000
				return &c
			}
		}
	}
	return nil
}

// GPU is one AMD GPU. Values a card does not report are null.
type GPU struct {
	PCI            string   `json:"pci"`
	Integrated     bool     `json:"integrated"` // part of the processor: it has no power limit of its own
	VRAMUsedBytes  *int64   `json:"vram_used_bytes"`
	VRAMTotalBytes *int64   `json:"vram_total_bytes"`
	BusyPct        *int64   `json:"busy_pct"`
	TempEdgeC      *float64 `json:"temp_edge_c"`
	TempHotspotC   *float64 `json:"temp_hotspot_c"`
	TempMemC       *float64 `json:"temp_mem_c"`
	PowerW         *float64 `json:"power_w"`
	PowerLimitW    *float64 `json:"power_limit_w"`
	FanRPM         *int64   `json:"fan_rpm"`
	FanPct         *float64 `json:"fan_pct"`
	SclkMHz        *float64 `json:"sclk_mhz"`
	MclkMHz        *float64 `json:"mclk_mhz"`
}

func (g GPU) vramTotal() int64 {
	if g.VRAMTotalBytes == nil {
		return 0
	}
	return *g.VRAMTotalBytes
}

// ReadGPUs lists AMD display devices that report VRAM, sorted by PCI address.
func (f FS) ReadGPUs() []GPU {
	devs, _ := filepath.Glob(f.path("/sys/bus/pci/devices/*"))
	sort.Strings(devs)
	var out []GPU
	for _, d := range devs {
		pci := filepath.Base(d)
		base := "/sys/bus/pci/devices/" + pci
		if v, _ := f.readString(base + "/vendor"); v != "0x1002" {
			continue
		}
		if c, _ := f.readString(base + "/class"); !strings.HasPrefix(c, "0x03") {
			continue
		}
		total, ok := f.readInt(base + "/mem_info_vram_total")
		if !ok {
			continue
		}
		out = append(out, f.readGPU(pci, total))
	}
	return out
}

func (f FS) readGPU(pci string, total int64) GPU {
	base := "/sys/bus/pci/devices/" + pci
	g := GPU{PCI: pci, VRAMTotalBytes: &total}
	ip := func(p string) *int64 {
		if v, ok := f.readInt(p); ok {
			return &v
		}
		return nil
	}
	scaled := func(p string, div float64) *float64 {
		if v, ok := f.readInt(p); ok {
			x := float64(v) / div
			return &x
		}
		return nil
	}
	g.VRAMUsedBytes = ip(base + "/mem_info_vram_used")
	g.BusyPct = ip(base + "/gpu_busy_percent")
	hws, _ := filepath.Glob(f.path(base + "/hwmon/hwmon*"))
	if len(hws) == 0 {
		g.Integrated = true
		return g
	}
	hw := base + "/hwmon/" + filepath.Base(hws[0])
	for i := 1; i <= 8; i++ {
		label, ok := f.readString(hw + "/temp" + strconv.Itoa(i) + "_label")
		if !ok {
			continue
		}
		t := scaled(hw+"/temp"+strconv.Itoa(i)+"_input", 1000)
		switch label {
		case "edge":
			g.TempEdgeC = t
		case "junction":
			g.TempHotspotC = t
		case "mem":
			g.TempMemC = t
		}
	}
	if g.PowerW = scaled(hw+"/power1_average", 1e6); g.PowerW == nil {
		g.PowerW = scaled(hw+"/power1_input", 1e6)
	}
	g.PowerLimitW = scaled(hw+"/power1_cap", 1e6)
	g.Integrated = g.PowerLimitW == nil
	g.FanRPM = ip(hw + "/fan1_input")
	if pwm, ok := f.readInt(hw + "/pwm1"); ok {
		max := int64(255)
		if m, ok := f.readInt(hw + "/pwm1_max"); ok && m > 0 {
			max = m
		}
		p := float64(pwm) * 100 / float64(max)
		g.FanPct = &p
	}
	for i := 1; i <= 2; i++ {
		label, _ := f.readString(hw + "/freq" + strconv.Itoa(i) + "_label")
		v := scaled(hw+"/freq"+strconv.Itoa(i)+"_input", 1e6)
		switch label {
		case "sclk":
			g.SclkMHz = v
		case "mclk":
			g.MclkMHz = v
		}
	}
	return g
}

// PickGPU returns the GPU with the given PCI address, or the one with the most VRAM when pci is empty.
func PickGPU(gpus []GPU, pci string) (GPU, bool) {
	best, found := GPU{}, false
	for _, g := range gpus {
		if pci != "" {
			if g.PCI == pci {
				return g, true
			}
			continue
		}
		if !found || g.vramTotal() > best.vramTotal() {
			best, found = g, true
		}
	}
	return best, found
}

// Disk is free space on the filesystem holding one of the node's folders.
type Disk struct {
	Role       string `json:"role"`
	FreeBytes  uint64 `json:"free_bytes"`
	TotalBytes uint64 `json:"total_bytes"`
}

// FreeGiB is the space available to unprivileged users, in GiB.
func (d Disk) FreeGiB() float64 { return float64(d.FreeBytes) / gib }

// DiskFunc reads one filesystem; replaceable in tests.
type DiskFunc func(path string) (free, total uint64, ok bool)

// Statfs is the real DiskFunc.
func Statfs(path string) (uint64, uint64, bool) {
	var s syscall.Statfs_t
	if err := syscall.Statfs(path, &s); err != nil {
		return 0, 0, false
	}
	return s.Bavail * uint64(s.Bsize), s.Blocks * uint64(s.Bsize), true
}

// DirSize sums the sizes of regular files under dir.
func DirSize(dir string) (bytes int64, files int, ok bool) {
	if _, err := os.Stat(dir); err != nil {
		return 0, 0, false
	}
	_ = filepath.WalkDir(dir, func(_ string, d fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if d.Type().IsRegular() {
			if info, err := d.Info(); err == nil {
				bytes += info.Size()
				files++
			}
		}
		return nil
	})
	return bytes, files, true
}

// CPU usage over the last sampling interval.
type CPU struct {
	UsagePct   float64   `json:"usage_pct"`
	PerCorePct []float64 `json:"per_core_pct"`
	Cores      int       `json:"cores"`
	TempC      *float64  `json:"temp_c"`
	Load       []float64 `json:"load"`
}

// Checkpoints is the size of the engine's checkpoint store.
type Checkpoints struct {
	Enabled bool  `json:"enabled"`
	Bytes   int64 `json:"bytes"`
	Files   int   `json:"files"`
}

// Snapshot is everything the stats endpoints show about the machine.
type Snapshot struct {
	Time        time.Time    `json:"time"`
	CPU         CPU          `json:"cpu"`
	Memory      Memory       `json:"memory"`
	GPUs        []GPU        `json:"gpus"`
	Disks       []Disk       `json:"disks"`
	Checkpoints *Checkpoints `json:"checkpoints"`
}

// Collector samples CPU use in the background and builds snapshots.
type Collector struct {
	FS       FS
	Disk     DiskFunc
	Dirs     map[string]string // role -> folder, e.g. "root" -> "/"
	CkptDir  string            // "" when checkpoints are off
	mu       sync.Mutex
	prev     []cpuTimes
	cpu      CPU
	ckpt     *Checkpoints
	ckptTime time.Time
}

// NewCollector makes a collector for a real machine.
func NewCollector(dirs map[string]string, ckptDir string) *Collector {
	c := &Collector{FS: FS{Root: "/"}, Disk: Statfs, Dirs: dirs, CkptDir: ckptDir}
	c.SampleCPU()
	return c
}

// SampleCPU updates CPU use since the previous call. Run it about once a second.
func (c *Collector) SampleCPU() {
	now, ok := c.FS.readCPUTimes()
	if !ok {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	pct := func(a, b cpuTimes) float64 {
		if b.total <= a.total {
			return 0
		}
		return round1(float64(b.busy-a.busy) * 100 / float64(b.total-a.total))
	}
	if len(c.prev) == len(now) {
		c.cpu.UsagePct = pct(c.prev[0], now[0])
		c.cpu.PerCorePct = make([]float64, len(now)-1)
		for i := 1; i < len(now); i++ {
			c.cpu.PerCorePct[i-1] = pct(c.prev[i], now[i])
		}
	}
	c.cpu.Cores = len(now) - 1
	c.prev = now
}

// Run samples CPU every second until stop is closed.
func (c *Collector) Run(stop <-chan struct{}) {
	t := time.NewTicker(time.Second)
	defer t.Stop()
	for {
		select {
		case <-stop:
			return
		case <-t.C:
			c.SampleCPU()
		}
	}
}

// Disks reads free space for every configured folder; folders on the same filesystem are listed once each by role.
func (c *Collector) Disks() []Disk {
	roles := make([]string, 0, len(c.Dirs))
	for r := range c.Dirs {
		roles = append(roles, r)
	}
	sort.Strings(roles)
	var out []Disk
	for _, r := range roles {
		if free, total, ok := c.Disk(c.Dirs[r]); ok {
			out = append(out, Disk{Role: r, FreeBytes: free, TotalBytes: total})
		}
	}
	return out
}

// Snapshot reads everything now (CPU use from the last sample; checkpoint size at most every 30 s).
func (c *Collector) Snapshot() Snapshot {
	c.mu.Lock()
	cpu := c.cpu
	cpu.PerCorePct = append([]float64(nil), c.cpu.PerCorePct...)
	c.mu.Unlock()
	cpu.TempC = c.FS.ReadCPUTemp()
	cpu.Load = c.FS.ReadLoad()
	mem, _ := c.FS.ReadMemory()
	s := Snapshot{Time: time.Now().UTC(), CPU: cpu, Memory: mem, GPUs: c.FS.ReadGPUs(), Disks: c.Disks()}
	if s.GPUs == nil {
		s.GPUs = []GPU{}
	}
	s.Checkpoints = c.checkpoints()
	return s
}

func (c *Collector) checkpoints() *Checkpoints {
	if c.CkptDir == "" {
		return &Checkpoints{Enabled: false}
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.ckpt == nil || time.Since(c.ckptTime) > 30*time.Second {
		b, n, _ := DirSize(c.CkptDir)
		c.ckpt = &Checkpoints{Enabled: true, Bytes: b, Files: n}
		c.ckptTime = time.Now()
	}
	cp := *c.ckpt
	return &cp
}

func round1(v float64) float64 { return float64(int64(v*10+0.5)) / 10 }
