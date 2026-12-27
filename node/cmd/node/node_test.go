package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/AlexZihaoXu/inference-v1/node/internal/auth"
	"github.com/AlexZihaoXu/inference-v1/node/internal/config"
	"github.com/AlexZihaoXu/inference-v1/node/internal/engine"
	"github.com/AlexZihaoXu/inference-v1/node/internal/fakeengine"
	"github.com/AlexZihaoXu/inference-v1/node/internal/logbuf"
	"github.com/AlexZihaoXu/inference-v1/node/internal/stats"
)

// The test binary doubles as the fake engine process.
func TestMain(m *testing.M) {
	if os.Getenv("FAKE_ENGINE") == "1" {
		fakeengine.Main()
	}
	os.Exit(m.Run())
}

type harness struct {
	t        *testing.T
	node     *Node
	srv      *httptest.Server
	inf, adm string
	rec      string // fake engine record folder
	fx       *stats.Fixture
	cfg      *config.Config
}

func freePort(t *testing.T) int {
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	return l.Addr().(*net.TCPAddr).Port
}

type opts struct {
	settings  map[string]any
	limits    func(*config.LimitsConfig)
	env       map[string]string
	noStart   bool
	keepAlive int
	mmproj    bool // run the engine with a vision projector
	cfgHook   func(*config.Config)
}

func newHarness(t *testing.T, o opts) *harness {
	t.Helper()
	dir := t.TempDir()
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	weights := filepath.Join(dir, "model.gguf")
	os.WriteFile(weights, []byte("GGUF fake weights"), 0o600)
	inf, _ := auth.Generate(auth.RoleInference)
	adm, _ := auth.Generate(auth.RoleAdmin)
	rec := filepath.Join(dir, "rec")
	os.Mkdir(rec, 0o700)
	env := map[string]string{"FAKE_ENGINE": "1", "FAKE_RECORD": rec}
	for k, v := range o.env {
		env[k] = v
	}
	settings := map[string]any{"ctx": 8192.0, "slots": 2.0}
	for k, v := range o.settings {
		settings[k] = v
	}
	temp, top := 0.7, 0.95
	cfg := config.Defaults()
	cfg.Node.Name = "test-node"
	cfg.Keys = []config.KeyConfig{{Name: "webui-inference", Role: "inference", SHA256: auth.Hash(inf)}, {Name: "webui-admin", Role: "admin", SHA256: auth.Hash(adm)}}
	cfg.Engine.Binary, cfg.Engine.Env, cfg.Engine.InternalPort = exe, env, freePort(t)
	cfg.Engine.CkptDir = filepath.Join(dir, "ckpt")
	cfg.Engine.StartTimeoutS, cfg.Engine.StopTimeoutS = 10, 2
	cfg.Engine.Settings = settings
	cfg.Models = []config.ModelConfig{{
		ID: "nemochonk-nano-95b-a7b_mxfp4", Weights: weights,
		Capabilities:   config.Capabilities{Tools: true},
		Defaults:       config.ModelDefaults{Temperature: &temp, TopP: &top, MaxTokens: 1024, ReasoningEffort: "low"},
		ThinkingLevels: map[string]string{"none": "none", "low": "low", "high": "high", "xhigh": "max"},
	}}
	if o.mmproj {
		cfg.Models[0].Mmproj = filepath.Join(dir, "mmproj.gguf")
		os.WriteFile(cfg.Models[0].Mmproj, []byte("GGUF fake projector"), 0o600)
	}
	cfg.StateDir = filepath.Join(dir, "state")
	cfg.Limits.KeepAliveS = 5
	if o.keepAlive > 0 {
		cfg.Limits.KeepAliveS = o.keepAlive
	}
	if o.limits != nil {
		o.limits(&cfg.Limits)
	}
	if o.cfgHook != nil {
		o.cfgHook(&cfg)
	}
	if err := cfg.Check(); err != nil {
		t.Fatal(err)
	}
	logs := logbuf.New(500)
	n, err := Build(&cfg, logs, slog.New(slog.NewJSONHandler(logs.Writer("node"), nil)), true)
	if err != nil {
		t.Fatal(err)
	}
	fx := stats.NewFixture(filepath.Join(dir, "fx"))
	n.Watchdog.FS, n.Stats.FS = stats.FS{Root: fx.Root}, stats.FS{Root: fx.Root}
	n.Server.Live.FS = stats.FS{Root: fx.Root}
	okDisk := func() []stats.Disk { return []stats.Disk{{Role: "root", FreeBytes: 500 << 30, TotalBytes: 1 << 40}} }
	n.Watchdog.Disks = okDisk
	n.Stats.Disk = func(string) (uint64, uint64, bool) { return 500 << 30, 1 << 40, true }
	h := &harness{t: t, node: n, srv: httptest.NewServer(n.Server.Handler()), inf: inf, adm: adm, rec: rec, fx: fx, cfg: &cfg}
	t.Cleanup(func() {
		h.srv.Close()
		n.Engine.Shutdown(0)
	})
	if !o.noStart {
		h.start()
	}
	return h
}

func (h *harness) start() {
	h.t.Helper()
	if err := h.node.Engine.Start(); err != nil {
		h.t.Fatal(err)
	}
	h.node.Engine.Wait()
	if st := h.node.Engine.Status(); st.State != engine.Ready {
		h.t.Fatalf("engine not ready: %+v", st)
	}
}

