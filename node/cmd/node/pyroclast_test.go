package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/AlexZihaoXu/inference-v1/node/internal/config"
)

// The other engine, through the same node: how it is started, a reply, a wait that is told, and forgetting.
func TestPyroclast(t *testing.T) {
	h := newHarness(t, opts{cfgHook: func(c *config.Config) {
		c.Engine.Adapter, c.Engine.DraftDir = "pyroclast", "/models/head"
	}})
	argv, _ := os.ReadFile(filepath.Join(h.rec, "argv.json"))
	if !strings.HasPrefix(string(argv), `["serve","--model",`) || !strings.Contains(string(argv), `"--draft","/models/head"`) || !strings.Contains(string(argv), `"--chats-dir"`) {
		t.Fatal(string(argv))
	}
	_, info := h.do("GET", "/v1/node/info", h.inf, nil)
	if e, _ := info["engine"].(map[string]any); info["adapter"] != "pyroclast" || e["name"] != "pyroclast" || h.canForget() != true {
		t.Fatal(info)
	}
	if _, resp, m := h.ask("u1", "", `,"keep":{"id":"k1"}`, sys, q1); resp.StatusCode != 200 {
		t.Fatal(resp.StatusCode, m)
	}
	r := h.requests()
	last := r[len(r)-1]
	sent, _ := last["keep"].(map[string]any)
	keys := ""
	for _, k := range last["keys"].([]any) {
		keys += " " + k.(string)
	}
	if sent["id"] == nil || !strings.Contains(keys, "say_waiting") {
		t.Fatal(last)
	}
	if resp, m := h.forget("k1"); resp.StatusCode != 204 || !strings.Contains(h.events(), "forget "+sent["id"].(string)) {
		t.Fatal(resp.StatusCode, m, h.events())
	}
}

// Minimal is a level of its own when the config says so: the engine gets its value for Low, with a budget and notes.
func TestThinkingBudget(t *testing.T) {
	budgets := map[string]config.ThinkingBudget{"minimal": {Tokens: 1000, Notes: []config.ThinkingNote{{AtPercent: 0, Text: "Short.\n"}, {AtPercent: 100, Text: "\nDone."}}}}
	run := func(with bool) *harness {
		return newHarness(t, opts{cfgHook: func(c *config.Config) {
			c.Engine.Adapter, c.Engine.DraftDir = "pyroclast", "/models/head"
			if with {
				c.Models[0].ThinkingLevels = map[string]string{"none": "none", "minimal": "low", "low": "low", "high": "high", "xhigh": "max"}
				c.Models[0].ThinkingBudgets = budgets
			}
		}})
	}
	h := run(true)
	_, m := h.do("GET", "/v1/models", h.inf, nil)
	if got := fmt.Sprint(m["data"].([]any)[0].(map[string]any)["thinking"].(map[string]any)["levels"]); got != "[none minimal low high xhigh]" {
		t.Fatal(got)
	}
	ask := func(h *harness, effort string) (string, bool, map[string]any) {
		resp, m := h.do("POST", "/v1/chat/completions", h.inf, chatBody("hi", map[string]any{"reasoning_effort": effort}))
		if resp.StatusCode != 200 {
			t.Fatal(resp.StatusCode, m)
		}
		r := h.requests()
		return resp.Header.Get("X-Reasoning-Effort"), m["warnings"] != nil, r[len(r)-1]
	}
	applied, warned, got := ask(h, "minimal")
	notes, _ := json.Marshal(got["reasoning_notes"])
	if applied != "minimal" || warned || got["reasoning_effort"] != "low" || got["reasoning_budget_tokens"] != 1000.0 ||
		string(notes) != `[{"at":0,"text":"Short.\n"},{"at":1000,"text":"\nDone."}]` {
		t.Fatal(applied, warned, got)
	}
	none := func(got map[string]any) bool { // the fields aren't even sent
		keys := fmt.Sprint(got["keys"])
		return !strings.Contains(keys, "reasoning_budget_tokens") && !strings.Contains(keys, "reasoning_notes")
	}
	if applied, _, got := ask(h, "low"); applied != "low" || got["reasoning_effort"] != "low" || !none(got) {
		t.Fatal(applied, got)
	}
	// without the setting: as before
	if applied, warned, got := ask(run(false), "minimal"); applied != "low" || !warned || got["reasoning_effort"] != "low" || !none(got) {
		t.Fatal(applied, warned, got)
	}
}
