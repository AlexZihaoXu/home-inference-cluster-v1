package main

import (
	"encoding/base64"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/AlexZihaoXu/inference-v1/node/internal/auth"
	"github.com/AlexZihaoXu/inference-v1/node/internal/config"
	"github.com/AlexZihaoXu/inference-v1/node/internal/logbuf"
	"github.com/AlexZihaoXu/inference-v1/node/internal/webfetch"
)

// fakeFetcher speaks the fetcher's protocol with canned answers by URL.
type fakeFetcher struct {
	srv    *httptest.Server
	secret string
	calls  atomic.Int64
	last   atomic.Value // webfetch.Request
}

func newFakeFetcher(t *testing.T) *fakeFetcher {
	f := &fakeFetcher{secret: strings.Repeat("k", 40)}
	f.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/healthz" {
			w.Write([]byte(`{"status":"up"}`))
			return
		}
		if r.Header.Get("Authorization") != "Bearer "+f.secret {
			w.WriteHeader(401)
			w.Write([]byte(`{"error":{"code":"unauthorized","message":"missing or wrong secret"}}`))
			return
		}
		f.calls.Add(1)
		var req webfetch.Request
		json.NewDecoder(r.Body).Decode(&req)
		f.last.Store(req)
		w.Header().Set("Content-Type", "application/json")
		switch {
		case strings.Contains(req.URL, "slow"):
			time.Sleep(400 * time.Millisecond)
			w.Write([]byte(`{"object":"web.fetch","status":200,"url":"` + req.URL + `","content_type":"text/plain","body_base64":"","bytes":0}`))
		case strings.Contains(req.URL, "rebind"):
			w.WriteHeader(403)
			w.Write([]byte(`{"error":{"code":"blocked","message":"rebind.example.com resolves to an address that is not allowed (private)"}}`))
		case strings.Contains(req.URL, "garbage"):
			w.Write([]byte(`not json`))
		default:
			b := base64.StdEncoding.EncodeToString([]byte("<p>hi</p>"))
			w.Write([]byte(`{"object":"web.fetch","status":200,"url":"` + req.URL + `","content_type":"text/html","body_base64":"` + b + `","bytes":9,"truncated":false,"redirects":0,"ms":5}`))
		}
	}))
	t.Cleanup(f.srv.Close)
	return f
}