func (h *harness) do(method, path, key string, body any, hdr ...string) (*http.Response, map[string]any) {
	h.t.Helper()
	var rd io.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		rd = bytes.NewReader(b)
	}
	req, _ := http.NewRequest(method, h.srv.URL+path, rd)
	if key != "" {
		req.Header.Set("Authorization", "Bearer "+key)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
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

func chatBody(content string, extra map[string]any) map[string]any {
	b := map[string]any{"model": "nemochonk-nano-95b-a7b_mxfp4", "messages": []any{map[string]any{"role": "user", "content": content}}}
	for k, v := range extra {
		b[k] = v
	}
	return b
}

func errCode(m map[string]any) string {
	e, _ := m["error"].(map[string]any)
	s, _ := e["code"].(string)
	return s
}

func (h *harness) requests() []map[string]any {
	data, _ := os.ReadFile(filepath.Join(h.rec, "requests.jsonl"))
	var out []map[string]any
	for _, l := range strings.Split(strings.TrimSpace(string(data)), "\n") {
		var m map[string]any
		if json.Unmarshal([]byte(l), &m) == nil {
			out = append(out, m)
		}
	}
	return out
}

func TestAuthErrorsAndRequestIDs(t *testing.T) {
	h := newHarness(t, opts{})
	resp, m := h.do("GET", "/healthz", "", nil)
	if resp.StatusCode != 200 || m["status"] != "up" || len(m) != 1 {
		t.Fatalf("healthz: %d %v", resp.StatusCode, m)
	}
	resp, m = h.do("GET", "/v1/models", "", nil)
	e, _ := m["error"].(map[string]any)
	if resp.StatusCode != 401 || errCode(m) != "unauthorized" || resp.Header.Get("WWW-Authenticate") == "" ||
		e["request_id"] != resp.Header.Get("X-Request-Id") || !strings.HasPrefix(resp.Header.Get("X-Request-Id"), "req_") {
		t.Fatalf("missing key: %d %v %v", resp.StatusCode, m, resp.Header)
	}
	if resp, _ := h.do("GET", "/v1/models", "nk_inf_wrong", nil); resp.StatusCode != 401 {
		t.Fatalf("wrong key: %d", resp.StatusCode)
	}
	if resp, m := h.do("GET", "/v1/admin/engine", h.inf, nil); resp.StatusCode != 403 || errCode(m) != "forbidden" {
		t.Fatalf("inference key on admin: %d", resp.StatusCode)
	}
	if resp, _ := h.do("GET", "/v1/models", h.adm, nil); resp.StatusCode != 200 {
		t.Fatalf("admin key on inference endpoint: %d", resp.StatusCode)
	}
	resp, m = h.do("GET", "/v1/nothing", h.adm, nil, "X-Request-Id", "webui-abc.123")
	if resp.StatusCode != 404 || errCode(m) != "not_found" || resp.Header.Get("X-Request-Id") != "webui-abc.123" {
		t.Fatalf("404 / own request id: %d %v", resp.StatusCode, resp.Header)
	}
	resp, m = h.do("DELETE", "/v1/models", h.adm, nil, "X-Request-Id", "bad id with spaces")
	if resp.StatusCode != 405 || errCode(m) != "method_not_allowed" || !strings.HasPrefix(resp.Header.Get("X-Request-Id"), "req_") {
		t.Fatalf("405 / replaced request id: %d %v", resp.StatusCode, resp.Header)
	}
	if resp.Header.Get("Access-Control-Allow-Origin") != "" {
		t.Fatal("no CORS by default")
	}
	resp, m = h.do("POST", "/v1/chat/completions", h.inf, "not an object")
	if resp.StatusCode != 400 || errCode(m) != "invalid_json" {
		t.Fatalf("bad json: %d %v", resp.StatusCode, m)
	}
}

func TestModelsAndThinkingLevels(t *testing.T) {
	h := newHarness(t, opts{})
	_, m := h.do("GET", "/v1/models", h.inf, nil)
	data := m["data"].([]any)
	md := data[0].(map[string]any)
	th := md["thinking"].(map[string]any)
	if md["id"] != "nemochonk-nano-95b-a7b_mxfp4" || md["max_context"] != 8192.0 || md["slots"] != 2.0 ||
		!strings.HasPrefix(md["fingerprint"].(string), "fp_") || md["owned_by"] != "test-node" ||
		th["default"] != "low" || th["can_disable"] != true || len(th["levels"].([]any)) != 4 {
		t.Fatalf("models: %v", md)
	}
	if _, ok := md["weights"]; ok {
		t.Fatal("weights path must never be sent")
	}

	cases := []struct {
		extra   map[string]any
		applied string
		engine  string
		warned  bool
	}{
		{nil, "low", "low", false},
		{map[string]any{"reasoning_effort": "none"}, "none", "none", false},
		{map[string]any{"reasoning_effort": "high"}, "high", "high", false},
		{map[string]any{"reasoning_effort": "xhigh"}, "xhigh", "max", false},
		{map[string]any{"reasoning_effort": "medium"}, "high", "high", true},
		{map[string]any{"reasoning_effort": "minimal"}, "low", "low", true},
		{map[string]any{"chat_template_kwargs": map[string]any{"enable_thinking": false}}, "none", "none", false},
		{map[string]any{"reasoning": map[string]any{"effort": "max"}}, "xhigh", "max", false},
	}
	for i, c := range cases {
		resp, m := h.do("POST", "/v1/chat/completions", h.inf, chatBody("hi", c.extra))
		if resp.StatusCode != 200 {
			t.Fatalf("case %d: %d %v", i, resp.StatusCode, m)
		}
		msg := m["choices"].([]any)[0].(map[string]any)["message"].(map[string]any)
		reqs := h.requests()
		got := reqs[len(reqs)-1]
		if m["reasoning_effort"] != c.applied || resp.Header.Get("X-Reasoning-Effort") != c.applied ||
			got["reasoning_effort"] != c.engine || (m["warnings"] != nil) != c.warned || msg["content"] != "effort="+c.engine {
			t.Fatalf("case %d: applied %v header %q engine got %v warnings %v content %v", i, m["reasoning_effort"],
				resp.Header.Get("X-Reasoning-Effort"), got["reasoning_effort"], m["warnings"], msg["content"])
		}
		if (c.engine == "none") != (msg["reasoning_content"] == nil) {
			t.Fatalf("case %d: reasoning_content %v", i, msg["reasoning_content"])
		}
		if got["stream"] != true || got["temperature"] != 0.7 {
			t.Fatalf("case %d: the node must always stream from the engine and fill defaults: %v", i, got)
		}
	}
	_, m = h.do("POST", "/v1/chat/completions", h.inf, chatBody("hi", nil))
	u := m["usage"].(map[string]any)
	if u["prompt_tokens"] != 10.0 || u["prompt_tokens_details"].(map[string]any)["cached_tokens"] != 4.0 ||
		!strings.HasPrefix(m["system_fingerprint"].(string), "fp_") || m["object"] != "chat.completion" {
		t.Fatalf("usage/fingerprint: %v", m)
	}
	if resp, m := h.do("POST", "/v1/chat/completions", h.inf, chatBody("hi", map[string]any{"reasoning_effort": "turbo"})); resp.StatusCode != 400 || m["error"].(map[string]any)["param"] != "reasoning_effort" {
		t.Fatalf("bad level: %d %v", resp.StatusCode, m)
	}
	if resp, m := h.do("POST", "/v1/chat/completions", h.inf, map[string]any{"model": "other", "messages": []any{map[string]any{"role": "user", "content": "x"}}}); resp.StatusCode != 404 || errCode(m) != "model_not_found" {
		t.Fatalf("unknown model: %d %v", resp.StatusCode, m)
	}
	if md["capabilities"].(map[string]any)["images"] != false {
		t.Fatalf("no projector, no images: %v", md["capabilities"])
	}
	img := []any{map[string]any{"role": "user", "content": []any{map[string]any{"type": "image_url", "image_url": map[string]any{"url": pngURL}}}}}
	if resp, m := h.do("POST", "/v1/chat/completions", h.inf, map[string]any{"model": "nemochonk-nano-95b-a7b_mxfp4", "messages": img}); resp.StatusCode != 400 || errCode(m) != "images_not_supported" {
		t.Fatalf("images on a text model: %d %v", resp.StatusCode, m)
	}
	if argv, _ := os.ReadFile(filepath.Join(h.rec, "argv.json")); strings.Contains(string(argv), "--mmproj") {
		t.Fatalf("no projector configured, but --mmproj passed: %s", argv)
	}
}

var (
	pngBytes = "\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01"
	pngURL   = "data:image/png;base64," + base64.StdEncoding.EncodeToString([]byte(pngBytes))
	jpegURL  = "data:image/jpeg;base64," + base64.StdEncoding.EncodeToString([]byte("\xff\xd8\xff\xe0\x00\x10JFIF\x00"))
)

func TestImages(t *testing.T) {
	h := newHarness(t, opts{mmproj: true, limits: func(l *config.LimitsConfig) { l.MaxBodyMiB = 1 }})
	_, m := h.do("GET", "/v1/models", h.inf, nil)
	md := m["data"].([]any)[0].(map[string]any)
	if md["capabilities"].(map[string]any)["images"] != true {
		t.Fatalf("projector configured: images must be true: %v", md["capabilities"])
	}
	if _, ok := md["mmproj"]; ok {
		t.Fatal("projector path must never be sent")
	}
	argv, _ := os.ReadFile(filepath.Join(h.rec, "argv.json"))
	if !strings.Contains(string(argv), `"--mmproj",`+strconv.Quote(h.cfg.Models[0].Mmproj)) {
		t.Fatalf("argv lacks --mmproj: %s", argv)
	}
	post := func(msgs ...any) (*http.Response, map[string]any) {
		return h.do("POST", "/v1/chat/completions", h.inf, map[string]any{"model": "nemochonk-nano-95b-a7b_mxfp4", "messages": msgs})
	}
	user := func(parts ...any) any { return map[string]any{"role": "user", "content": parts} }
	text := func(s string) any { return map[string]any{"type": "text", "text": s} }
	image := func(url string) any {
		return map[string]any{"type": "image_url", "image_url": map[string]any{"url": url, "detail": "high"}}
	}

	// Accepted: both image_url forms, mixed with text; a PNG labelled image/jpeg is fine (the engine reads the bytes).
	mislabelled := "data:image/jpeg;base64," + base64.StdEncoding.EncodeToString([]byte(pngBytes))
	resp, m := post(
		map[string]any{"role": "system", "content": "be brief"},
		user(text("first"), image(pngURL), text("then"), map[string]any{"type": "image_url", "image_url": jpegURL}),
		map[string]any{"role": "assistant", "content": "ok"},
		user(image(mislabelled), text("and this?")))
	if resp.StatusCode != 200 {
		t.Fatalf("images: %d %v", resp.StatusCode, m)
	}
	if c := m["choices"].([]any)[0].(map[string]any)["message"].(map[string]any)["content"]; c != "effort=low images=3" {
		t.Fatalf("engine reply: %v", c)
	}
	reqs := h.requests()
	got, _ := json.Marshal(reqs[len(reqs)-1]["images"])
	want, _ := json.Marshal([]string{pngURL, jpegURL, mislabelled})
	if string(got) != string(want) {
		t.Fatalf("images must reach the engine unchanged and in order:\n got %s\nwant %s", got, want)
	}

	b64 := func(b string) string { return base64.StdEncoding.EncodeToString([]byte(b)) }
	webp := b64("RIFF\x10\x00\x00\x00WEBPVP8 ")
	refused := []struct {
		name string
		msgs []any
		code string
	}{
		{"https link", []any{user(image("https://example.com/cat.png"))}, "remote_image_not_allowed"},
		{"http link", []any{user(map[string]any{"type": "image_url", "image_url": "http://example.com/cat.png"})}, "remote_image_not_allowed"},
		{"file link", []any{user(image("file:///etc/passwd"))}, "remote_image_not_allowed"},
		{"webp", []any{user(image("data:image/webp;base64," + webp))}, "unsupported_image_format"},
		{"heic", []any{user(image("data:image/heic;base64," + b64("\x00\x00\x00\x18ftypheic")))}, "unsupported_image_format"},
		{"svg", []any{user(image("data:image/svg+xml;base64," + b64("<svg/>")))}, "unsupported_image_format"},
		{"not an image type", []any{user(image("data:text/plain;base64," + b64("hello")))}, "unsupported_image_format"},
		{"webp labelled png", []any{user(image("data:image/png;base64," + webp))}, "unsupported_image_format"},
		{"not base64", []any{user(image("data:image/png," + pngBytes))}, "invalid_image"},
		{"bad base64", []any{user(image("data:image/png;base64,iVBO R0lG!!"))}, "invalid_image"},
		{"empty data", []any{user(image("data:image/png;base64,"))}, "invalid_image"},
		{"no url", []any{user(map[string]any{"type": "image_url", "image_url": map[string]any{}})}, "invalid_image"},
		{"not an image", []any{user(image("data:image/png;base64," + b64("just some text here")))}, "invalid_image"},
		{"image in assistant", []any{user(text("hi")), map[string]any{"role": "assistant", "content": []any{image(pngURL)}}}, "image_role_not_allowed"},
		{"image in system", []any{map[string]any{"role": "system", "content": []any{image(pngURL)}}, user(text("hi"))}, "image_role_not_allowed"},
		{"input_image", []any{user(map[string]any{"type": "input_image", "image_url": pngURL})}, "invalid_request"},
		{"anthropic image", []any{user(map[string]any{"type": "image", "source": map[string]any{"type": "base64"}})}, "invalid_request"},
	}
	before := len(h.requests())
	for _, c := range refused {
		resp, m := post(c.msgs...)
		e, _ := m["error"].(map[string]any)
		if resp.StatusCode != 400 || errCode(m) != c.code || !strings.HasPrefix(e["param"].(string), "messages[") {
			t.Errorf("%s: %d %v", c.name, resp.StatusCode, m)
		}
	}
	if n := len(h.requests()); n != before {
		t.Fatalf("refused requests must not reach the engine (%d did)", n-before)
	}

	// Over the body cap (1 MiB here): a clear 413.
	big := "data:image/png;base64," + strings.Repeat("A", 2<<20)
	resp, m = post(user(image(big)))
	if resp.StatusCode != 413 || errCode(m) != "payload_too_large" || !strings.Contains(m["error"].(map[string]any)["message"].(string), "base64") {
		t.Fatalf("over the cap: %d %v", resp.StatusCode, m)
	}
}

func TestTruncatedInThinkingToolsAndEngineErrors(t *testing.T) {
	h := newHarness(t, opts{})
	_, m := h.do("POST", "/v1/chat/completions", h.inf, chatBody("hi", map[string]any{"max_tokens": 2}))
	ch := m["choices"].([]any)[0].(map[string]any)
	if ch["finish_reason"] != "length" || ch["truncated_in_thinking"] != true || ch["message"].(map[string]any)["content"] != "" {
		t.Fatalf("truncated in thinking: %v", ch)
	}
	if h.requests()[0]["max_completion_tokens"] != 2.0 {
		t.Fatal("max_tokens must reach the engine as max_completion_tokens")
	}
	_, m = h.do("POST", "/v1/chat/completions", h.inf, chatBody("tool", nil))
	ch = m["choices"].([]any)[0].(map[string]any)
	msg := ch["message"].(map[string]any)
	tc := msg["tool_calls"].([]any)[0].(map[string]any)
	if ch["finish_reason"] != "tool_calls" || msg["content"] != nil || tc["function"].(map[string]any)["name"] != "get_time" || tc["id"] != "call_1" {
		t.Fatalf("tool call: %v", ch)
	}
	resp, m := h.do("POST", "/v1/chat/completions", h.inf, chatBody("toolong", nil))
	if resp.StatusCode != 400 || errCode(m) != "context_length_exceeded" {
		t.Fatalf("too long: %d %v", resp.StatusCode, m)
	}
}

// readSSE reads raw lines until [DONE] or EOF.
func readSSE(t *testing.T, body io.Reader) []string {
	var lines []string
	sc := bufio.NewScanner(body)
	for sc.Scan() {
		if l := sc.Text(); l != "" {
			lines = append(lines, l)
			if l == "data: [DONE]" {
				break
			}
		}
	}
	return lines
}

func TestStreamKeepAliveAndUsage(t *testing.T) {
	h := newHarness(t, opts{keepAlive: 1})
	b, _ := json.Marshal(chatBody("slow:2600", map[string]any{"stream": true, "stream_options": map[string]any{"include_usage": true}, "reasoning_effort": "high"}))
	req, _ := http.NewRequest("POST", h.srv.URL+"/v1/chat/completions", bytes.NewReader(b))
	req.Header.Set("Authorization", "Bearer "+h.inf)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.Header.Get("Content-Type") != "text/event-stream; charset=utf-8" || resp.Header.Get("X-Reasoning-Effort") != "high" {
		t.Fatalf("headers: %v", resp.Header)
	}
	lines := readSSE(t, resp.Body)
	keep, firstReasoning, reasoningN, contentN, prompts := 0, -1, 0, 0, 0
	var usage, finish map[string]any
	for i, l := range lines {
		if l == ": keep-alive" {
			keep++
			continue
		}
		data, _ := strings.CutPrefix(l, "data: ")
		var c map[string]any
		if json.Unmarshal([]byte(data), &c) != nil {
			continue
		}
		if i == 0 && c["reasoning_effort"] != "high" {
			t.Fatalf("first chunk must carry role and the applied level: %s", l)
		}
		if u, ok := c["usage"].(map[string]any); ok {
			usage = u
			if len(c["choices"].([]any)) != 0 {
				t.Fatal("usage chunk has empty choices")
			}
			continue
		}
		if pr, ok := c["prompt"].(map[string]any); ok {
			if len(c["choices"].([]any)) != 0 || pr["tokens"] != 57.0 || pr["cached_tokens"] != 12.0 || firstReasoning >= 0 {
				t.Fatalf("the prompt chunk has its size and no choices, and comes before the first token: %s", l)
			}
			prompts++
			continue
		}
		choice := c["choices"].([]any)[0].(map[string]any)
		d := choice["delta"].(map[string]any)
		if _, ok := d["reasoning_content"]; ok {
			reasoningN++
			if firstReasoning < 0 {
				firstReasoning = i
			}
		}
		if s, ok := d["content"].(string); ok && s != "" {
			contentN++
		}
		if choice["finish_reason"] != nil {
			finish = choice
		}
	}
	if keep < 2 || firstReasoning < 2 {
		t.Fatalf("want keep-alives before the first piece; keep-alives=%d first=%d\n%s", keep, firstReasoning, strings.Join(lines, "\n"))
	}
	if prompts != 1 || reasoningN != 3 || contentN != 1 || finish["finish_reason"] != "stop" || usage == nil || lines[len(lines)-1] != "data: [DONE]" {
		t.Fatalf("stream content: r=%d c=%d finish=%v usage=%v\n%s", reasoningN, contentN, finish, usage, strings.Join(lines, "\n"))
	}
}

func TestStreamClientCancelReachesEngine(t *testing.T) {
	h := newHarness(t, opts{})
	b, _ := json.Marshal(chatBody("long", map[string]any{"stream": true}))
	ctx, cancel := context.WithCancel(context.Background())
	req, _ := http.NewRequestWithContext(ctx, "POST", h.srv.URL+"/v1/chat/completions", bytes.NewReader(b))
	req.Header.Set("Authorization", "Bearer "+h.inf)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	sc := bufio.NewScanner(resp.Body)
	got := 0
	for got < 5 && sc.Scan() {
		if strings.Contains(sc.Text(), `"content":"x"`) {
			got++
		}
	}
	if h.node.Engine.Status().SlotsBusy != 1 {
		t.Fatal("one slot should be busy")
	}
	cancel()
	resp.Body.Close()
	deadline := time.Now().Add(5 * time.Second)
	for {
		ev, _ := os.ReadFile(filepath.Join(h.rec, "events.log"))
		if strings.Contains(string(ev), "cancelled") && h.node.Engine.Status().SlotsBusy == 0 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("engine did not see the cancel (events %q, busy %d)", ev, h.node.Engine.Status().SlotsBusy)
		}
		time.Sleep(50 * time.Millisecond)
	}
}

