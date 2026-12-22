package webfetch

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

// The cases the web server's tests use too, so both sides block the same addresses and URLs.
type sharedCases struct {
	BlockedIPs  []string `json:"blocked_ips"`
	PublicIPs   []string `json:"public_ips"`
	NotIPs      []string `json:"not_ips"`
	BlockedURLs []string `json:"blocked_urls"`
	AllowedURLs []string `json:"allowed_urls"`
}

func loadCases(t *testing.T) sharedCases {
	data, err := os.ReadFile(filepath.Join("..", "..", "..", "web", "server", "test", "address-cases.json"))
	if err != nil {
		t.Fatal(err)
	}
	var c sharedCases
	if err := json.Unmarshal(data, &c); err != nil {
		t.Fatal(err)
	}
	if len(c.BlockedIPs) < 40 || len(c.BlockedURLs) < 20 {
		t.Fatal("too few shared cases")
	}
	return c
}

func TestSharedAddressCases(t *testing.T) {
	c := loadCases(t)
	for _, a := range c.BlockedIPs {
		if BlockedReasonText(a) == "" {
			t.Errorf("%s should be blocked", a)
		}
	}
	for _, a := range c.PublicIPs {
		if why := BlockedReasonText(a); why != "" {
			t.Errorf("%s should be public, got %q", a, why)
		}
	}
	for _, a := range c.NotIPs {
		if why := BlockedReasonText(a); why != "not an IP address" {
			t.Errorf("%q should not parse as an IP, got %q", a, why)
		}
	}
	for _, u := range c.BlockedURLs {
		if _, e := CheckURL(u); e == nil || e.Code != CodeBlocked {
			t.Errorf("%s should be blocked", u)
		}
	}
	for _, u := range c.AllowedURLs {
		if _, e := CheckURL(u); e != nil {
			t.Errorf("%s should be allowed: %s", u, e.Message)
		}
	}
}

func TestControlChecksTheActualAddress(t *testing.T) {
	f := New(1<<20, 5*time.Second, nil)
	for _, c := range []struct {
		network, addr string
		ok            bool
	}{
		{"tcp4", "93.184.215.14:443", true},
		{"tcp6", "[2606:4700:4700::1111]:80", true},
		{"tcp4", "10.0.0.1:80", false},
		{"tcp4", "100.100.1.2:8080", false},
		{"tcp4", "127.0.0.1:443", false},
		{"tcp6", "[::1]:443", false},
		{"tcp6", "[::ffff:127.0.0.1]:80", false},
		{"tcp6", "[fd00::1]:443", false},
		{"tcp4", "93.184.215.14:22", false},
		{"tcp4", "93.184.215.14:8090", false},
		{"udp4", "93.184.215.14:443", false},
	} {
		err := f.control(c.network, c.addr, nil)
		if (err == nil) != c.ok {
			t.Errorf("%s %s: err=%v, want ok=%v", c.network, c.addr, err, c.ok)
		}
	}
}

func TestPostAllowlist(t *testing.T) {
	a, err := ParseAllowedPost("https://mcp.exa.ai/mcp")
	if err != nil {
		t.Fatal(err)
	}
	for u, want := range map[string]bool{
		"https://mcp.exa.ai/mcp":                          true,
		"https://mcp.exa.ai/mcp?tools=web_search_exa&x=1": true,
		"https://MCP.exa.ai:443/mcp":                      true,
		"https://mcp.exa.ai./mcp":                         true,
		"https://mcp.exa.ai/mcp/":                         false,
		"https://mcp.exa.ai/other":                        false,
		"http://mcp.exa.ai/mcp":                           false,
		"https://mcp.exa.ai:8443/mcp":                     false,
		"https://evil.exa.ai/mcp":                         false,
	} {
		pu, _ := url.Parse(u)
		if a.Matches(pu) != want {
			t.Errorf("%s: want %v", u, want)
		}
	}
	for _, bad := range []string{"https://mcp.exa.ai/mcp?x=1", "ftp://x.org/", "https://u:p@x.org/", "mcp.exa.ai/mcp"} {
		if _, err := ParseAllowedPost(bad); err == nil {
			t.Errorf("%s should be refused as an allowlist entry", bad)
		}
	}
}