func writeSecret(t *testing.T, s string) string {
	p := filepath.Join(t.TempDir(), "webfetch.secret")
	if err := os.WriteFile(p, []byte(s+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	return p
}

func TestWebProxy(t *testing.T) {
	ff := newFakeFetcher(t)
	webKey, _ := auth.GenerateWeb()
	h := newHarness(t, opts{noStart: true, cfgHook: func(c *config.Config) {
		c.Keys = append(c.Keys, config.KeyConfig{Name: "webui-web", Role: "inference", SHA256: auth.Hash(webKey), Permissions: []string{"web"}})
		c.Web = config.WebConfig{Enabled: true, FetcherURL: ff.srv.URL, FetcherSecretFile: writeSecret(t, ff.secret), MaxConcurrent: 1, TimeoutS: 5}
	}})
	get := map[string]any{"url": "https://example.com/a?q=secret-query"}

	// The web permission is separate: inference and admin keys don't have it.
	for _, k := range []string{h.inf, h.adm} {
		if resp, m := h.do("POST", "/v1/web/fetch", k, get); resp.StatusCode != 403 || errCode(m) != "forbidden" {
			t.Fatalf("key without web: %d %v", resp.StatusCode, m)
		}
	}
	if resp, _ := h.do("POST", "/v1/web/fetch", "", get); resp.StatusCode != 401 {
		t.Fatalf("no key: %d", resp.StatusCode)
	}
	resp, m := h.do("POST", "/v1/web/fetch", webKey, get)
	if resp.StatusCode != 200 || m["object"] != "web.fetch" || m["status"] != 200.0 || m["content_type"] != "text/html" {
		t.Fatalf("fetch: %d %v", resp.StatusCode, m)
	}
	if last := ff.last.Load().(webfetch.Request); last.Method != "GET" || last.TimeoutMs != 5000 { // the default 15 s, capped at web.timeout_s
		t.Fatalf("forwarded request: %+v", last)
	}
	// Refused on the node before the fetcher sees it.
	before := ff.calls.Load()
	for _, b := range []map[string]any{
		{"url": "http://10.0.0.1/"}, {"url": "http://100.100.1.2:8090/v1/models"}, {"url": "http://localhost/"},
		{"url": "file:///etc/passwd"}, {"url": "https://example.com:22/"},
	} {
		if resp, m := h.do("POST", "/v1/web/fetch", webKey, b); resp.StatusCode != 403 || errCode(m) != "blocked" {
			t.Fatalf("%v: %d %v", b, resp.StatusCode, m)
		}
	}
	for _, b := range []map[string]any{
		{}, {"url": "https://example.com/", "method": "DELETE"}, {"url": "https://example.com/", "headers": map[string]string{"Cookie": "a"}},
		{"url": "https://example.com/", "extra": 1},
	} {
		if resp, m := h.do("POST", "/v1/web/fetch", webKey, b); resp.StatusCode != 400 {
			t.Fatalf("%v: %d %v", b, resp.StatusCode, m)
		}
	}
	if ff.calls.Load() != before {
		t.Fatal("refused requests reached the fetcher")
	}
	// The fetcher's own refusals pass through (DNS answers only the fetcher sees).
	if resp, m := h.do("POST", "/v1/web/fetch", webKey, map[string]any{"url": "https://rebind.example.com/"}); resp.StatusCode != 403 || errCode(m) != "blocked" {
		t.Fatalf("fetcher refusal: %d %v", resp.StatusCode, m)
	}
	if resp, m := h.do("POST", "/v1/web/fetch", webKey, map[string]any{"url": "https://garbage.example.com/"}); resp.StatusCode != 502 || errCode(m) != "web_unavailable" {
		t.Fatalf("garbage: %d %v", resp.StatusCode, m)
	}
	// One at a time (max_concurrent 1).
	done := make(chan struct{})
	go func() {
		h.do("POST", "/v1/web/fetch", webKey, map[string]any{"url": "https://slow.example.com/"})
		close(done)
	}()
	time.Sleep(100 * time.Millisecond)
	if resp, m := h.do("POST", "/v1/web/fetch", webKey, get); resp.StatusCode != 429 || errCode(m) != "web_busy" {
		t.Fatalf("busy: %d %v", resp.StatusCode, m)
	}
	<-done

	// Advertised in info and stats.
	_, info := h.do("GET", "/v1/node/info", h.inf, nil)
	if c := info["capabilities"].(map[string]any); c["web_fetch"] != true || c["chat"] != true {
		t.Fatalf("info: %v", info)
	}
	_, st := h.do("GET", "/v1/node/stats", h.inf, nil)
	if w := st["web"].(map[string]any); w["enabled"] != true || w["fetcher"] != "up" || w["requests_total"].(float64) < 2 {
		t.Fatalf("stats: %v", st["web"])
	}

	// Fetcher down: 503; a wrong secret is this node's problem: 503 too.
	ff.srv.Close()
	if resp, m := h.do("POST", "/v1/web/fetch", webKey, get); resp.StatusCode != 503 || errCode(m) != "web_unavailable" {
		t.Fatalf("down: %d %v", resp.StatusCode, m)
	}
}

func TestWebProxyWrongSecretAndOff(t *testing.T) {
	ff := newFakeFetcher(t)
	webKey, _ := auth.GenerateWeb()
	h := newHarness(t, opts{noStart: true, cfgHook: func(c *config.Config) {
		c.Keys = append(c.Keys, config.KeyConfig{Name: "web", Role: "inference", SHA256: auth.Hash(webKey), Permissions: []string{"web"}})
		c.Web = config.WebConfig{Enabled: true, FetcherURL: ff.srv.URL, FetcherSecretFile: writeSecret(t, strings.Repeat("w", 40)), MaxConcurrent: 2, TimeoutS: 5}
	}})
	if resp, m := h.do("POST", "/v1/web/fetch", webKey, map[string]any{"url": "https://example.com/"}); resp.StatusCode != 503 || !strings.Contains(m["error"].(map[string]any)["message"].(string), "secret") {
		t.Fatalf("wrong secret: %d %v", resp.StatusCode, m)
	}

	off := newHarness(t, opts{noStart: true, cfgHook: func(c *config.Config) {
		c.Keys = append(c.Keys, config.KeyConfig{Name: "web", Role: "inference", SHA256: auth.Hash(webKey), Permissions: []string{"web"}})
	}})
	if resp, m := off.do("POST", "/v1/web/fetch", webKey, map[string]any{"url": "https://example.com/"}); resp.StatusCode != 404 || errCode(m) != "web_disabled" {
		t.Fatalf("off: %d %v", resp.StatusCode, m)
	}
	_, info := off.do("GET", "/v1/node/info", off.inf, nil)
	if info["capabilities"].(map[string]any)["web_fetch"] != false {
		t.Fatalf("info: %v", info)
	}
}

func TestProxyOnlyNode(t *testing.T) {
	ff := newFakeFetcher(t)
	webKey, _ := auth.GenerateWeb()
	adm, _ := auth.Generate(auth.RoleAdmin)
	dir := t.TempDir()
	cfg := config.Defaults()
	cfg.Engine = config.EngineConfig{Adapter: "none"}
	cfg.Keys = []config.KeyConfig{
		{Name: "web", Role: "inference", SHA256: auth.Hash(webKey), Permissions: []string{"web"}},
		{Name: "adm", Role: "admin", SHA256: auth.Hash(adm)},
	}
	cfg.StateDir = dir
	cfg.Web = config.WebConfig{Enabled: true, FetcherURL: ff.srv.URL, FetcherSecretFile: writeSecret(t, ff.secret), MaxConcurrent: 2, TimeoutS: 5}
	if err := cfg.Check(); err != nil {
		t.Fatal(err)
	}
	n, err := Build(&cfg, logbuf.New(100), slog.New(slog.NewJSONHandler(io.Discard, nil)), true)
	if err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(n.Server.Handler())
	defer srv.Close()
	h := &harness{t: t, node: n, srv: srv}

	if resp, m := h.do("POST", "/v1/web/fetch", webKey, map[string]any{"url": "https://example.com/"}); resp.StatusCode != 200 || m["status"] != 200.0 {
		t.Fatalf("fetch: %d %v", resp.StatusCode, m)
	}
	if resp, m := h.do("GET", "/v1/models", webKey, nil); resp.StatusCode != 200 || len(m["data"].([]any)) != 0 {
		t.Fatalf("models: %d %v", resp.StatusCode, m)
	}
	if resp, m := h.do("POST", "/v1/chat/completions", webKey, chatBody("hi", nil)); resp.StatusCode != 404 || errCode(m) != "no_engine" {
		t.Fatalf("chat: %d %v", resp.StatusCode, m)
	}
	_, info := h.do("GET", "/v1/node/info", webKey, nil)
	if c := info["capabilities"].(map[string]any); c["chat"] != false || c["web_fetch"] != true || info["adapter"] != "none" {
		t.Fatalf("info: %v", info)
	}
	if resp, m := h.do("GET", "/v1/node/stats", webKey, nil); resp.StatusCode != 200 || m["engine"].(map[string]any)["state"] != "none" {
		t.Fatalf("stats: %d %v", resp.StatusCode, m)
	}
	if resp, m := h.do("GET", "/v1/node/load", webKey, nil); resp.StatusCode != 200 || m["accepting"] != false {
		t.Fatalf("load: %d %v", resp.StatusCode, m)
	}
	if resp, m := h.do("POST", "/v1/admin/engine/start", adm, nil); resp.StatusCode != 409 || errCode(m) != "no_engine" {
		t.Fatalf("start: %d %v", resp.StatusCode, m)
	}
	if resp, _ := h.do("GET", "/healthz", "", nil); resp.StatusCode != 200 {
		t.Fatalf("healthz with the fetcher up: %d", resp.StatusCode)
	}
	if _, err := os.Stat(filepath.Join(dir, "settings.json")); err == nil {
		t.Fatal("a proxy-only node wrote engine settings")
	}
	ff.srv.Close()
	if resp, _ := h.do("GET", "/healthz", "", nil); resp.StatusCode != 503 {
		t.Fatalf("healthz with the fetcher down: %d", resp.StatusCode)
	}
	n.Engine.Shutdown(0)
}

func TestWebConfigChecks(t *testing.T) {
	base := func() config.Config {
		c := config.Defaults()
		c.Keys = []config.KeyConfig{{Name: "k", Role: "inference", SHA256: strings.Repeat("a", 64)}}
		c.Engine = config.EngineConfig{Adapter: "none"}
		c.Web = config.WebConfig{Enabled: true, FetcherURL: "http://127.0.0.1:8095", FetcherSecretFile: "/etc/x", MaxConcurrent: 4, TimeoutS: 30}
		return c
	}
	if c := base(); c.Check() != nil {
		t.Fatal(c.Check())
	}
	for name, mod := range map[string]func(*config.Config){
		"fetcher on the tailnet": func(c *config.Config) { c.Web.FetcherURL = "http://100.100.1.2:8095" },
		"fetcher https":          func(c *config.Config) { c.Web.FetcherURL = "https://127.0.0.1:8095" },
		"fetcher with a path":    func(c *config.Config) { c.Web.FetcherURL = "http://127.0.0.1:8095/x" },
		"relative secret":        func(c *config.Config) { c.Web.FetcherSecretFile = "secret" },
		"proxy-only without web": func(c *config.Config) { c.Web.Enabled = false },
		"proxy-only with models": func(c *config.Config) { c.Models = []config.ModelConfig{{ID: "m", Weights: "/m.gguf"}} },
		"unknown permission":     func(c *config.Config) { c.Keys[0].Permissions = []string{"admin"} },
		"too many at once":       func(c *config.Config) { c.Web.MaxConcurrent = 0 },
	} {
		c := base()
		mod(&c)
		if c.Check() == nil {
			t.Errorf("%s: should be refused", name)
		}
	}
}