// joined is a reply put together from the parts it was paused into, the way the web server does it.
type joined struct {
	text, args string // thinking and text; tool call arguments
	callIDs    int
	parts, n   int // responses; completion tokens over all of them
	finish     string
	resumeID   string // of the last part, when it was left paused
	err        string
}

func (h *harness) part(j *joined, body map[string]any) {
	h.t.Helper()
	body["stream"], body["stream_options"] = true, map[string]any{"include_usage": true}
	b, _ := json.Marshal(body)
	req, _ := http.NewRequest("POST", h.srv.URL+"/v1/chat/completions", bytes.NewReader(b))
	req.Header.Set("Authorization", "Bearer "+h.inf)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		h.t.Fatal(err)
	}
	defer resp.Body.Close()
	j.parts++
	j.finish, j.resumeID, j.err = "", "", ""
	for _, l := range readSSE(h.t, resp.Body) {
		var c struct {
			Choices []struct {
				Delta struct {
					Content   string `json:"content"`
					Reasoning string `json:"reasoning_content"`
					ToolCalls []struct {
						ID       string `json:"id"`
						Function struct {
							Arguments string `json:"arguments"`
						} `json:"function"`
					} `json:"tool_calls"`
				} `json:"delta"`
				Finish   string `json:"finish_reason"`
				ResumeID string `json:"resume_id"`
			} `json:"choices"`
			Usage *struct {
				N int `json:"completion_tokens"`
			} `json:"usage"`
			Error *struct {
				Code string `json:"code"`
			} `json:"error"`
		}
		data, ok := strings.CutPrefix(l, "data: ")
		if !ok || json.Unmarshal([]byte(data), &c) != nil {
			continue
		}
		if c.Error != nil {
			j.err = c.Error.Code
		}
		if c.Usage != nil {
			j.n += c.Usage.N
		}
		for _, ch := range c.Choices {
			j.text += ch.Delta.Reasoning + ch.Delta.Content
			for _, t := range ch.Delta.ToolCalls {
				if t.ID != "" {
					j.callIDs++
				}
				j.args += t.Function.Arguments
			}
			if ch.Finish != "" {
				j.finish, j.resumeID = ch.Finish, ch.ResumeID
			}
		}
	}
}

