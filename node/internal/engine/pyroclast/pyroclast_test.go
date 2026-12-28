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
		CkptDir: "/data/chats", MinDiskGiB: 15, DraftDir: "/models/head", ModelID: "m", Weights: "/models/m.gguf"})
	s, errs := a.Schema().Validate(map[string]any{}, true)
	if len(errs) > 0 || len(a.Check(s)) > 0 {
		t.Fatalf("defaults must be valid: %v %v", errs, a.Check(s))
	}
	l, err := a.Launch(s)
	if err != nil {
		t.Fatal(err)
	}
	want := []string{"serve", "--model", "/models/m.gguf", "--draft", "/models/head", "--eyes", "off", "--bind", "127.0.0.1", "--port", "18080",
		"--ctx", "131072", "--slots", "4", "--kv", "int8", "--chunk", "16384", "--guess", "3", "--swaps", "16", "--reserve", "1.5",
		"--park", "0", "--ssd", "off", "--threads", "8", "--ram", "38",
		"--chats-dir", "/data/chats", "--chats-gb", "68.719476736", "--chats-free-gb", "21.47483648", "--chats-nobody", "on"}
	if !slices.Equal(l.Args, want) || l.Path != "/opt/p/pyroclast" || l.Port != 18080 {
		t.Fatalf("argv:\n got %q\nwant %q", l.Args, want)
	}
	if env := strings.Join(l.Env, "\n"); !strings.Contains(env, "PYROCLAST_HIP=/opt/rocm/libamdhip64.so.7") || strings.Contains(env, "STRATA_") {
		t.Fatalf("env: %q", l.Env)
	}
	if n := a.NeedsRAM(s); n != 38 {
		t.Fatalf("RAM: %g", n)
	}
	if n, ctx := a.Capacity(s); n != 4 || ctx != 131072 {
		t.Fatalf("capacity: %d %d", n, ctx)
	}
}

func TestWithoutHeadAndWithPictures(t *testing.T) {
	a := New(Options{Binary: "/x", Port: 1, ModelID: "m", Weights: "/m.gguf", Mmproj: "/eyes.gguf"})
	s, _ := a.Schema().Validate(map[string]any{"cpu_threads": 0.0, "ram_gb": 0.0, "ckpt": false}, true)
	if errs := a.Check(s); len(errs) != 1 || errs[0].Field != "draft" {
		t.Fatalf("a draft head without a folder must be refused: %v", errs)
	}
	s["draft"] = false
	l, _ := a.Launch(s)
	if len(a.Check(s)) > 0 || !slices.Equal(l.Args[3:7], []string{"--draft", "off", "--eyes", "/eyes.gguf"}) ||
		slices.Contains(l.Args, "--threads") || slices.Contains(l.Args, "--chats-dir") || slices.Contains(l.Args, "--ram") || a.NeedsRAM(s) != 0 {
		t.Fatalf("argv: %q", l.Args)
	}
}

func TestSavedConversations(t *testing.T) {
	field := func(a *Adapter, set map[string]any) string {
		set["draft"] = false
		s, errs := a.Schema().Validate(set, true)
		if len(errs) > 0 {
			t.Fatal(errs)
		}
		if errs := a.Check(s); len(errs) > 0 {
			return errs[0].Field
		}
		return ""
	}
	tail := func(a *Adapter, set map[string]any) []string {
		s, _ := a.Schema().Validate(set, true)
		l, err := a.Launch(s)
		if err != nil {
			t.Fatal(err)
		}
		return l.Args[slices.Index(l.Args, "--ram")+2:]
	}
	with := New(Options{Binary: "/x", Port: 1, CkptDir: "/data/chats", MinDiskGiB: 15, ModelID: "m", Weights: "/m.gguf"})
	none := New(Options{Binary: "/x", Port: 1, MinDiskGiB: 15, ModelID: "m", Weights: "/m.gguf"})
	if f := field(none, map[string]any{}); f != "ckpt" {
		t.Errorf("saving without a folder: %q", f)
	}
	for free, want := range map[float64]string{15: "ckpt_min_free_gb", 16: ""} {
		if f := field(with, map[string]any{"ckpt_min_free_gb": free}); f != want {
			t.Errorf("%g GiB free: %q", free, f)
		}
	}
	if f := field(with, map[string]any{"ckpt": false, "ckpt_min_free_gb": 0.0}); f != "" {
		t.Errorf("off: %q", f)
	}
	// off: the folder is still given, so that the engine removes what is in it
	if got := tail(with, map[string]any{"ckpt": false}); !slices.Equal(got, []string{"--chats-dir", "/data/chats", "--chats-gb", "0"}) {
		t.Errorf("off: %q", got)
	}
	if got := tail(with, map[string]any{"ckpt_nobody": false}); !slices.Equal(got[len(got)-2:], []string{"--chats-nobody", "off"}) {
		t.Errorf("nobody's: %q", got)
	}
	s, _ := none.Schema().Validate(map[string]any{}, true)
	if _, err := none.Launch(s); err == nil {
		t.Error("it must not start without the folder")
	}
}
