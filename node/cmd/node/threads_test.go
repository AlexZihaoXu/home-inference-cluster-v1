package main

import (
	"bytes"
	"compress/gzip"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/AlexZihaoXu/inference-v1/node/internal/config"
	"github.com/AlexZihaoXu/inference-v1/node/internal/threads"
)

const model = "nemochonk-nano-95b-a7b_mxfp4"

// raw sends a body as it is.
func (h *harness) raw(key, body string, hdr ...string) (*http.Response, map[string]any) {
	h.t.Helper()
	req, _ := http.NewRequest("POST", h.srv.URL+"/v1/chat/completions", strings.NewReader(body))
	req.Header.Set("Authorization", "Bearer "+key)
	req.Header.Set("Content-Type", "application/json")
	for i := 0; i+1 < len(hdr); i += 2 {
		req.Header.Set(hdr[i], hdr[i+1])
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		h.t.Fatal(err)
	}
	defer resp.Body.Close()
	data, _ := io.ReadAll(resp.Body)
	var m map[string]any
	_ = json.Unmarshal(data, &m)
	return resp, m
}

// ask sends messages after base ("": all of them) and returns the name the node gives the whole.
func (h *harness) ask(scope, base string, extra string, messages ...string) (name string, resp *http.Response, m map[string]any) {
	h.t.Helper()
	resp, m = h.raw(h.inf, fmt.Sprintf(`{"model":%q,"thread":{"scope":%q,"base":%q},"messages":[%s]%s}`, model, scope, base, strings.Join(messages, ","), extra))
	return resp.Header.Get("X-Thread"), resp, m
}

// got is what the engine was sent last.
func (h *harness) got() string {
	r := h.requests()
	b, _ := json.Marshal(r[len(r)-1]["messages"])
	return string(b)
}

func nameOf(messages ...string) string {
	n := threads.Start
	for _, m := range messages {
		n = threads.Next(n, []byte(m))
	}
	return n.String()
}

const (
	sys = `{"role":"system","content":"Be brief."}`
	q1  = `{"content":"first","role":"user"}`
	a1  = `{"role":"assistant","content":null,"tool_calls":[{"id":"c1","type":"function","function":{"name":"f","arguments":"{}"}}]}`
	r1  = `{"role":"tool","tool_call_id":"c1","content":"<b>&amp;</b> \u003c é"}`
	pic = `{"role":"user","content":[{"type":"text","text":"look"},{"type":"image_url","image_url":{"url":"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB"}}]}`
)

func TestThreadGoesOn(t *testing.T) {
	h := newHarness(t, opts{mmproj: true})
	if _, info := h.do("GET", "/v1/node/info", h.inf, nil); info["capabilities"].(map[string]any)["threads"] != true ||
		info["threads"].(map[string]any)["ttl_s"] != 600.0 || info["request_encodings"].([]any)[0] != "gzip" {
		t.Fatal(info)
	}
	whole, resp, _ := h.ask("u1", "", "", sys, q1)
	if resp.StatusCode != 200 || whole != nameOf(sys, q1) {
		t.Fatal(resp.StatusCode, whole)
	}
	sent := h.got()
	// The answer and a tool's result, with the tools again; then a picture; then the same once more.
	tools := `,"tools":[{"type":"function","function":{"name":"f"}}]`
	two, resp, _ := h.ask("u1", whole, tools, a1, r1)
	if resp.StatusCode != 200 || two != nameOf(sys, q1, a1, r1) {
		t.Fatal(resp.StatusCode, two)
	}
	want := func(ms ...string) string {
		var v any
		_ = json.Unmarshal([]byte("["+strings.Join(ms, ",")+"]"), &v)
		b, _ := json.Marshal(v)
		return string(b)
	}
	if sent != want(sys, q1) || h.got() != want(sys, q1, a1, r1) {
		t.Fatal(h.got())
	}
	three, _, m := h.ask("u1", two, "", pic)
	if h.got() != want(sys, q1, a1, r1, pic) || !strings.Contains(fmt.Sprint(m["choices"]), "images=1") {
		t.Fatal(h.got(), m)
	}
	// Written anew without a word, and with "messages" left out altogether.
	if again, _, _ := h.ask("u1", three, ""); again != three || h.got() != want(sys, q1, a1, r1, pic) {
		t.Fatal(again)
	}
	if resp, _ := h.raw(h.inf, fmt.Sprintf(`{"model":%q,"thread":{"scope":"u1","base":%q}}`, model, three)); resp.StatusCode != 200 {
		t.Fatal(resp.StatusCode)
	}
	// Another branch from the middle.
	if _, resp, _ := h.ask("u1", nameOf(sys, q1, a1), "", r1, q1); resp.StatusCode != 200 || h.got() != want(sys, q1, a1, r1, q1) {
		t.Fatal(h.got())
	}
	// A request that doesn't ask for it gets what it always got.
	if resp, _ := h.raw(h.inf, fmt.Sprintf(`{"model":%q,"messages":[%s]}`, model, `{"role":"user","content":"plain"}`)); resp.Header.Get("X-Thread") != "" {
		t.Fatal(resp.Header)
	}
	_, st := h.do("GET", "/v1/node/stats", h.inf, nil)
	if th := st["threads"].(map[string]any); th["conversations"] != 4.0 || th["messages"] != 6.0 {
		t.Fatal(th)
	}
}