func (h *harness) whole(content string, extra map[string]any, pause int) *joined {
	j := &joined{}
	body := chatBody(content, extra)
	for {
		if pause > 0 {
			body["pause_after"] = pause
		}
		h.part(j, body)
		if j.finish != "paused" {
			return j
		}
		body = map[string]any{"model": "nemochonk-nano-95b-a7b_mxfp4", "resume_id": j.resumeID}
	}
}

func TestPauseAndResume(t *testing.T) {
	h := newHarness(t, opts{})
	one := h.whole("count:30", nil, 0)
	if one.parts != 1 || one.finish != "tool_calls" || one.n != 30 || one.callIDs != 1 || !strings.HasPrefix(one.args, "21 22 ") {
		t.Fatalf("uncut: %+v", one)
	}
	for _, n := range []int{1, 7, 10, 29, 30, 1 << 40} { // pauses inside thinking, text and the tool call
		j := h.whole("count:30", nil, n)
		if j.text != one.text || j.args != one.args || j.callIDs != 1 || j.finish != one.finish || j.n != 30 || j.parts != (30+n-1)/n {
			t.Fatalf("parts of %d: %+v", n, j)
		}
	}
	// the token limit is the whole reply's
	if j := h.whole("count:30", map[string]any{"max_completion_tokens": 12}, 5); j.finish != "length" || j.n != 12 || j.parts != 3 {
		t.Fatalf("limit over all parts: %+v", j)
	}
	// without pause_after the engine isn't asked to pause
	for _, r := range h.requests()[:1] {
		if strings.Contains(strings.Join(anyStrings(r["keys"]), " "), "pause_after") {
			t.Fatalf("pause_after sent though nobody asked: %v", r)
		}
	}
	// a resume_id works once
	j := &joined{}
	h.part(j, map[string]any{"model": "nemochonk-nano-95b-a7b_mxfp4", "messages": []any{map[string]any{"role": "user", "content": "count:30"}}, "pause_after": 5})
	id := j.resumeID
	resume := func() *joined {
		r := &joined{}
		h.part(r, map[string]any{"model": "nemochonk-nano-95b-a7b_mxfp4", "resume_id": id})
		return r
	}
	if r := resume(); j.finish != "paused" || id == "" || r.finish != "tool_calls" || r.n != 25 {
		t.Fatalf("pause %+v, resume %+v", j, r)
	}
	if r := resume(); r.err != "resume_not_found" || r.finish != "" {
		t.Fatalf("second resume: %+v", r)
	}
	// freeing a paused reply
	h.part(j, map[string]any{"model": "nemochonk-nano-95b-a7b_mxfp4", "messages": []any{map[string]any{"role": "user", "content": "count:30"}}, "pause_after": 5})
	path := "/v1/chat/completions/" + j.resumeID
	if r, _ := h.do("DELETE", path, "", nil); r.StatusCode != 401 {
		t.Fatalf("release without a key: %d", r.StatusCode)
	}
	if r, _ := h.do("DELETE", path, h.inf, nil); r.StatusCode != 204 {
		t.Fatalf("release: %d", r.StatusCode)
	}
	for _, p := range []string{path, "/v1/chat/completions/a%2Fb", "/v1/chat/completions/nope"} {
		if r, m := h.do("DELETE", p, h.inf, nil); r.StatusCode != 404 || errCode(m) != "resume_not_found" {
			t.Fatalf("release %s: %d %v", p, r.StatusCode, m)
		}
	}
	if r, _ := h.do("GET", path, h.inf, nil); r.StatusCode != 405 {
		t.Fatalf("GET on a paused reply: %d", r.StatusCode)
	}
}

