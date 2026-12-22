package webfetch

import (
	"bytes"
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// Config is the fetcher's own file (not the node's): it holds no keys, only the secret file's path.
type Config struct {
	// Listen is a loopback address and port (default 127.0.0.2:8095, not .1: see NewClient). Nothing else is accepted.
	Listen string `json:"listen"`
	// SecretFile holds the shared secret the node sends; relative paths are relative to this config file (so
	// both can come from systemd's credentials folder).
	SecretFile string `json:"secret_file"`
	// PostAllow lists the exact URLs (scheme, host, port, path; any query) that may receive a POST.
	PostAllow     []string `json:"post_allow"`
	MaxBodyMiB    int      `json:"max_body_mib"`
	TimeoutS      int      `json:"timeout_s"`
	MaxConcurrent int      `json:"max_concurrent"`
	Log           struct {
		Level string `json:"level"`
	} `json:"log"`

	allowed []AllowedPost
	secret  string
}

// DefaultPostAllow lists the search endpoints the web server uses (web/server/src/web/search.ts).
var DefaultPostAllow = []string{"https://mcp.parallel.ai/mcp", "https://api.keenable.ai/mcp", "https://mcp.exa.ai/mcp"}

// LoadConfig reads and checks the fetcher's config and its secret.
func LoadConfig(path string) (*Config, error) {
	data, err := readPrivate(path, false)
	if err != nil {
		return nil, err
	}
	c := Config{Listen: "127.0.0.2:8095", MaxBodyMiB: 4, TimeoutS: 30, MaxConcurrent: 8}
	c.Log.Level = "info"
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&c); err != nil {
		return nil, fmt.Errorf("%s: %w", path, err)
	}
	if c.PostAllow == nil {
		c.PostAllow = DefaultPostAllow
	}
	if err := c.check(filepath.Dir(path)); err != nil {
		return nil, fmt.Errorf("%s: %w", path, err)
	}
	return &c, nil
}

func (c *Config) check(dir string) error {
	var errs []error
	bad := func(f string, a ...any) { errs = append(errs, fmt.Errorf(f, a...)) }
	ap, err := netip.ParseAddrPort(c.Listen)
	if err != nil || !ap.Addr().IsLoopback() || ap.Port() == 0 {
		bad("listen: %q must be a loopback address and port, such as 127.0.0.2:8095", c.Listen)
	}
	if c.MaxBodyMiB < 1 || c.MaxBodyMiB > 32 {
		bad("max_body_mib: %d not in 1..32", c.MaxBodyMiB)
	}
	if c.TimeoutS < 1 || c.TimeoutS > 120 {
		bad("timeout_s: %d not in 1..120", c.TimeoutS)
	}
	if c.MaxConcurrent < 1 || c.MaxConcurrent > 64 {
		bad("max_concurrent: %d not in 1..64", c.MaxConcurrent)
	}
	switch c.Log.Level {
	case "debug", "info", "warn", "error":
	default:
		bad("log.level: debug, info, warn or error")
	}
	c.allowed = nil
	for _, s := range c.PostAllow {
		a, err := ParseAllowedPost(s)
		if err != nil {
			bad("post_allow: %v", err)
			continue
		}
		u, _ := CheckURL(a.String())
		if u == nil {
			bad("post_allow: %q is not a public URL", s)
			continue
		}
		c.allowed = append(c.allowed, a)
	}
	if c.SecretFile == "" {
		bad("secret_file is required")
	} else {
		p := c.SecretFile
		if !filepath.IsAbs(p) {
			p = filepath.Join(dir, p)
		}
		s, err := ReadSecret(p)
		if err != nil {
			bad("secret_file: %v", err)
		}
		c.secret = s
	}
	return errors.Join(errs...)
}