func TestThreadUnknownBeforeAnythingRuns(t *testing.T) {
	h := newHarness(t, opts{limits: func(l *config.LimitsConfig) { l.MaxQueue = 0 }, settings: map[string]any{"slots": 1.0}})
	name, _, _ := h.ask("u1", "", "", sys, q1)
	refused := func(what string, resp *http.Response, m map[string]any) {
		t.Helper()
		if resp.StatusCode != 409 || errCode(m) != "thread_unknown" || resp.Header.Get("X-Thread") != "" {
			t.Fatal(what, resp.StatusCode, m)
		}
	}
	// The only slot is taken: a request that needed one would get 429.
	req, _ := http.NewRequest("POST", h.srv.URL+"/v1/chat/completions", strings.NewReader(fmt.Sprintf(`{"model":%q,"stream":true,"messages":[{"role":"user","content":"long"}]}`, model)))
	req.Header.Set("Authorization", "Bearer "+h.inf)
	busy, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer busy.Body.Close()
	for end := time.Now().Add(5 * time.Second); len(h.requests()) < 2 && time.Now().Before(end); {
		time.Sleep(10 * time.Millisecond)
	}
	n := len(h.requests())
	_, resp, m := h.ask("u2", name, "", q1)
	refused("another scope", resp, m)
	_, resp, m = h.ask("", name, "", q1)
	refused("no scope", resp, m)
	resp, m = h.raw(h.adm, fmt.Sprintf(`{"model":%q,"thread":{"scope":"u1","base":%q},"messages":[%s]}`, model, name, q1))
	refused("another key", resp, m)
	_, resp, m = h.ask("u1", nameOf(q1), "", q1)
	refused("never seen", resp, m)
	_, resp, m = h.ask("u1", threads.Start.String(), "", q1)
	refused("the empty one", resp, m)
	// The right one is only turned away for want of a slot, and is remembered all the same.
	next, resp, m := h.ask("u1", name, "", q1)
	if resp.StatusCode != 429 || next != nameOf(sys, q1, q1) {
		t.Fatal(resp.StatusCode, m, next)
	}
	if len(h.requests()) != n {
		t.Fatal("the engine was asked")
	}
	for body, param := range map[string]string{
		`"thread":{"base":"abc"},"messages":[` + q1 + `]`:                                       "thread.base",
		`"thread":{"scope":"a b"},"messages":[` + q1 + `]`:                                      "thread.scope",
		`"thread":{},"messages":[]`:                                                             "messages",
		`"thread":{}`:                                                                           "messages",
		`"thread":{"scope":"u1","base":"` + name + `"},"messages":[{"role":"x"}]`:               "messages[0].role",
		`"thread":{"scope":"u1","base":"` + name + `"},"messages":7`:                            "messages",
		`"thread":{"scope":"u1","base":"` + name + `"},"temperature":9,"messages":[` + q1 + `]`: "temperature",
	} {
		resp, m := h.raw(h.inf, `{"model":"`+model+`",`+body+`}`)
		e, _ := m["error"].(map[string]any)
		if resp.StatusCode != 400 || e["param"] != param || resp.Header.Get("X-Thread") != "" {
			t.Errorf("%s: %d %v", body, resp.StatusCode, m)
		}
	}
}

