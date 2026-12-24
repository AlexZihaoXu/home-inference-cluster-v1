package main

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/AlexZihaoXu/inference-v1/node/internal/auth"
	"github.com/AlexZihaoXu/inference-v1/node/internal/config"
	"github.com/AlexZihaoXu/inference-v1/node/internal/engine"
)

func (h *harness) events() string {
	b, _ := os.ReadFile(filepath.Join(h.rec, "events.log"))
	return string(b)
}

func (h *harness) canForget() any {
	_, info := h.do("GET", "/v1/node/info", h.inf, nil)
	return info["capabilities"].(map[string]any)["forget"]
}

func (h *harness) forget(id string) (*http.Response, map[string]any) {
	return h.do("DELETE", "/v1/conversations/"+id, h.inf, nil)
}

func TestForget(t *testing.T) {
	h := newHarness(t, opts{})
	if h.canForget() != true {
		t.Fatal("no capability")
	}
	keep := func(id string) string { return fmt.Sprintf(`,"keep":{"id":%q}`, id) }
	first, _, _ := h.ask("u1", "", keep("k1"), sys, q1)
	r := h.requests()
	sent, _ := r[len(r)-1]["keep"].(map[string]any)
	if id, _ := sent["id"].(string); len(id) != 64 || strings.Contains(id, "k1") {
		t.Fatal("the engine gets a name of its own: ", sent)
	}
	other, _, _ := h.ask("u1", nameOf(sys), keep("k2"), a1)
	if resp, m := h.forget("k1"); resp.StatusCode != 204 {
		t.Fatal(resp.StatusCode, m)
	}
	if !strings.Contains(h.events(), "forget "+sent["id"].(string)) {
		t.Fatal("the engine wasn't told: ", h.events())
	}
	// Its own is gone from the node's memory; the system message, which the other one has too, isn't.
	if _, resp, m := h.ask("u1", first, "", a1); resp.StatusCode != 409 || errCode(m) != "thread_unknown" {
		t.Fatal(resp.StatusCode, m)
	}
	if _, resp, m := h.ask("u1", other, keep("k2"), r1); resp.StatusCode != 200 {
		t.Fatal(resp.StatusCode, m)
	}
	// A late request of it is refused before anything of it is remembered or runs.
	n := len(h.requests())
	if _, resp, m := h.ask("u1", "", keep("k1"), sys, q1); resp.StatusCode != 410 || errCode(m) != "conversation_deleted" || resp.Header.Get("X-Thread") != "" || len(h.requests()) != n {
		t.Fatal(resp.StatusCode, m)
	}
	// Again, one that nobody knows, and ids that are none.
	for id, want := range map[string]int{"k1": 204, "unknown": 204, "a%20b": 400, strings.Repeat("x", 129): 400} {
		if resp, m := h.forget(id); resp.StatusCode != want {
			t.Fatal(id, resp.StatusCode, m)
		}
	}
	for _, bad := range []string{`{}`, `{"id":"a b"}`} {
		if _, resp, m := h.ask("u1", "", `,"keep":`+bad, q1); resp.StatusCode != 400 || m["error"].(map[string]any)["param"] != "keep.id" {
			t.Fatal(bad, resp.StatusCode, m)
		}
	}
	if resp, _ := h.do("GET", "/v1/conversations/k1", h.inf, nil); resp.StatusCode != 405 {
		t.Fatal(resp.StatusCode)
	}
	if resp, _ := h.do("DELETE", "/v1/conversations/k1", "", nil); resp.StatusCode != 401 {
		t.Fatal(resp.StatusCode)
	}
	// The ids are in no log.
	_, logs := h.do("GET", "/v1/admin/logs", h.adm, nil)
	if b, _ := json.Marshal(logs); strings.Contains(string(b), "k1") || strings.Contains(string(b), sent["id"].(string)) || !strings.Contains(string(b), "/v1/conversations/{id}") {
		t.Fatal(string(b))
	}
	// Without a name all is as it was, and the engine hears nothing of it.
	h.ask("u1", "", "", q1)
	if r := h.requests(); strings.Contains(strings.Join(anyStrings(r[len(r)-1]["keys"]), " "), "keep") {
		t.Fatal(r[len(r)-1])
	}
}

func TestForgetOnlyWithTheSameKey(t *testing.T) {
	second, _ := auth.Generate(auth.RoleInference)
	h := newHarness(t, opts{cfgHook: func(c *config.Config) {
		c.Keys = append(c.Keys, config.KeyConfig{Name: "other", Role: "inference", SHA256: auth.Hash(second)})
	}})
	name, _, _ := h.ask("u1", "", `,"keep":{"id":"same"}`, sys, q1)
	if resp, _ := h.do("DELETE", "/v1/conversations/same", second, nil); resp.StatusCode != 204 {
		t.Fatal(resp.StatusCode)
	}
	if _, resp, m := h.ask("u1", name, `,"keep":{"id":"same"}`, a1); resp.StatusCode != 200 {
		t.Fatal(resp.StatusCode, m)
	}
}