func TestRequestCheck(t *testing.T) {
	s := func(v string) *string { return &v }
	n := func(v int) *int { return &v }
	bad := []Request{
		{},
		{URL: "https://example.com/" + strings.Repeat("a", MaxURLLength)},
		{URL: "https://example.com/", Method: "PUT"},
		{URL: "https://example.com/", Body: s("{}")},
		{URL: "https://example.com/", Method: "POST"},
		{URL: "https://example.com/", Method: "POST", Body: s("not json")},
		{URL: "https://example.com/", Method: "POST", Body: s(`"` + strings.Repeat("a", MaxPostBytes) + `"`)},
		{URL: "https://example.com/", Headers: map[string]string{"Cookie": "a=b"}},
		{URL: "https://example.com/", Headers: map[string]string{"Authorization": "Bearer x"}},
		{URL: "https://example.com/", Headers: map[string]string{"User-Agent": "Mozilla/5.0"}},
		{URL: "https://example.com/", Headers: map[string]string{"Accept": "a\r\nX-Evil: 1"}},
		{URL: "https://example.com/", Headers: map[string]string{"Content-Type": "application/json"}},
		{URL: "https://example.com/", Method: "POST", Body: s("{}"), Headers: map[string]string{"Content-Type": "text/plain"}},
		{URL: "https://example.com/", MaxRedirects: n(6)},
		{URL: "https://example.com/", MaxBytes: -1},
		{URL: "http://10.0.0.1/"},
	}
	for i, r := range bad {
		if r.Check() == nil {
			t.Errorf("case %d should be refused: %+v", i, r)
		}
	}
	ok := Request{URL: "https://mcp.exa.ai/mcp?tools=web_search_exa", Method: "post", Body: s(`{"a":1}`),
		Headers: map[string]string{"content-type": "application/json", "Accept": "application/json, text/event-stream"}}
	if e := ok.Check(); e != nil || ok.Method != "POST" {
		t.Fatalf("valid POST refused: %v", e)
	}
	get := Request{URL: "https://example.com/"}
	if e := get.Check(); e != nil || get.Method != "GET" {
		t.Fatalf("valid GET refused: %v", e)
	}
}

// testFetcher talks to a local test server as if it were public: names map to 127.0.0.1 through a fake DNS, and
// only 127.0.0.1 and the server's port are let through (everything else keeps the real rules).
type testEnv struct {
	f    *Fetcher
	srv  *httptest.Server
	port string
	base string // http://public.example.com:PORT
}

func newEnv(t *testing.T, h http.Handler) *testEnv {
	t.Helper()
	srv := httptest.NewServer(h)
	t.Cleanup(srv.Close)
	_, port, _ := net.SplitHostPort(srv.Listener.Addr().String())
	e := &testEnv{srv: srv, port: port, base: "http://public.example.com:" + port}
	allowed, _ := ParseAllowedPost(e.base + "/mcp")
	f := New(1<<20, 5*time.Second, []AllowedPost{allowed})
	f.ports = map[string]bool{"": true, "80": true, "443": true, "8080": true, "8443": true, port: true}
	f.allow = func(a netip.Addr) bool { return a == netip.MustParseAddr("127.0.0.1") }
	f.lookup = func(_ context.Context, host string) ([]netip.Addr, error) {
		m := map[string][]string{
			"public.example.com":  {"127.0.0.1"},
			"other.example.com":   {"127.0.0.1"},
			"private.example.com": {"10.0.0.5"},
			"mixed.example.com":   {"127.0.0.1", "10.0.0.5"},
			"v6.example.com":      {"::1"},
			"tailnet.example.com": {"100.100.1.2"},
		}
		var out []netip.Addr
		for _, s := range m[host] {
			out = append(out, netip.MustParseAddr(s))
		}
		if out == nil {
			return nil, &net.DNSError{Err: "no such host", Name: host, IsNotFound: true}
		}
		return out, nil
	}
	e.f = f
	return e
}

func (e *testEnv) get(t *testing.T, u string, mod ...func(*Request)) (*Response, *Error) {
	t.Helper()
	r := Request{URL: u}
	for _, m := range mod {
		m(&r)
	}
	return e.f.Do(context.Background(), r)
}