func TestThreadOffTooLargeAndAfterARestart(t *testing.T) {
	h := newHarness(t, opts{cfgHook: func(c *config.Config) { c.Threads.MaxMiB = 0 }})
	if name, resp, _ := h.ask("u", "", "", q1); resp.StatusCode != 200 || name != "" {
		t.Fatal(name)
	}
	if _, resp, _ := h.ask("u", nameOf(q1), "", q1); resp.StatusCode != 409 {
		t.Fatal(resp.StatusCode)
	}
	h2 := newHarness(t, opts{limits: func(l *config.LimitsConfig) { l.MaxBodyMiB = 1 }})
	_, info := h2.do("GET", "/v1/node/info", h2.inf, nil)
	if info["capabilities"].(map[string]any)["threads"] != true {
		t.Fatal(info)
	}
	large := `{"role":"user","content":"` + strings.Repeat("x", 600<<10) + `"}`
	name, resp, _ := h2.ask("u", "", "", large)
	if resp.StatusCode != 200 || name == "" {
		t.Fatal(resp.StatusCode)
	}
	// The limit is on the whole, however it gets here.
	if _, resp, m := h2.ask("u", name, "", large); resp.StatusCode != 413 || errCode(m) != "payload_too_large" {
		t.Fatal(resp.StatusCode, m)
	}
}

func TestThreadWithPauses(t *testing.T) {
	h := newHarness(t, opts{})
	name, _, _ := h.ask("u", "", "", sys, q1)
	j := &joined{}
	thread := map[string]any{"scope": "u", "base": name}
	h.part(j, map[string]any{"model": model, "stream": true, "pause_after": 4, "thread": thread,
		"messages": []any{map[string]any{"role": "user", "content": "count:9"}}})
	if j.finish != "paused" {
		t.Fatalf("%+v", j)
	}
	for j.finish == "paused" {
		h.part(j, map[string]any{"model": model, "stream": true, "pause_after": 4, "resume_id": j.resumeID, "thread": thread})
	}
	if whole := h.whole("count:9", nil, 0); j.finish != whole.finish || j.text != whole.text || j.args != whole.args {
		t.Fatalf("%+v, want %+v", j, whole)
	}
}

func packed(t *testing.T, s string) string {
	t.Helper()
	var b bytes.Buffer
	z := gzip.NewWriter(&b)
	_, _ = io.WriteString(z, s)
	z.Close()
	return b.String()
}

func TestGzipBody(t *testing.T) {
	h := newHarness(t, opts{limits: func(l *config.LimitsConfig) { l.MaxBodyMiB = 2 }})
	body := fmt.Sprintf(`{"model":%q,"thread":{},"messages":[%s,%s]}`, model, sys, q1)
	resp, _ := h.raw(h.inf, packed(t, body), "Content-Encoding", "gzip")
	if resp.StatusCode != 200 || resp.Header.Get("X-Thread") != nameOf(sys, q1) {
		t.Fatal(resp.StatusCode)
	}
	bomb := packed(t, `{"model":"`+strings.Repeat("0", 200<<20))
	if len(bomb) > 1<<20 {
		t.Fatal(len(bomb))
	}
	for name, c := range map[string]struct {
		body, encoding string
		status         int
		code           string
	}{
		"a bomb":     {bomb, "gzip", 413, "payload_too_large"},
		"not gzip":   {body, "gzip", 400, "invalid_encoding"},
		"cut short":  {packed(t, body)[:40], "gzip", 400, "invalid_json"},
		"another":    {body, "br", 415, "unsupported_media_type"},
		"twice":      {packed(t, packed(t, body)), "gzip, gzip", 415, "unsupported_media_type"},
		"as it is":   {body, "identity", 200, ""},
		"plain text": {packed(t, body), "", 400, "invalid_json"},
	} {
		resp, m := h.raw(h.inf, c.body, "Content-Encoding", c.encoding)
		if resp.StatusCode != c.status || errCode(m) != c.code {
			t.Errorf("%s: %d %v", name, resp.StatusCode, m)
		}
	}
}

// Nothing of a conversation gets into a log, whatever happens to it.
func TestThreadsAreNotLogged(t *testing.T) {
	h := newHarness(t, opts{})
	secret := `{"role":"user","content":"marzipan-4711"}`
	name, _, _ := h.ask("u", "", "", secret)
	h.ask("u", name, "", secret)
	h.ask("x", name, "", secret)
	_, logs := h.do("GET", "/v1/admin/logs?source=node&tail=2000", h.adm, nil)
	_, audit := h.do("GET", "/v1/admin/audit", h.adm, nil)
	if s := fmt.Sprint(logs, audit); !strings.Contains(s, "/v1/chat/completions") || strings.Contains(s, "marzipan") || strings.Contains(s, name) {
		t.Fatal(s)
	}
}
