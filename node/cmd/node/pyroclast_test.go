package main

import (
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