func anyStrings(v any) (out []string) {
	for _, x := range v.([]any) {
		out = append(out, x.(string))
	}
	return out
}

func TestPauseRequestChecks(t *testing.T) {
	h := newHarness(t, opts{})
	const model = "nemochonk-nano-95b-a7b_mxfp4"
	for param, body := range map[string]map[string]any{
		"pause_after": chatBody("hi", map[string]any{"pause_after": 5}), // not a stream
		"resume_id":   {"model": model, "resume_id": "rsm_1"},           // not a stream
		"messages":    chatBody("hi", map[string]any{"resume_id": "rsm_1", "stream": true}),
	} {
		if r, m := h.do("POST", "/v1/chat/completions", h.inf, body); r.StatusCode != 400 || m["error"].(map[string]any)["param"] != param {
			t.Fatalf("%s: %d %v", param, r.StatusCode, m)
		}
	}
	for _, body := range []map[string]any{
		chatBody("hi", map[string]any{"pause_after": 0, "stream": true}),
		chatBody("hi", map[string]any{"pause_after": -1, "stream": true}),
		{"model": model, "resume_id": "a b", "stream": true},
		{"model": model, "resume_id": "", "stream": true},
	} {
		if r, m := h.do("POST", "/v1/chat/completions", h.inf, body); r.StatusCode != 400 {
			t.Fatalf("%v: %d %v", body, r.StatusCode, m)
		}
	}
	if n := len(h.requests()); n != 0 {
		t.Fatalf("%d bad requests reached the engine", n)
	}
}

