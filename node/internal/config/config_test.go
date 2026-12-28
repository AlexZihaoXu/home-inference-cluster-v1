package config

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestMmprojAndImagesFlag(t *testing.T) {
	yes, no := true, false
	cases := []struct {
		mmproj string
		images *bool
		errHas string
	}{
		{"", nil, ""},
		{"/m/mmproj.gguf", nil, ""},
		{"/m/mmproj.gguf", &yes, ""},
		{"", &no, ""},
		{"mmproj.gguf", nil, "mmproj: must be an absolute path"},
		{"", &yes, "true needs mmproj"},
		{"/m/mmproj.gguf", &no, "remove capabilities.images"},
	}
	for i, c := range cases {
		cfg := Defaults()
		cfg.Keys = []KeyConfig{{Name: "k", Role: "admin", SHA256: strings.Repeat("ab", 32)}}
		cfg.Engine.Binary = "/bin/engine"
		cfg.Models = []ModelConfig{{ID: "m", Weights: "/m/w.gguf", Mmproj: c.mmproj, Capabilities: Capabilities{Images: c.images}}}
		err := cfg.Check()
		if (c.errHas == "") != (err == nil) || (err != nil && !strings.Contains(err.Error(), c.errHas)) {
			t.Errorf("case %d: %v", i, err)
		}
	}
}

func TestEngineFolders(t *testing.T) {
	for _, c := range []struct {
		adapter, ckpt, draft string
		wrong                string
	}{
		{"strata", "auto", "", ""}, {"pyroclast", "", "/head", ""}, {"pyroclast", "", "", ""},
		{"strata", "", "/head", "draft_dir"}, {"pyroclast", "auto", "", "ckpt_dir"}, {"pyroclast", "/data/chats", "", ""}, {"pyroclast", "/", "", "ckpt_dir"}, {"pyroclast", "chats", "", "ckpt_dir"}, {"pyroclast", "", "head", "draft_dir"}, {"other", "", "", "adapter"},
	} {
		cfg := Defaults()
		cfg.Engine.Adapter, cfg.Engine.CkptDir, cfg.Engine.DraftDir = c.adapter, c.ckpt, c.draft
		err := cfg.Check() // other parts are missing, which it says as well
		if c.wrong != "" && (err == nil || !strings.Contains(err.Error(), "engine."+c.wrong)) {
			t.Errorf("%+v: %v", c, err)
		}
		if c.wrong == "" && err != nil && (strings.Contains(err.Error(), "engine.adapter") || strings.Contains(err.Error(), "_dir")) {
			t.Errorf("%+v: %v", c, err)
		}
	}
}

func TestOtherFolder(t *testing.T) {
	t.Setenv("HOME", "/home/someone")
	for _, c := range []struct {
		adapter, used, other string
		ok                   bool
	}{
		{"pyroclast", "/data/chats", "", true}, {"pyroclast", "/data/chats", "/data/ckpt", true}, {"strata", "/data/ckpt", "/data/chats", true},
		{"pyroclast", "/data/chats", "auto", true}, {"strata", "auto", "/data/chats", true}, {"strata", "/data/ckpt", "auto", false},
		{"pyroclast", "", "/data/ckpt", true}, {"pyroclast", "/data/chats", "/data/chats-2", true},
		{"pyroclast", "/data/chats", "/", false}, {"pyroclast", "/data/chats", "/data", false}, {"pyroclast", "/data/chats", "ckpt", false},
		{"pyroclast", "/data/chats", "/home/someone", false}, {"pyroclast", "/data/chats", "/home/someone/", false}, {"pyroclast", "/data/chats", "/home", false},
		{"pyroclast", "/data/chats", "/data/chats", false}, {"pyroclast", "/data/chats", "/data/x/../chats/", false},
		{"pyroclast", "/data/chats", "/data/chats/old", false}, {"pyroclast", "/data/a/chats", "/data/a", false},
		{"strata", "auto", "/home/someone/.cache/nemochonk-ckpt", false},
		{"pyroclast", "/data/chats", "/var/lib/node", false}, {"pyroclast", "/data/chats", "/var/lib/node/ckpt", true}, {"pyroclast", "/data/chats", "/srv/models", false},
	} {
		cfg := Defaults()
		cfg.Keys = []KeyConfig{{Name: "k", Role: "admin", SHA256: strings.Repeat("ab", 32)}}
		cfg.Models = []ModelConfig{{ID: "m", Weights: "/srv/models/w.gguf"}}
		cfg.StateDir, cfg.Engine.Binary = "/var/lib/node", "/opt/engine"
		cfg.Engine.Adapter, cfg.Engine.CkptDir, cfg.Engine.OtherCkptDir = c.adapter, c.used, c.other
		err := cfg.Check()
		if c.ok != (err == nil) || err != nil && !strings.Contains(err.Error(), "engine.other_ckpt_dir") {
			t.Errorf("%+v: %v", c, err)
		}
	}
}

