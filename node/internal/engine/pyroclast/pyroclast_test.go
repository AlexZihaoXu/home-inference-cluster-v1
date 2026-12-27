package pyroclast

import (
	"slices"
	"strings"
	"testing"

	"github.com/AlexZihaoXu/inference-v1/node/internal/engine"
)

var ( // what the server looks for in an adapter
	_ engine.Adapter      = (*Adapter)(nil)
	_ engine.SlotReporter = (*Adapter)(nil)
	_ engine.Forgetter    = (*Adapter)(nil)
)

func TestLaunch(t *testing.T) {
	a := New(Options{Binary: "/opt/p/pyroclast", Env: map[string]string{"PYROCLAST_HIP": "/opt/rocm/libamdhip64.so.7"}, Port: 18080,
		DraftDir: "/models/head", ModelID: "m", Weights: "/models/m.gguf"})
	s, errs := a.Schema().Validate(map[string]any{}, true)
	if len(errs) > 0 || len(a.Check(s)) > 0 {
		t.Fatalf("defaults must be valid: %v %v", errs, a.Check(s))
	}
	l, err := a.Launch(s)
	if err != nil {
		t.Fatal(err)
	}
	want := []string{"serve", "--model", "/models/m.gguf", "--draft", "/models/head", "--eyes", "off", "--bind", "127.0.0.1", "--port", "18080",
		"--ctx", "131072", "--slots", "4", "--kv", "f16", "--chunk", "16384", "--guess", "3", "--swaps", "16", "--reserve", "1.5",
		"--park", "0", "--ssd", "off", "--threads", "8", "--ram", "38"}
	if !slices.Equal(l.Args, want) || l.Path != "/opt/p/pyroclast" || l.Port != 18080 {
		t.Fatalf("argv:\n got %q\nwant %q", l.Args, want)
	}
	if env := strings.Join(l.Env, "\n"); !strings.Contains(env, "PYROCLAST_HIP=/opt/rocm/libamdhip64.so.7") || strings.Contains(env, "STRATA_") {
		t.Fatalf("env: %q", l.Env)
	}
	if n, ctx := a.Capacity(s); n != 4 || ctx != 131072 {
		t.Fatalf("capacity: %d %d", n, ctx)
	}
}

func TestWithoutHeadAndWithPictures(t *testing.T) {
	a := New(Options{Binary: "/x", Port: 1, ModelID: "m", Weights: "/m.gguf", Mmproj: "/eyes.gguf"})
	s, _ := a.Schema().Validate(map[string]any{"cpu_threads": 0.0, "ram_gb": 0.0}, true)
	if errs := a.Check(s); len(errs) != 1 || errs[0].Field != "draft" {
		t.Fatalf("a draft head without a folder must be refused: %v", errs)
	}
	s["draft"] = false
	l, _ := a.Launch(s)
	if len(a.Check(s)) > 0 || !slices.Equal(l.Args[3:7], []string{"--draft", "off", "--eyes", "/eyes.gguf"}) ||
		slices.Contains(l.Args, "--threads") || slices.Contains(l.Args, "--ram") {
		t.Fatalf("argv: %q", l.Args)
	}
}
