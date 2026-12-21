package strata

import (
	"slices"
	"strings"
	"testing"
)

func TestLaunchArgvAndEnv(t *testing.T) {
	a := New(Options{Binary: "/opt/strata/engine", Env: map[string]string{"LD_LIBRARY_PATH": "/opt/rocm/lib"}, Port: 18080,
		CkptDir: "auto", MinDiskGiB: 15, ModelID: "m", Weights: "/models/m.gguf"})
	s, errs := a.Schema().Validate(map[string]any{}, true)
	if len(errs) > 0 || len(a.Check(s)) > 0 {
		t.Fatalf("defaults must be valid: %v %v", errs, a.Check(s))
	}
	l, err := a.Launch(s)
	if err != nil {
		t.Fatal(err)
	}
	want := []string{"--model", "/models/m.gguf", "--served-model-name", "m", "--host", "127.0.0.1", "--port", "18080",
		"--ctx", "307200", "--slots", "2", "--kv", "q8_0", "--promote", "0", "--expert-profile", "off",
		"--vram-reserve-gb", "1", "--chunk", "12288", "--lookup", "6", "--cpu-threads", "8",
		"--ckpt-dir", "auto", "--ckpt-pool-gb", "64", "--ckpt-min-free-gb", "20", "--ckpt-chunk", "2048"}
	if !slices.Equal(l.Args, want) || l.Path != "/opt/strata/engine" {
		t.Fatalf("argv:\n got %q\nwant %q", l.Args, want)
	}
	env := strings.Join(l.Env, "\n")
	for _, e := range []string{"STRATA_PCIE_COLD_PREFILL=1", "STRATA_MXFP4_ONLY=1", "STRATA_ADAPT=1",
		"STRATA_SLOT_PLAN=4:45,5:60,7:95,8:60,9:70,10:30", "STRATA_LAYER_BITS=all:6", "LD_LIBRARY_PATH=/opt/rocm/lib"} {
		if !strings.Contains(env, e) {
			t.Errorf("env lacks %s", e)
		}
	}
}

func TestCheckRules(t *testing.T) {
	a := New(Options{Binary: "/x", Port: 1, CkptDir: "", MinDiskGiB: 15})
	s, _ := a.Schema().Validate(map[string]any{}, true)
	if len(a.Check(s)) == 0 {
		t.Fatal("checkpoints without a folder must be refused")
	}
	a = New(Options{Binary: "/x", Port: 1, CkptDir: "auto", MinDiskGiB: 15})
	s["ckpt_min_free_gb"] = 10
	if len(a.Check(s)) == 0 {
		t.Fatal("ckpt_min_free_gb below the watchdog disk limit must be refused")
	}
}

func TestLaunchMmproj(t *testing.T) {
	a := New(Options{Binary: "/x", Port: 18080, CkptDir: "auto", MinDiskGiB: 15, ModelID: "m", Weights: "/models/m.gguf",
		Mmproj: "/models/mmproj.gguf"})
	s, _ := a.Schema().Validate(map[string]any{}, true)
	l, err := a.Launch(s)
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(l.Args[:6], []string{"--model", "/models/m.gguf", "--mmproj", "/models/mmproj.gguf", "--served-model-name", "m"}) {
		t.Fatalf("argv: %q", l.Args)
	}
}