func TestForgetEndsWhatRuns(t *testing.T) {
	h := newHarness(t, opts{settings: map[string]any{"slots": 1.0}})
	start := func(content string, stream bool) (wait func() (int, string)) {
		var status int
		var body string
		var wg sync.WaitGroup
		wg.Add(1)
		go func() {
			defer wg.Done()
			b, _ := json.Marshal(chatBody(content, map[string]any{"stream": stream, "keep": map[string]any{"id": "k"}}))
			req, _ := http.NewRequest("POST", h.srv.URL+"/v1/chat/completions", strings.NewReader(string(b)))
			req.Header.Set("Authorization", "Bearer "+h.inf)
			resp, err := http.DefaultClient.Do(req)
			if err != nil {
				body = err.Error()
				return
			}
			defer resp.Body.Close()
			status = resp.StatusCode
			all, _ := io.ReadAll(resp.Body)
			body = string(all)
		}()
		return func() (int, string) { wg.Wait(); return status, body }
	}
	running := start("long", true)
	for end := time.Now().Add(5 * time.Second); len(h.requests()) < 1 && time.Now().Before(end); {
		time.Sleep(5 * time.Millisecond)
	}
	queued, silent := start("long", true), start("slow:4000", false)
	for end := time.Now().Add(5 * time.Second); h.node.Engine.Status().Queued < 2 && time.Now().Before(end); {
		time.Sleep(5 * time.Millisecond)
	}
	t0 := time.Now()
	if resp, m := h.forget("k"); resp.StatusCode != 204 || time.Since(t0) > 2*time.Second {
		t.Fatal(resp.StatusCode, m, time.Since(t0))
	}
	if code, body := running(); code != 200 || !strings.Contains(body, "conversation_deleted") {
		t.Fatal(code, body)
	}
	if code, body := queued(); code != 200 || !strings.Contains(body, "conversation_deleted") {
		t.Fatal(code, body)
	}
	if code, body := silent(); code != 410 || !strings.Contains(body, "conversation_deleted") {
		t.Fatal(code, body)
	}
	if st := h.node.Engine.Status(); st.SlotsBusy != 0 || st.Queued != 0 {
		t.Fatalf("%+v", st)
	}
	// A paused reply is known by its first request.
	j := &joined{}
	h.part(j, map[string]any{"model": model, "messages": []any{map[string]any{"role": "user", "content": "count:30"}}, "pause_after": 5, "keep": map[string]any{"id": "p"}})
	if resp, _ := h.forget("p"); resp.StatusCode != 204 {
		t.Fatal(resp.StatusCode)
	}
	again := &joined{}
	if h.part(again, map[string]any{"model": model, "resume_id": j.resumeID}); j.resumeID == "" || again.err != "resume_not_found" {
		t.Fatal(j.resumeID, again)
	}
}

// A deletion is only confirmed when the engine did its part.
func TestForgetIsNotPromised(t *testing.T) {
	h := newHarness(t, opts{noStart: true, env: map[string]string{"FAKE_FORGET_FAIL": "1"}})
	if resp, m := h.forget("k"); resp.StatusCode != 503 || errCode(m) != "engine_unavailable" || resp.Header.Get("Retry-After") == "" {
		t.Fatal("engine off: ", resp.StatusCode, m)
	}
	if h.canForget() != false {
		t.Fatal("not known before it ran")
	}
	h.start()
	if h.canForget() != true {
		t.Fatal("the engine can")
	}
	if resp, m := h.forget("k"); resp.StatusCode != 503 || errCode(m) != "not_forgotten" {
		t.Fatal("the engine failed: ", resp.StatusCode, m)
	}
	if resp, m := h.forget("k"); resp.StatusCode != 204 {
		t.Fatal("again: ", resp.StatusCode, m)
	}
	if err := h.node.Engine.Stop(0); err != nil {
		t.Fatal(err)
	}
	h.node.Engine.Wait()
	if resp, _ := h.forget("k"); resp.StatusCode != 503 || h.canForget() != true || h.node.Engine.Status().State != engine.Stopped {
		t.Fatal("stopped: ", resp.StatusCode, h.canForget())
	}
}

func TestForgetWithAnOlderEngine(t *testing.T) {
	h := newHarness(t, opts{env: map[string]string{"FAKE_NO_FORGET": "1"}})
	if h.canForget() != false {
		t.Fatal("it can't")
	}
	name, resp, _ := h.ask("u1", "", `,"keep":{"id":"k"}`, sys, q1)
	if resp.StatusCode != 200 {
		t.Fatal(resp.StatusCode)
	}
	if r := h.requests(); strings.Contains(strings.Join(anyStrings(r[len(r)-1]["keys"]), " "), "keep") {
		t.Fatal("sent to an engine that doesn't know it")
	}
	if resp, m := h.forget("k"); resp.StatusCode != 501 || errCode(m) != "forget_unsupported" {
		t.Fatal(resp.StatusCode, m)
	}
	if _, resp, _ := h.ask("u1", name, "", a1); resp.StatusCode != 409 { // the node did what it could
		t.Fatal(resp.StatusCode)
	}
}