// An engine that would ignore a budget doesn't get one.
func TestThinkingBudgetNeedsPyroclast(t *testing.T) {
	for adapter, ok := range map[string]bool{"pyroclast": true, "strata": false} {
		cfg := Defaults()
		cfg.Keys = []KeyConfig{{Name: "k", Role: "admin", SHA256: strings.Repeat("ab", 32)}}
		cfg.Engine.Adapter, cfg.Engine.Binary = adapter, "/opt/engine"
		cfg.Models = []ModelConfig{{ID: "m", Weights: "/m/w.gguf", ThinkingBudgets: map[string]ThinkingBudget{"minimal": {Tokens: 1024}}}}
		if err := cfg.Check(); (err == nil) != ok || err != nil && !strings.Contains(err.Error(), "models[0].thinking_budgets") {
			t.Errorf("%s: %v", adapter, err)
		}
	}
}

func TestStopTimeout(t *testing.T) {
	for _, c := range []struct {
		engine string
		want   int // 0: refused
	}{
		{`"adapter": "strata"`, 15}, {`"adapter": "pyroclast"`, 30}, {`"internal_port": 18080`, 15}, {`"adapter": "pyroclast", "stop_timeout_s": 20`, 20}, {`"adapter": "pyroclast", "stop_timeout_s": 0`, 0},
	} {
		p := filepath.Join(t.TempDir(), "config.json")
		os.WriteFile(p, []byte(`{"keys": [{"name": "k", "role": "admin", "sha256": "`+strings.Repeat("ab", 32)+`"}],
			"engine": {"binary": "/opt/engine", `+c.engine+`}, "models": [{"id": "m", "weights": "/m/w.gguf"}]}`), 0o600)
		cfg, err := Load(p)
		if (err != nil) != (c.want == 0) || err == nil && cfg.Engine.StopTimeoutS != c.want {
			t.Errorf("%s: %v", c.engine, err)
		}
	}
}

// A file from before the field has it on.
func TestRestartOnLowRAM(t *testing.T) {
	for watchdog, want := range map[string]bool{`{"min_ram_gib": 1.5}`: true, `{"restart_on_low_ram": false}`: false} {
		p := filepath.Join(t.TempDir(), "config.json")
		os.WriteFile(p, []byte(`{"keys": [{"name": "k", "role": "admin", "sha256": "`+strings.Repeat("ab", 32)+`"}],
			"engine": {"binary": "/opt/engine"}, "models": [{"id": "m", "weights": "/m/w.gguf"}], "watchdog": `+watchdog+`}`), 0o600)
		cfg, err := Load(p)
		if err != nil || cfg.Watchdog.RestartOnLowRAM != want {
			t.Errorf("%s: %v %v", watchdog, cfg, err)
		}
	}
}

// The examples are what someone starts from: they have to be right, but for the keys, which nobody has yet.
func TestExamples(t *testing.T) {
	for _, n := range []string{"config.example.json", "config.pyroclast.example.json"} {
		b, err := os.ReadFile(filepath.Join("..", "..", n))
		if err != nil {
			t.Fatal(err)
		}
		s := string(b)
		for i := 0; strings.Contains(s, "REPLACE_WITH_OUTPUT_OF_node_keygen_0000000000000000000000000000"); i++ {
			s = strings.Replace(s, "REPLACE_WITH_OUTPUT_OF_node_keygen_0000000000000000000000000000", strings.Repeat("ab", 31)+string(rune('a'+i))+"0", 1)
		}
		p := filepath.Join(t.TempDir(), "config.json")
		os.WriteFile(p, []byte(s), 0o600)
		if _, err := Load(p); err != nil {
			t.Errorf("%s: %v", n, err)
		}
	}
}