func body(t *testing.T, r *Response) string {
	b, err := base64.StdEncoding.DecodeString(r.BodyBase64)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func TestFetchGetRedirectsAndHeaders(t *testing.T) {
	var mu sync.Mutex
	var seen []http.Header
	mux := http.NewServeMux()
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		seen = append(seen, r.Header.Clone())
		mu.Unlock()
		switch r.URL.Path {
		case "/start":
			http.SetCookie(w, &http.Cookie{Name: "track", Value: "1"})
			http.Redirect(w, r, "http://other.example.com:"+r.Host[strings.LastIndex(r.Host, ":")+1:]+"/final?q=1", 302)
		case "/final":
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			io.WriteString(w, "<p>hello</p>")
		default:
			http.NotFound(w, r)
		}
	})
	e := newEnv(t, mux)
	res, fe := e.get(t, e.base+"/start")
	if fe != nil {
		t.Fatal(fe.Message)
	}
	if res.Status != 200 || res.URL != "http://other.example.com:"+e.port+"/final?q=1" || res.Redirects != 1 ||
		res.ContentType != "text/html; charset=utf-8" || body(t, res) != "<p>hello</p>" || res.Truncated || res.Object != "web.fetch" {
		t.Fatalf("unexpected response %+v", res)
	}
	for _, h := range seen {
		if h.Get("User-Agent") != UserAgent {
			t.Fatalf("user agent %q", h.Get("User-Agent"))
		}
		if h.Get("Cookie") != "" {
			t.Fatal("a cookie was sent")
		}
	}
	// Upstream errors are a finished fetch: the caller sees the status.
	res, fe = e.get(t, e.base+"/missing")
	if fe != nil || res.Status != 404 {
		t.Fatalf("404: %+v %v", res, fe)
	}
}

func TestFetchRefusesPrivateTargets(t *testing.T) {
	var hits sync.Map
	mux := http.NewServeMux()
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		hits.Store(r.URL.Path, true)
		if to := r.URL.Query().Get("to"); to != "" {
			http.Redirect(w, r, to, 302)
			return
		}
		io.WriteString(w, "ok")
	})
	e := newEnv(t, mux)
	for _, u := range []string{
		"http://10.0.0.1/", "http://100.100.1.2:8090/", "http://127.0.0.1:8090/", "http://[::1]/", "http://localhost/",
		"http://private.example.com/", "http://mixed.example.com:" + e.port + "/", "http://v6.example.com/",
		"http://tailnet.example.com/", "ftp://example.com/", "https://user:pw@example.com/", "http://example.com:22/",
	} {
		if _, fe := e.get(t, u); fe == nil || fe.Code != CodeBlocked {
			t.Errorf("%s: want blocked, got %v", u, fe)
		}
	}
	// Redirects to private places are refused, and the private hop is never requested.
	for _, to := range []string{"http://127.0.0.1:8090/v1/models", "http://10.0.0.1/", "http://100.100.1.2:8090/",
		"http://localhost/", "http://private.example.com/", "file:///etc/passwd", "http://[::1]/"} {
		_, fe := e.get(t, e.base+"/r?to="+url.QueryEscape(to))
		if fe == nil || fe.Code != CodeBlocked {
			t.Errorf("redirect to %s: want blocked, got %v", to, fe)
		}
	}
	// Without the test exception, the test server itself (127.0.0.1) is refused at connect time.
	e.f.allow = nil
	e.f.client.Transport.(*http.Transport).CloseIdleConnections() // a pooled connection was checked when it was made
	if _, fe := e.get(t, e.base+"/"); fe == nil || fe.Code != CodeBlocked {
		t.Fatalf("127.0.0.1 through DNS: want blocked, got %v", fe)
	}
	if _, fe := e.get(t, "http://127.0.0.1:"+e.port+"/"); fe == nil || fe.Code != CodeBlocked {
		t.Fatalf("127.0.0.1 literal: want blocked, got %v", fe)
	}
}

