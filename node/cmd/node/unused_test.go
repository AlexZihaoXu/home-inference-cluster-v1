package main

import (
	"bytes"
	"encoding/json"
	"log/slog"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/AlexZihaoXu/inference-v1/node/internal/auth"
	"github.com/AlexZihaoXu/inference-v1/node/internal/config"
)

const savedID = "0123456789abcdef0123456789abcdef"

func write(t *testing.T, name, text string) string {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(name), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(name, []byte(text), 0o600); err != nil {
		t.Fatal(err)
	}
	return name
}

func there(name string) bool { _, err := os.Lstat(name); return err == nil }

// A change of engines and the way back, with the whole program: each start empties the other engine's folder, before the
// engine is there, and leaves the one in use alone.
func TestChangeOfEnginesAndBack(t *testing.T) {
	dir, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	exe, _ := os.Executable()
	key, _ := auth.Generate(auth.RoleAdmin)
	rec := filepath.Join(dir, "rec")
	os.Mkdir(rec, 0o700)
	ckpt, chats := filepath.Join(dir, "ckpt"), filepath.Join(dir, "chats")
	strata := func() string { return filepath.Join(ckpt, "v1-0123456789abcdef", "n-"+savedID+".kv") }
	fork := func() string { return filepath.Join(chats, savedID+".kv") }
	weights := write(t, filepath.Join(dir, "m.gguf"), "GGUF fake weights")
	// this process gets the signal that ends the node: it must never end the tests
	sig := make(chan os.Signal, 8)
	signal.Notify(sig, syscall.SIGTERM)
	defer signal.Stop(sig)
	was := slog.Default()
	defer slog.SetDefault(was)

	for _, c := range []struct{ adapter, used, other, stays, goes string }{
		{"pyroclast", chats, ckpt, fork(), strata()}, {"strata", ckpt, chats, strata(), fork()},
	} {
		write(t, strata(), "12345")
		write(t, fork(), "12345")
		os.Remove(filepath.Join(rec, "argv.json"))
		settings := map[string]any{"ctx": 8192, "slots": 2}
		if c.adapter == "pyroclast" {
			settings["draft"] = false
		}
		b, _ := json.Marshal(map[string]any{
			"listen": map[string]any{"address": "127.0.0.1", "port": freePort(t)}, "state_dir": filepath.Join(dir, "state-"+c.adapter),
			"keys": []any{map[string]any{"name": "a", "role": "admin", "sha256": auth.Hash(key)}}, "watchdog": map[string]any{"enabled": false},
			"engine": map[string]any{"adapter": c.adapter, "binary": exe, "env": map[string]string{"FAKE_ENGINE": "1", "FAKE_RECORD": rec},
				"internal_port": freePort(t), "ckpt_dir": c.used, "other_ckpt_dir": c.other, "settings": settings},
			"models": []any{map[string]any{"id": "m", "weights": weights, "defaults": map[string]any{"max_tokens": 1024}}},
		})
		done := make(chan error, 1)
		go func() { done <- serve([]string{"-config", write(t, filepath.Join(dir, c.adapter+".json"), string(b))}) }()
		for end := time.Now().Add(20 * time.Second); !there(filepath.Join(rec, "argv.json")); time.Sleep(20 * time.Millisecond) {
			select {
			case err := <-done:
				t.Fatalf("%s: the node ended: %v", c.adapter, err)
			default:
			}
			if time.Now().After(end) {
				t.Fatalf("%s: the engine never started", c.adapter)
			}
		}
		if there(c.goes) || !there(c.stays) {
			t.Errorf("%s: the other engine's file is there: %v, its own: %v", c.adapter, there(c.goes), there(c.stays))
		}
		for ended := false; !ended; {
			syscall.Kill(os.Getpid(), syscall.SIGTERM)
			select {
			case err := <-done:
				if ended = true; err != nil {
					t.Fatal(err)
				}
			case <-time.After(200 * time.Millisecond):
			}
		}
	}
}

func TestWhatIsSaidOfTheOtherFolder(t *testing.T) {
	dir, _ := filepath.EvalSymlinks(t.TempDir())
	other := filepath.Join(dir, "ckpt")
	file := write(t, filepath.Join(other, "v1-0123456789abcdef", "n-"+savedID+".kv"), "12345")
	photo := write(t, filepath.Join(other, "photo.jpg"), "1")
	cfg := config.Defaults()
	cfg.Engine.Adapter = "pyroclast"
	say := func(adapter, folder string) string {
		var b bytes.Buffer
		cfg.Engine.Adapter, cfg.Engine.OtherCkptDir = adapter, folder
		emptyUnused(&cfg, slog.New(slog.NewJSONHandler(&b, nil)))
		return b.String()
	}
	// nothing is configured: nothing happens
	if s := say("pyroclast", ""); s != "" || !there(file) {
		t.Fatal(s)
	}
	// a node without an engine has none that isn't in use
	if s := say("none", other); s != "" || !there(file) {
		t.Fatal(s)
	}
	// a wrong folder: it says so, and goes on
	for _, d := range []string{"/", filepath.Join(dir, "m", "..", "..", "..", "..", "..", "..", "..", "..")} {
		if s := say("pyroclast", d); !strings.Contains(s, `"ERROR"`) || !strings.Contains(s, "could NOT") || !there(file) {
			t.Fatal(d, s)
		}
	}
	s := say("pyroclast", other)
	if !strings.Contains(s, `"files_removed":1,"bytes_removed":5,"other_files":1`) || strings.Contains(s, savedID) || strings.Contains(s, "photo") || strings.Contains(s, dir) {
		t.Fatal(s)
	}
	if there(file) || !there(photo) {
		t.Fatal("the wrong files are gone")
	}
}
