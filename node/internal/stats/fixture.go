package stats

import (
	"fmt"
	"os"
	"path/filepath"
)

// Fixture writes a fake /proc and sysfs under root, shaped like this project's machine (16 threads, an RX 7900 XTX
// and an integrated GPU). Tests change single files with Set.
type Fixture struct{ Root string }

// NewFixture builds the files.
func NewFixture(root string) *Fixture {
	f := &Fixture{Root: root}
	f.SetMemory(48<<20, 30<<20, 8<<20, 8<<20)
	stat := "cpu  1000 0 1000 8000 0 0 0 0 0 0\n"
	for i := 0; i < 16; i++ {
		stat += fmt.Sprintf("cpu%d 60 0 60 500 0 0 0 0 0 0\n", i)
	}
	f.Set("/proc/stat", stat)
	f.Set("/proc/loadavg", "1.50 1.20 0.90 2/900 12345")
	f.Set("/sys/class/hwmon/hwmon2/name", "k10temp")
	f.Set("/sys/class/hwmon/hwmon2/temp1_input", "55250")
	d := "/sys/bus/pci/devices/0000:06:00.0"
	for k, v := range map[string]string{
		"vendor": "0x1002", "class": "0x030000", "mem_info_vram_total": "25753026560", "mem_info_vram_used": "20000000000",
		"gpu_busy_percent":         "87",
		"hwmon/hwmon6/temp1_label": "edge", "hwmon/hwmon6/temp1_input": "60000",
		"hwmon/hwmon6/temp2_label": "junction", "hwmon/hwmon6/temp2_input": "75000",
		"hwmon/hwmon6/temp3_label": "mem", "hwmon/hwmon6/temp3_input": "80000",
		"hwmon/hwmon6/power1_average": "250000000", "hwmon/hwmon6/power1_cap": "303000000",
		"hwmon/hwmon6/fan1_input": "1500", "hwmon/hwmon6/pwm1": "102", "hwmon/hwmon6/pwm1_max": "255",
		"hwmon/hwmon6/freq1_label": "sclk", "hwmon/hwmon6/freq1_input": "2400000000",
		"hwmon/hwmon6/freq2_label": "mclk", "hwmon/hwmon6/freq2_input": "1250000000",
	} {
		f.Set(d+"/"+k, v)
	}
	ig := "/sys/bus/pci/devices/0000:67:00.0"
	f.Set(ig+"/vendor", "0x1002")
	f.Set(ig+"/class", "0x030000")
	f.Set(ig+"/mem_info_vram_total", "536870912")
	nic := "/sys/bus/pci/devices/0000:02:00.0"
	f.Set(nic+"/vendor", "0x10ec")
	f.Set(nic+"/class", "0x020000")
	return f
}

// Set writes one file.
func (f *Fixture) Set(path, value string) {
	p := filepath.Join(f.Root, path)
	_ = os.MkdirAll(filepath.Dir(p), 0o700)
	_ = os.WriteFile(p, []byte(value), 0o600)
}

// SetMemory writes /proc/meminfo; values in KiB.
func (f *Fixture) SetMemory(total, avail, swapTotal, swapFree uint64) {
	f.Set("/proc/meminfo", fmt.Sprintf("MemTotal: %d kB\nMemFree: 1000 kB\nMemAvailable: %d kB\nSwapTotal: %d kB\nSwapFree: %d kB\n",
		total, avail, swapTotal, swapFree))
}

// SetGPUTemps writes the big GPU's edge, hotspot and memory temperatures in °C.
func (f *Fixture) SetGPUTemps(edge, hot, mem float64) {
	d := "/sys/bus/pci/devices/0000:06:00.0/hwmon/hwmon6/"
	f.Set(d+"temp1_input", fmt.Sprint(int(edge*1000)))
	f.Set(d+"temp2_input", fmt.Sprint(int(hot*1000)))
	f.Set(d+"temp3_input", fmt.Sprint(int(mem*1000)))
}