func TestFetchLimits(t *testing.T) {
	mux := http.NewServeMux()
	mux.HandleFunc("/big", func(w http.ResponseWriter, r *http.Request) { w.Write(bytes.Repeat([]byte("x"), 300_000)) })
	mux.HandleFunc("/bomb", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Encoding", "gzip")
		gz := gzip.NewWriter(w)
		gz.Write(make([]byte, 20<<20))
		gz.Close()
	})
	mux.HandleFunc("/brotli", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Encoding", "br")
		w.Write([]byte{1, 2, 3})
	})
	mux.HandleFunc("/slow", func(w http.ResponseWriter, r *http.Request) {
		select {
		case <-time.After(3 * time.Second):
		case <-r.Context().Done():
		}
	})
	mux.HandleFunc("/trickle", func(w http.ResponseWriter, r *http.Request) {
		for i := 0; i < 100; i++ {
			w.Write([]byte("x"))
			w.(http.Flusher).Flush()
			select {
			case <-time.After(50 * time.Millisecond):
			case <-r.Context().Done():
				return
			}
		}
	})
	mux.HandleFunc("/loop", func(w http.ResponseWriter, r *http.Request) { http.Redirect(w, r, r.URL.Path+"x", 302) })
	mux.HandleFunc("/loopx", func(w http.ResponseWriter, r *http.Request) { http.Redirect(w, r, "/loop", 302) })
	e := newEnv(t, mux)

	res, fe := e.get(t, e.base+"/big", func(r *Request) { r.MaxBytes = 100_000 })
	if fe != nil || res.Bytes != 100_000 || !res.Truncated {
		t.Fatalf("cap: %+v %v", res, fe)
	}
	res, fe = e.get(t, e.base+"/big")
	if fe != nil || res.Bytes != 300_000 || res.Truncated {
		t.Fatalf("no cap: %+v %v", res, fe)
	}
	// The cap counts decompressed bytes: a small gzip that inflates to 20 MiB stops at the cap.
	res, fe = e.get(t, e.base+"/bomb", func(r *Request) { r.MaxBytes = 50_000 })
	if fe != nil || res.Bytes != 50_000 || !res.Truncated {
		t.Fatalf("bomb: %+v %v", res, fe)
	}
	// A request can't ask for more than the fetcher's own cap (1 MiB here).
	res, fe = e.get(t, e.base+"/bomb", func(r *Request) { r.MaxBytes = 50 << 20 })
	if fe != nil || res.Bytes != 1<<20 {
		t.Fatalf("fetcher cap: %+v %v", res, fe)
	}
	if _, fe = e.get(t, e.base+"/brotli"); fe == nil || fe.Code != CodeFetchFailed {
		t.Fatalf("unknown encoding: %v", fe)
	}
	for _, p := range []string{"/slow", "/trickle"} {
		t0 := time.Now()
		_, fe = e.get(t, e.base+p, func(r *Request) { r.TimeoutMs = 300 })
		if fe == nil || fe.Code != CodeTimeout || time.Since(t0) > 2*time.Second {
			t.Fatalf("%s: want timeout quickly, got %v after %s", p, fe, time.Since(t0))
		}
	}
	if _, fe = e.get(t, e.base+"/loop"); fe == nil || !strings.Contains(fe.Message, "too many redirects") {
		t.Fatalf("loop: %v", fe)
	}
	zero := 0
	if _, fe = e.get(t, e.base+"/loop", func(r *Request) { r.MaxRedirects = &zero }); fe == nil || !strings.Contains(fe.Message, "does not follow") {
		t.Fatalf("no redirects: %v", fe)
	}
	if _, fe = e.get(t, "http://nx.example.com/"); fe == nil || fe.Code != CodeFetchFailed || !strings.Contains(fe.Message, "no such host") {
		t.Fatalf("nx: %v", fe)
	}
}

func TestFetchIgnoresProxyEnvironment(t *testing.T) {
	t.Setenv("HTTP_PROXY", "http://10.255.255.1:3128")
	t.Setenv("HTTPS_PROXY", "http://10.255.255.1:3128")
	t.Setenv("http_proxy", "http://10.255.255.1:3128")
	e := newEnv(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { io.WriteString(w, "direct") }))
	res, fe := e.get(t, e.base+"/")
	if fe != nil || body(t, res) != "direct" {
		t.Fatalf("%+v %v", res, fe)
	}
}

func TestFetchPost(t *testing.T) {
	mux := http.NewServeMux()
	mux.HandleFunc("/mcp", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "POST" || r.Header.Get("Content-Type") != "application/json" {
			http.Error(w, "bad", 400)
			return
		}
		b, _ := io.ReadAll(r.Body)
		w.Header().Set("Content-Type", "application/json")
		w.Write(append([]byte(`{"echo":`), append(b, '}')...))
	})
	mux.HandleFunc("/other", func(w http.ResponseWriter, r *http.Request) { io.WriteString(w, "should not be reached") })
	mux.HandleFunc("/moved", func(w http.ResponseWriter, r *http.Request) { http.Redirect(w, r, "/mcp", 307) })
	e := newEnv(t, mux)
	post := func(u string) func(*Request) {
		return func(r *Request) {
			b := `{"q":"hi"}`
			r.URL, r.Method, r.Body = u, "POST", &b
			r.Headers = map[string]string{"Content-Type": "application/json"}
		}
	}
	res, fe := e.get(t, "", post(e.base+"/mcp?tools=web_search_exa"))
	if fe != nil || body(t, res) != `{"echo":{"q":"hi"}}` {
		t.Fatalf("post: %+v %v", res, fe)
	}
	if _, fe = e.get(t, "", post(e.base+"/other")); fe == nil || fe.Code != CodeBlocked {
		t.Fatalf("post to a URL not on the allowlist: %v", fe)
	}
	e.f.postAllow = append(e.f.postAllow, AllowedPost{"http", "public.example.com", e.port, "/moved"})
	if _, fe = e.get(t, "", post(e.base+"/moved")); fe == nil || fe.Code != CodeFetchFailed {
		t.Fatalf("POST redirects are not followed: %v", fe)
	}
}