func TestQueueFull(t *testing.T) {
	h := newHarness(t, opts{settings: map[string]any{"slots": 1.0}, limits: func(l *config.LimitsConfig) { l.MaxQueue = 1 }})
	var wg sync.WaitGroup
	codes := make([]int, 2)
	for i := 0; i < 2; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			resp, _ := h.do("POST", "/v1/chat/completions", h.inf, chatBody("slow:800", nil))
			codes[i] = resp.StatusCode
		}(i)
		time.Sleep(150 * time.Millisecond)
	}
	_, load := h.do("GET", "/v1/node/load", h.inf, nil)
	resp, m := h.do("POST", "/v1/chat/completions", h.inf, chatBody("hi", nil))
	if resp.StatusCode != 429 || errCode(m) != "queue_full" || resp.Header.Get("Retry-After") == "" {
		t.Fatalf("third request: %d %v", resp.StatusCode, m)
	}
	if load["slots_busy"] != 1.0 || load["queued"] != 1.0 {
		t.Fatalf("load: %v", load)
	}
	wg.Wait()
	if codes[0] != 200 || codes[1] != 200 {
		t.Fatalf("queued requests: %v", codes)
	}
	_, load = h.do("GET", "/v1/node/load", h.inf, nil)
	rec := load["recent"].(map[string]any)
	if rec["requests"] != 2.0 || rec["write_tok_s"] == nil {
		t.Fatalf("recent speeds: %v", load)
	}
}

// A caller can't tell a wait for a slot from the reading of its prompt: the node says it.
func TestQueuedIsSaid(t *testing.T) {
	h := newHarness(t, opts{settings: map[string]any{"slots": 1.0}})
	ask := func(content string, usage bool) string {
		extra := map[string]any{"stream": true}
		if usage {
			extra["stream_options"] = map[string]any{"include_usage": true}
		}
		b, _ := json.Marshal(chatBody(content, extra))
		req, _ := http.NewRequest("POST", h.srv.URL+"/v1/chat/completions", bytes.NewReader(b))
		req.Header.Set("Authorization", "Bearer "+h.inf)
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			return err.Error()
		}
		defer resp.Body.Close()
		out, _ := io.ReadAll(resp.Body)
		return string(out)
	}
	if s := ask("hi", true); strings.Contains(s, "queued") || !strings.Contains(s, "[DONE]") {
		t.Fatalf("no wait, but: %s", s)
	}
	for _, usage := range []bool{true, false} {
		done := make(chan string)
		go func() { done <- ask("slow:600", true) }()
		time.Sleep(150 * time.Millisecond)
		s := ask("hi", usage)
		on, off := strings.Index(s, `"queued":true`), strings.Index(s, `"queued":false`)
		if usage && (on < 0 || off < on || strings.Index(s, `"prompt"`) < off) || !usage && (on >= 0 || off >= 0) || !strings.Contains(s, "[DONE]") {
			t.Fatalf("usage %v: %s", usage, s)
		}
		<-done
	}
}

// Slots of different sizes: a request can wait inside the engine for the large one. Others go on meanwhile, and it is
// counted, said and timed like any other wait.
func TestWaitingInsideTheEngine(t *testing.T) {
	h := newHarness(t, opts{settings: map[string]any{"slot_ctx": "8192,8192,16384"}, limits: func(l *config.LimitsConfig) { l.QueueTimeoutS = 2 }})
	usage := map[string]any{"stream": true, "stream_options": map[string]any{"include_usage": true}}
	type answer struct {
		lines []string
		took  time.Duration
	}
	ask := func(content string, extra map[string]any) answer {
		t0 := time.Now()
		b, _ := json.Marshal(chatBody(content, extra))
		req, _ := http.NewRequest("POST", h.srv.URL+"/v1/chat/completions", bytes.NewReader(b))
		req.Header.Set("Authorization", "Bearer "+h.inf)
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			return answer{[]string{err.Error()}, 0}
		}
		defer resp.Body.Close()
		return answer{readSSE(t, resp.Body), time.Since(t0)}
	}
	later := func(content string, extra map[string]any) chan answer {
		c := make(chan answer, 1)
		go func() { c <- ask(content, extra) }()
		time.Sleep(100 * time.Millisecond)
		return c
	}
	first, second, third := later("large:900", usage), later("large:1", usage), later("large:1", map[string]any{"stream": true})
	_, load := h.do("GET", "/v1/node/load", h.inf, nil)
	list, _ := load["slot_list"].([]any)
	if load["context_room"] != 500000.0 {
		t.Errorf("context_room: %v", load["context_room"])
	}
	if load["slots"] != 3.0 || load["slots_busy"] != 1.0 || load["queued"] != 2.0 || len(list) != 3 {
		t.Fatalf("load: %v", load)
	}
	if l := list[2].(map[string]any); l["ctx"] != 16384.0 || l["tokens"] != 200.0 || l["busy"] != true || len(l) != 3 {
		t.Fatalf("slot: %v", l)
	}
	// Two short ones at once: both have a place, though three requests came before them.
	a, b := later("slow:200", usage), later("slow:200", usage)
	for _, c := range []chan answer{a, b} {
		if x := <-c; x.took > 600*time.Millisecond || strings.Contains(strings.Join(x.lines, ""), "queued") {
			t.Fatalf("a short one waited %v: %v", x.took, x.lines)
		}
	}
	<-first
	s := <-second
	all := strings.Join(s.lines, "\n")
	on, off := strings.Index(all, `"queue":{"slots":1,"waiting":1},"queued":true`), strings.Index(all, `"queued":false`)
	if on < 0 || off < on || !strings.Contains(all, `"queue":{"slots":1,"waiting":2}`) || !strings.HasSuffix(all, "[DONE]") {
		t.Fatalf("the one that waits: %s", all)
	}
	var last struct {
		Timings struct {
			Queue float64 `json:"queue_ms"`
		} `json:"timings"`
	}
	_ = json.Unmarshal([]byte(strings.TrimPrefix(s.lines[len(s.lines)-2], "data: ")), &last)
	if last.Timings.Queue < 500 || last.Timings.Queue > float64(s.took.Milliseconds()) {
		t.Fatalf("queue_ms %v of %v", last.Timings.Queue, s.took)
	}
	if x := strings.Join((<-third).lines, ""); strings.Contains(x, "queue") || !strings.Contains(x, "[DONE]") {
		t.Fatalf("not asked for, but: %s", x)
	}
	// An error of the engine after its stream began keeps its status; and waiting has an end.
	hold := later("large:2600", nil)
	if resp, m := h.do("POST", "/v1/chat/completions", h.inf, chatBody("large:1", nil)); resp.StatusCode != 503 || errCode(m) != "queue_timeout" {
		t.Fatalf("waited too long: %d %v", resp.StatusCode, m)
	}
	<-hold
	if resp, m := h.do("POST", "/v1/chat/completions", h.inf, chatBody("large:bad", nil)); resp.StatusCode != 400 || errCode(m) != "invalid_request" {
		t.Fatalf("an error in the stream: %d %v", resp.StatusCode, m)
	}
	_, load = h.do("GET", "/v1/node/load", h.inf, nil)
	if load["slots_busy"] != 0.0 || load["queued"] != 0.0 {
		t.Fatalf("at the end: %v", load)
	}
}

