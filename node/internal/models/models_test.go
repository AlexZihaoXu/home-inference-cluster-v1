package models

import (
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/AlexZihaoXu/inference-v1/node/internal/config"
	"github.com/AlexZihaoXu/inference-v1/node/internal/thinking"
)

func TestValidID(t *testing.T) {
	good := []string{"qwen-3-8-flash-next_iq4_xxs", "nemochonk-nano-95b-a7b_mxfp4", "a", "m1", "llama.3.1-8b", strings.Repeat("a", 64)}
	bad := []string{"", "Qwen", "-lead", "trail-", "_x", "x.", "has space", "slash/no", strings.Repeat("a", 65), "ünï", "a\n"}
	for _, s := range good {
		if !ValidID(s) {
			t.Errorf("%q should be valid", s)
		}
	}
	for _, s := range bad {
		if ValidID(s) {
			t.Errorf("%q should be invalid", s)
		}
	}
}

func TestShardsAndFingerprint(t *testing.T) {
	dir := t.TempDir()
	a := filepath.Join(dir, "M-00001-of-00002.gguf")
	b := filepath.Join(dir, "M-00002-of-00002.gguf")
	os.WriteFile(a, []byte("one"), 0o600)
	os.WriteFile(b, []byte("two"), 0o600)
	s := Shards(a)
	if len(s) != 2 || s[1] != b {
		t.Fatalf("shards: %v", s)
	}
	f1, err := FileFingerprint(s)
	if err != nil {
		t.Fatal(err)
	}
	os.WriteFile(b, []byte("TWO"), 0o600)
	f2, _ := FileFingerprint(s)
	if f1 == f2 {
		t.Fatal("fingerprint must change when a shard changes")
	}
	if Fingerprint(f1, "strata", "kv=q8_0") == Fingerprint(f1, "strata", "kv=bf16") {
		t.Fatal("fingerprint must change with numerics")
	}
}

func TestWeightsFingerprintCountsProjector(t *testing.T) {
	dir := t.TempDir()
	w, p := filepath.Join(dir, "m.gguf"), filepath.Join(dir, "mmproj.gguf")
	os.WriteFile(w, []byte("weights"), 0o600)
	os.WriteFile(p, []byte("projector"), 0o600)
	plain, _ := FileFingerprint([]string{w})
	m := &Model{Weights: w}
	if f, _ := m.WeightsFingerprint(); f != plain {
		t.Fatal("without a projector the fingerprint must be the weights' own")
	}
	m.Mmproj = p
	f1, err := m.WeightsFingerprint()
	if err != nil || f1 == plain {
		t.Fatalf("the projector must count: %v", err)
	}
	os.WriteFile(p, []byte("PROJECTOR"), 0o600)
	if f2, _ := m.WeightsFingerprint(); f2 == f1 {
		t.Fatal("a changed projector must change the fingerprint")
	}
	m.Mmproj = filepath.Join(dir, "missing.gguf")
	if _, err := m.WeightsFingerprint(); err == nil {
		t.Fatal("a missing projector must be an error")
	}
}

func withBudgets(b map[string]config.ThinkingBudget) config.ModelConfig {
	return config.ModelConfig{ID: "m", Weights: "/m.gguf", Defaults: config.ModelDefaults{MaxTokens: 100, ReasoningEffort: "low"},
		ThinkingLevels: map[string]string{"none": "none", "minimal": "low", "low": "low"}, ThinkingBudgets: b}
}

func TestThinkingBudgets(t *testing.T) {
	note := func(at int, text string) config.ThinkingNote { return config.ThinkingNote{AtPercent: at, Text: text} }
	m, err := FromConfig(withBudgets(map[string]config.ThinkingBudget{
		"minimal": {Tokens: 1024, Notes: []config.ThinkingNote{note(0, "a"), note(33, "b"), note(67, "c"), note(90, "d"), note(100, "e")}},
		"low":     {Tokens: 100000}, // without notes: only a limit
	}))
	if err != nil {
		t.Fatal(err)
	}
	r := m.Thinking.Resolve(thinking.Request{Level: thinking.Minimal, Explicit: true})
	want := []thinking.Note{{At: 0, Text: "a"}, {At: 337, Text: "b"}, {At: 686, Text: "c"}, {At: 921, Text: "d"}, {At: 1024, Text: "e"}}
	if r.EngineValue != "low" || r.Note != "" || r.Budget.Tokens != 1024 || !slices.Equal(r.Budget.Notes, want) {
		t.Fatalf("minimal: %+v", r)
	}
	if r := m.Thinking.Resolve(thinking.Request{}); r.Budget.Tokens != 100000 || r.Budget.Notes != nil {
		t.Fatalf("low: %+v", r)
	}
	if r := m.Thinking.Resolve(thinking.Request{Level: thinking.None, Explicit: true}); r.Budget.Tokens != 0 {
		t.Fatalf("none: %+v", r)
	}
	for _, c := range []struct {
		level  string
		tokens int
		notes  []config.ThinkingNote
		say    string
	}{
		{"high", 1024, nil, `"high" is not one of`}, {"Minimal", 1024, nil, `"Minimal" is not one of`}, {"tiny", 1024, nil, `"tiny" is not one of`},
		{"none", 1024, nil, "none doesn't think"}, {"minimal", 0, nil, "tokens: 0 not in"}, {"minimal", 99, nil, "tokens: 99 not in"},
		{"minimal", 1024, []config.ThinkingNote{note(101, "a")}, "notes[0].at_percent: 101"},
		{"minimal", 1024, []config.ThinkingNote{note(33, "a"), note(33, "b")}, "notes[1].at_percent: 33 must be more"},
		{"minimal", 1024, []config.ThinkingNote{note(0, " \n")}, "notes[0].text"},
		{"minimal", 1024, []config.ThinkingNote{note(0, strings.Repeat("a", 1001))}, "notes[0].text"},
		{"minimal", 1024, make([]config.ThinkingNote, 17), "at most 16 notes"},
	} {
		_, err := FromConfig(withBudgets(map[string]config.ThinkingBudget{c.level: {Tokens: c.tokens, Notes: c.notes}}))
		if err == nil || !strings.Contains(err.Error(), c.say) {
			t.Errorf("%s %d %v: %v", c.level, c.tokens, c.notes, err)
		}
	}
}

// The models of the examples have to be right too.
func TestExamples(t *testing.T) {
	for n, levels := range map[string]int{"config.example.json": 4, "config.pyroclast.example.json": 5} {
		b, err := os.ReadFile(filepath.Join("..", "..", n))
		if err != nil {
			t.Fatal(err)
		}
		var c config.Config
		if err := json.Unmarshal(b, &c); err != nil {
			t.Fatal(err)
		}
		if m, err := FromConfig(c.Models[0]); err != nil || len(m.Thinking.Levels()) != levels {
			t.Errorf("%s: %v", n, err)
		}
	}
}