func TestService(t *testing.T) {
	dir := t.TempDir()
	secret := strings.Repeat("s", 40)
	os.WriteFile(filepath.Join(dir, "webfetch.secret"), []byte(secret+"\n"), 0o600)
	os.WriteFile(filepath.Join(dir, "webfetch.json"), []byte(`{"listen":"127.0.0.1:18095","secret_file":"webfetch.secret","max_concurrent":1}`), 0o600)
	cfg, err := LoadConfig(filepath.Join(dir, "webfetch.json"))
	if err != nil {
		t.Fatal(err)
	}
	if len(cfg.allowed) != 3 || cfg.allowed[0].String() != "https://mcp.parallel.ai/mcp" || cfg.allowed[2].String() != "https://mcp.exa.ai/mcp" {
		t.Fatalf("default allowlist: %+v", cfg.allowed)
	}
	release := make(chan struct{})
	up := http.NewServeMux()
	up.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) { io.WriteString(w, "page") })
	up.HandleFunc("/hold", func(w http.ResponseWriter, r *http.Request) { <-release })
	env := newEnv(t, up)
	svc := NewService(cfg, slog.New(slog.NewJSONHandler(io.Discard, nil)))
	svc.F = env.f
	ts := httptest.NewServer(svc.Handler())
	defer ts.Close()
	c := &Client{URL: ts.URL, Secret: secret, HTTP: ts.Client()}

	st, data, err := c.Fetch(context.Background(), Request{URL: env.base + "/"}, "req_1")
	var res Response
	if err != nil || st != 200 || json.Unmarshal(data, &res) != nil || body(t, &res) != "page" {
		t.Fatalf("fetch: %d %s %v", st, data, err)
	}
	bad := &Client{URL: ts.URL, Secret: strings.Repeat("x", 40), HTTP: ts.Client()}
	if st, _, _ := bad.Fetch(context.Background(), Request{URL: env.base + "/"}, "req_2"); st != 401 {
		t.Fatalf("wrong secret: %d", st)
	}
	if st, data, _ := c.Fetch(context.Background(), Request{URL: "http://10.0.0.1/"}, "req_3"); st != 403 || !strings.Contains(string(data), `"blocked"`) {
		t.Fatalf("blocked: %d %s", st, data)
	}
	// One at a time here: a second request while one runs is refused.
	done := make(chan struct{})
	go func() {
		c.Fetch(context.Background(), Request{URL: env.base + "/hold"}, "req_4")
		close(done)
	}()
	time.Sleep(200 * time.Millisecond)
	if st, _, _ := c.Fetch(context.Background(), Request{URL: env.base + "/"}, "req_5"); st != 429 {
		t.Fatalf("busy: %d", st)
	}
	close(release)
	<-done
	if !c.Healthy(context.Background()) {
		t.Fatal("healthz")
	}
	down := &Client{URL: "http://127.0.0.1:1", Secret: secret, HTTP: http.DefaultClient}
	if _, _, err := down.Fetch(context.Background(), Request{URL: env.base + "/"}, "req_6"); err != ErrUnavailable {
		t.Fatalf("down: %v", err)
	}
}

func TestConfigChecks(t *testing.T) {
	dir := t.TempDir()
	os.WriteFile(filepath.Join(dir, "s"), []byte(strings.Repeat("s", 40)), 0o600)
	os.WriteFile(filepath.Join(dir, "short"), []byte("abc"), 0o600)
	os.WriteFile(filepath.Join(dir, "open"), []byte(strings.Repeat("s", 40)), 0o644)
	for i, c := range []string{
		`{"listen":"0.0.0.0:8095","secret_file":"s"}`,
		`{"listen":"100.100.1.2:8095","secret_file":"s"}`,
		`{"secret_file":"short"}`,
		`{"secret_file":"open"}`,
		`{}`,
		`{"secret_file":"s","post_allow":["https://127.0.0.1/x"]}`,
		`{"secret_file":"s","max_body_mib":100}`,
		`{"secret_file":"s","unknown":1}`,
	} {
		p := filepath.Join(dir, "c.json")
		os.WriteFile(p, []byte(c), 0o600)
		if _, err := LoadConfig(p); err == nil {
			t.Errorf("case %d should be refused: %s", i, c)
		}
	}
}