func TestSlotSizesSetting(t *testing.T) {
	h := newHarness(t, opts{env: map[string]string{"FAKE_FAIL_CTX": "8192,65536"}})
	_, m := h.do("GET", "/v1/admin/settings", h.adm, nil)
	_, load := h.do("GET", "/v1/node/load", h.inf, nil)
	if m["memory"] != nil || load["slot_list"] != nil || m["active"].(map[string]any)["slot_ctx"] != "" {
		t.Fatalf("an engine that does not say: %v %v", m, load)
	}
	settings := m["active"].(map[string]any)
	apply := func(v string) (map[string]any, map[string]any) {
		settings["slot_ctx"] = v
		if resp, m := h.do("PUT", "/v1/admin/settings", h.adm, map[string]any{"settings": settings}); resp.StatusCode != 200 {
			t.Fatalf("%s: %v", v, m)
		}
		h.do("POST", "/v1/admin/engine/restart?drain_timeout_s=5", h.adm, nil)
		h.node.Engine.Wait()
		_, model := h.do("GET", "/v1/models/nemochonk-nano-95b-a7b_mxfp4", h.inf, nil)
		_, m := h.do("GET", "/v1/admin/settings", h.adm, nil)
		return model, m
	}
	model, m := apply("8192,8192,8192,32768")
	mem, _ := m["memory"].(map[string]any)
	if model["slots"] != 4.0 || model["max_context"] != 32768.0 || mem["token_bytes"] != 6400.0 || mem["slot_bytes"] != 7000.0 {
		t.Fatalf("four slots: %v %v", model, mem)
	}
	model, m = apply("8192,65536") // the engine does not start with these
	if model["slots"] != 4.0 || model["max_context"] != 32768.0 || m["last_failed"] == nil || m["active"].(map[string]any)["slot_ctx"] != "8192,8192,8192,32768" {
		t.Fatalf("rolled back: %v %v", model, m)
	}
	model, _ = apply("")
	if model["slots"] != 2.0 || model["max_context"] != 8192.0 {
		t.Fatalf("back to ctx and slots: %v", model)
	}
}

func TestSettingsValidationAndRollback(t *testing.T) {
	h := newHarness(t, opts{env: map[string]string{"FAKE_FAIL_CTX": "12288"}})
	resp, m := h.do("GET", "/v1/admin/settings", h.adm, nil)
	etag := resp.Header.Get("ETag")
	active := m["active"].(map[string]any)
	if etag == "" || active["ctx"] != 8192.0 || m["schema"].(map[string]any)["additionalProperties"] != false {
		t.Fatalf("get settings: %v", m)
	}
	bad := map[string]any{}
	for k, v := range active {
		bad[k] = v
	}
	bad["ctx"], bad["kv"], bad["shell"] = 1.0, "q2", "rm -rf /"
	resp, m = h.do("PUT", "/v1/admin/settings", h.adm, map[string]any{"settings": bad})
	if resp.StatusCode != 400 || errCode(m) != "invalid_settings" || len(m["error"].(map[string]any)["details"].([]any)) != 3 {
		t.Fatalf("invalid settings: %d %v", resp.StatusCode, m)
	}
	failing := map[string]any{}
	for k, v := range active {
		failing[k] = v
	}
	failing["ctx"] = 12288.0
	if resp, _ := h.do("PUT", "/v1/admin/settings", h.adm, map[string]any{"settings": failing}, "If-Match", `"999"`); resp.StatusCode != 412 {
		t.Fatalf("stale If-Match: %d", resp.StatusCode)
	}
	resp, m = h.do("PUT", "/v1/admin/settings", h.adm, map[string]any{"settings": failing}, "If-Match", etag)
	if resp.StatusCode != 200 || m["restart_required"] != true {
		t.Fatalf("save: %d %v", resp.StatusCode, m)
	}
	if resp, _ := h.do("POST", "/v1/admin/engine/restart?drain_timeout_s=5", h.adm, nil); resp.StatusCode != 202 {
		t.Fatalf("restart: %d", resp.StatusCode)
	}
	h.node.Engine.Wait()
	st := h.node.Engine.Status()
	_, m = h.do("GET", "/v1/admin/settings", h.adm, nil)
	if st.State != engine.Ready || !strings.Contains(st.LastError, "rolled back") || m["active"].(map[string]any)["ctx"] != 8192.0 ||
		m["pending"] != nil || m["last_failed"] == nil {
		t.Fatalf("rollback: %+v %v", st, m)
	}
	good := failing
	good["ctx"] = 16384.0
	h.do("PUT", "/v1/admin/settings", h.adm, map[string]any{"settings": good})
	h.do("POST", "/v1/admin/engine/restart", h.adm, nil)
	h.node.Engine.Wait()
	_, m = h.do("GET", "/v1/models", h.inf, nil)
	if h.node.Engine.Status().State != engine.Ready || m["data"].([]any)[0].(map[string]any)["max_context"] != 16384.0 {
		t.Fatalf("new settings not applied: %v", m)
	}
	argv, _ := os.ReadFile(filepath.Join(h.rec, "argv.json"))
	if !strings.Contains(string(argv), `"--ctx","16384"`) || !strings.Contains(string(argv), `"--host","127.0.0.1"`) {
		t.Fatalf("argv: %s", argv)
	}
	_, m = h.do("GET", "/v1/admin/audit", h.adm, nil)
	entries := m["data"].([]any)
	if len(entries) < 4 || entries[0].(map[string]any)["actor"] != "webui-admin" {
		t.Fatalf("audit: %v", m)
	}
	_, m = h.do("GET", "/v1/admin/logs?source=engine&tail=50", h.adm, nil)
	if len(m["data"].([]any)) == 0 {
		t.Fatal("engine logs missing")
	}
	for _, l := range m["data"].([]any) {
		if strings.Contains(l.(map[string]any)["text"].(string), h.adm) {
			t.Fatal("key in logs")
		}
	}
}