// readPrivate reads a file that must not be writable by group or others; with secret, not readable by others
// either (group read is allowed: systemd's credential files are 0440).
func readPrivate(path string, secret bool) ([]byte, error) {
	st, err := os.Stat(path)
	if err != nil {
		return nil, err
	}
	mask := os.FileMode(0o022)
	if secret {
		mask = 0o027
	}
	if st.Mode().Perm()&mask != 0 {
		return nil, fmt.Errorf("%s has mode %o; chmod 600 it", path, st.Mode().Perm())
	}
	return os.ReadFile(path)
}

// MinSecretLength is the shortest shared secret accepted.
const MinSecretLength = 32

// ReadSecret reads the node↔fetcher shared secret (mode 600 or 640 at most, at least 32 printable characters).
func ReadSecret(path string) (string, error) {
	data, err := readPrivate(path, true)
	if err != nil {
		return "", err
	}
	s := strings.TrimSpace(string(data))
	if len(s) < MinSecretLength {
		return "", fmt.Errorf("%s: the secret must be at least %d characters", path, MinSecretLength)
	}
	for _, c := range s {
		if c <= ' ' || c > '~' {
			return "", fmt.Errorf("%s: the secret must be printable ASCII without spaces", path)
		}
	}
	return s, nil
}

// Service is the fetcher's HTTP server: POST /fetch (with the shared secret) and GET /healthz.
type Service struct {
	F      *Fetcher
	Log    *slog.Logger
	secret [32]byte
	sem    chan struct{}
}

// NewService builds the service from a loaded config.
func NewService(c *Config, log *slog.Logger) *Service {
	return &Service{
		F:      New(int64(c.MaxBodyMiB)<<20, time.Duration(c.TimeoutS)*time.Second, c.allowed),
		Log:    log,
		secret: sha256.Sum256([]byte(c.secret)),
		sem:    make(chan struct{}, c.MaxConcurrent),
	}
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	enc := json.NewEncoder(w)
	enc.SetEscapeHTML(false)
	_ = enc.Encode(v)
}

func writeErr(w http.ResponseWriter, e *Error) {
	writeJSON(w, e.Status, map[string]any{"error": e})
}

// Handler routes the service.
func (s *Service) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, 200, map[string]string{"status": "up"})
	})
	mux.HandleFunc("POST /fetch", s.fetch)
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		writeErr(w, &Error{404, "not_found", "no such endpoint"})
	})
	return mux
}

func (s *Service) authorized(r *http.Request) bool {
	h := r.Header.Get("Authorization")
	const p = "Bearer "
	if !strings.HasPrefix(h, p) {
		return false
	}
	sum := sha256.Sum256([]byte(strings.TrimSpace(h[len(p):])))
	return subtle.ConstantTimeCompare(sum[:], s.secret[:]) == 1
}

func (s *Service) fetch(w http.ResponseWriter, r *http.Request) {
	t0 := time.Now()
	rid := r.Header.Get("X-Request-Id")
	if len(rid) > 64 {
		rid = rid[:64]
	}
	if !s.authorized(r) {
		s.Log.Warn("refused: bad or missing secret", "source", r.RemoteAddr)
		writeErr(w, &Error{401, "unauthorized", "missing or wrong secret"})
		return
	}
	var req Request
	dec := json.NewDecoder(io.LimitReader(r.Body, MaxRequestJSON))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&req); err != nil {
		writeErr(w, invalid("body is not a valid fetch request: %v", err))
		return
	}
	if req.Method = strings.ToUpper(req.Method); req.Method == "" {
		req.Method = "GET"
	}
	select {
	case s.sem <- struct{}{}:
		defer func() { <-s.sem }()
	default:
		writeErr(w, &Error{429, CodeBusy, "the web fetcher is busy; try again shortly"})
		return
	}
	res, e := s.F.Do(r.Context(), req)
	attrs := []any{"request_id", rid, "method", req.Method, "host", Host(req.URL), "ms", time.Since(t0).Milliseconds()}
	if e != nil {
		s.Log.Info("fetch refused or failed", append(attrs, "code", e.Code, "reason", e.Message)...)
		writeErr(w, e)
		return
	}
	s.Log.Info("fetch", append(attrs, "status", res.Status, "final_host", Host(res.URL), "bytes", res.Bytes,
		"truncated", res.Truncated, "redirects", res.Redirects)...)
	writeJSON(w, 200, res)
}