func TestDrainOnRestart(t *testing.T) {
	h := newHarness(t, opts{})
	done := make(chan int, 1)
	go func() {
		resp, _ := h.do("POST", "/v1/chat/completions", h.inf, chatBody("slow:1500", nil))
		done <- resp.StatusCode
	}()
	time.Sleep(300 * time.Millisecond)
	if resp, _ := h.do("POST", "/v1/admin/engine/restart?drain_timeout_s=10", h.adm, nil); resp.StatusCode != 202 {
		t.Fatalf("restart: %d", resp.StatusCode)
	}
	time.Sleep(100 * time.Millisecond)
	resp, m := h.do("POST", "/v1/chat/completions", h.inf, chatBody("hi", nil))
	if resp.StatusCode != 503 || errCode(m) != "engine_unavailable" || resp.Header.Get("Retry-After") == "" {
		t.Fatalf("new request while draining: %d %v", resp.StatusCode, m)
	}
	if resp, _ := h.do("GET", "/healthz", "", nil); resp.StatusCode != 503 {
		t.Fatal("healthz must be down while draining")
	}
	if resp, m := h.do("POST", "/v1/admin/engine/stop", h.adm, nil); resp.StatusCode != 409 || errCode(m) != "operation_in_progress" {
		t.Fatalf("second operation: %d %v", resp.StatusCode, m)
	}
	if code := <-done; code != 200 {
		t.Fatalf("running request must finish during drain: %d", code)
	}
	h.node.Engine.Wait()
	if h.node.Engine.Status().State != engine.Ready {
		t.Fatal("engine not back")
	}
	if resp, _ := h.do("POST", "/v1/chat/completions", h.inf, chatBody("hi", nil)); resp.StatusCode != 200 {
		t.Fatal("not serving after restart")
	}
}

func TestWatchdogStopsEngine(t *testing.T) {
	h := newHarness(t, opts{})
	h.fx.SetGPUTemps(60, 110, 80) // hotspot over 108
	h.node.Watchdog.Check()
	if h.node.Engine.Status().State != engine.Ready {
		t.Fatal("one reading must not trip")
	}
	if !h.node.Watchdog.Check() {
		t.Fatal("second reading must trip")
	}
	deadline := time.Now().Add(5 * time.Second)
	for h.node.Engine.Running() && time.Now().Before(deadline) {
		time.Sleep(20 * time.Millisecond)
	}
	st := h.node.Engine.Status()
	if h.node.Engine.Running() || st.State != engine.Tripped || st.LastExit == nil || !strings.Contains(st.LastExit.Reason, "watchdog: GPU hotspot 110 C") {
		t.Fatalf("trip: %+v %+v", st, st.LastExit)
	}
	_, m := h.do("GET", "/v1/node/stats", h.inf, nil)
	ev := m["watchdog"].(map[string]any)["events"].([]any)
	if len(ev) != 1 || ev[0].(map[string]any)["level"] != "trip" || m["engine"].(map[string]any)["state"] != "tripped" {
		t.Fatalf("stats after trip: %v", m["watchdog"])
	}
	for _, k := range []string{"cpu", "memory", "gpus", "disks", "checkpoints"} {
		if m[k] == nil {
			t.Fatalf("stats lacks %s", k)
		}
	}
	if resp, _ := h.do("POST", "/v1/chat/completions", h.inf, chatBody("hi", nil)); resp.StatusCode != 503 {
		t.Fatal("tripped engine must refuse requests")
	}
	h.do("POST", "/v1/admin/engine/start", h.adm, nil)
	h.node.Engine.Wait()
	if st := h.node.Engine.Status(); st.State != engine.Failed || !strings.Contains(st.LastError, "not started") {
		t.Fatalf("start while still hot must be refused: %+v", st)
	}
	h.fx.SetGPUTemps(60, 70, 80)
	h.start()
}

func TestPortInUseRefused(t *testing.T) {
	h := newHarness(t, opts{noStart: true})
	ln, err := net.Listen("tcp", "127.0.0.1:"+strconv.Itoa(h.cfg.Engine.InternalPort))
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	h.node.Engine.Start()
	h.node.Engine.Wait()
	if st := h.node.Engine.Status(); st.State != engine.Failed || !strings.Contains(st.LastError, "already in use") {
		t.Fatalf("a foreign program on the engine port must not count as our engine: %+v", st)
	}
}

func TestStatsStream(t *testing.T) {
	h := newHarness(t, opts{noStart: true})
	if resp, _ := h.do("GET", "/v1/node/stats/stream?interval=11", h.inf, nil); resp.StatusCode != 400 {
		t.Fatal("interval range")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, "GET", h.srv.URL+"/v1/node/stats/stream?interval=1", nil)
	req.Header.Set("Authorization", "Bearer "+h.inf)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	sc := bufio.NewScanner(resp.Body)
	sc.Buffer(make([]byte, 1<<20), 1<<20)
	events := 0
	for events < 2 && sc.Scan() {
		if l, ok := strings.CutPrefix(sc.Text(), "data: "); ok {
			var m map[string]any
			if json.Unmarshal([]byte(l), &m) != nil || m["gpus"] == nil {
				t.Fatalf("bad stats event: %s", l)
			}
			events++
		}
	}
	if events != 2 {
		t.Fatal("want two stats events")
	}
}

func TestLiveStream(t *testing.T) {
	h := newHarness(t, opts{})
	if resp, _ := h.do("GET", "/v1/node/live", "", nil); resp.StatusCode != 401 {
		t.Fatal("needs a key")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, "GET", h.srv.URL+"/v1/node/live", nil)
	req.Header.Set("Authorization", "Bearer "+h.inf)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	sc := bufio.NewScanner(resp.Body)
	next := func() (r stats.Reading) {
		t.Helper()
		for sc.Scan() {
			if l, ok := strings.CutPrefix(sc.Text(), "data: "); ok {
				if err := json.Unmarshal([]byte(l), &r); err != nil {
					t.Fatalf("bad event: %s", l)
				}
				return
			}
		}
		t.Fatal("the stream ended")
		return
	}
	if r := next(); r.GPUW == nil || *r.GPUW != 250 || r.SoCW != nil || *r.TempMemC != 80 || r.SlotsBusy != 0 {
		t.Fatalf("first reading: %+v", r)
	}
	place, err := h.node.Engine.Acquire(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	began := time.Now()
	for next().SlotsBusy != 1 {
	}
	place.Release()
	for next().SlotsBusy != 0 {
	}
	if d := time.Since(began); d > 700*time.Millisecond {
		t.Fatalf("a request that begins or ends must show at once, took %v", d)
	}
}

func TestKeygenAndHashKey(t *testing.T) {
	var out bytes.Buffer
	if err := keygen(nil, &out); err != nil {
		t.Fatal(err)
	}
	s := out.String()
	if !strings.Contains(s, auth.PrefixInference) || !strings.Contains(s, auth.PrefixAdmin) || strings.Count(s, `"sha256"`) != 2 {
		t.Fatalf("keygen output: %s", s)
	}
	out.Reset()
	if err := hashKey([]string{"-role", "admin", "-name", "mine"}, strings.NewReader("short\n"), &out); err == nil {
		t.Fatal("short chosen key accepted")
	}
	key := strings.Repeat("Zx9-", 10)
	if err := hashKey([]string{"-role", "admin", "-name", "mine"}, strings.NewReader(key+"\n"), &out); err != nil || !strings.Contains(out.String(), auth.Hash(key)) {
		t.Fatalf("hash-key: %v %s", err, out.String())
	}
}