// Serve runs the service until ctx ends.
func (s *Service) Serve(ctx context.Context, listen string, timeout time.Duration) error {
	ln, err := net.Listen("tcp", listen)
	if err != nil {
		return err
	}
	srv := &http.Server{
		Handler:           s.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       30 * time.Second,
		WriteTimeout:      timeout + 30*time.Second,
		IdleTimeout:       60 * time.Second,
		MaxHeaderBytes:    16 << 10,
		ErrorLog:          slog.NewLogLogger(s.Log.Handler(), slog.LevelWarn),
	}
	s.Log.Info("web fetcher listening", "address", listen)
	errc := make(chan error, 1)
	go func() { errc <- srv.Serve(ln) }()
	select {
	case <-ctx.Done():
		sctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		return srv.Shutdown(sctx)
	case err := <-errc:
		return err
	}
}

func b64(b []byte) string { return base64.StdEncoding.EncodeToString(b) }

// Client is the node's side: it forwards checked requests to the fetcher over localhost.
type Client struct {
	URL    string // http://127.0.0.2:8095
	Secret string
	HTTP   *http.Client
}

// NewClient makes the node's client. It connects from the fetcher's own loopback address (127.0.0.2 by default):
// the fetcher's firewall then only needs to let that one address in, and can keep 127.0.0.1, where the engine and
// other local services listen, closed.
func NewClient(fetcherURL, secret string) *Client {
	d := &net.Dialer{Timeout: 5 * time.Second}
	if u, err := url.Parse(fetcherURL); err == nil {
		if a, err := netip.ParseAddr(u.Hostname()); err == nil && a.IsLoopback() {
			d.LocalAddr = &net.TCPAddr{IP: a.AsSlice()}
		}
	}
	tr := &http.Transport{Proxy: nil, DialContext: d.DialContext, MaxIdleConns: 8, IdleConnTimeout: 60 * time.Second}
	return &Client{URL: strings.TrimSuffix(fetcherURL, "/"), Secret: secret, HTTP: &http.Client{Transport: tr}}
}

// ErrUnavailable means the fetcher could not be reached or gave an unreadable answer.
var ErrUnavailable = errors.New("the web fetcher is not reachable")

// Fetch sends one request. It returns the fetcher's status and raw JSON reply (a Response on 200, else an error
// object), or ErrUnavailable.
func (c *Client) Fetch(ctx context.Context, req Request, requestID string) (int, []byte, error) {
	body, _ := json.Marshal(req)
	hr, err := http.NewRequestWithContext(ctx, "POST", c.URL+"/fetch", bytes.NewReader(body))
	if err != nil {
		return 0, nil, err
	}
	hr.Header.Set("Content-Type", "application/json")
	hr.Header.Set("Authorization", "Bearer "+c.Secret)
	hr.Header.Set("X-Request-Id", requestID)
	resp, err := c.HTTP.Do(hr)
	if err != nil {
		if ctx.Err() != nil {
			return 0, nil, ctx.Err()
		}
		return 0, nil, ErrUnavailable
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(io.LimitReader(resp.Body, 64<<20))
	if err != nil {
		if ctx.Err() != nil {
			return 0, nil, ctx.Err()
		}
		return 0, nil, ErrUnavailable
	}
	return resp.StatusCode, data, nil
}

// Healthy asks the fetcher's /healthz.
func (c *Client) Healthy(ctx context.Context) bool {
	hr, err := http.NewRequestWithContext(ctx, "GET", c.URL+"/healthz", nil)
	if err != nil {
		return false
	}
	resp, err := c.HTTP.Do(hr)
	if err != nil {
		return false
	}
	resp.Body.Close()
	return resp.StatusCode == 200
}
