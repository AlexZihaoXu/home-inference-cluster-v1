package webfetch

import (
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"strconv"
	"strings"
	"syscall"
	"time"
)

// UserAgent is sent with every request: honest, no browser disguise, in the form that robots usually have, because some sites
// turn away anything else. The web server's own is the same (web/server/src/web/safe-fetch.ts).
const UserAgent = "Mozilla/5.0 (compatible; HIC-Reader/1.0; self-hosted chat assistant, opens pages for a person)"

// Default request values.
const (
	DefaultMaxBytes  = 2 << 20
	DefaultTimeoutMs = 15_000
)

// Fetcher makes the outgoing requests. Build it with New.
type Fetcher struct {
	maxBytes  int64
	timeout   time.Duration
	postAllow []AllowedPost
	client    *http.Client
	ports     map[string]bool
	dialer    *net.Dialer

	// For tests: lookup replaces DNS; allow lets a blocked address through (the test server on 127.0.0.1).
	lookup func(ctx context.Context, host string) ([]netip.Addr, error)
	allow  func(netip.Addr) bool
}

// New makes a fetcher with these caps (a request may ask for less, never more).
func New(maxBytes int64, timeout time.Duration, postAllow []AllowedPost) *Fetcher {
	f := &Fetcher{maxBytes: maxBytes, timeout: timeout, postAllow: postAllow, ports: DefaultPorts}
	f.lookup = func(ctx context.Context, host string) ([]netip.Addr, error) {
		return net.DefaultResolver.LookupNetIP(ctx, "ip", host)
	}
	f.dialer = &net.Dialer{Timeout: 10 * time.Second, KeepAlive: 30 * time.Second, Control: f.control}
	tr := &http.Transport{
		Proxy:                  nil, // never a proxy from the environment
		DialContext:            f.dial,
		ForceAttemptHTTP2:      true,
		TLSClientConfig:        &tls.Config{MinVersion: tls.VersionTLS12},
		TLSHandshakeTimeout:    10 * time.Second,
		MaxIdleConns:           16,
		MaxIdleConnsPerHost:    2,
		IdleConnTimeout:        30 * time.Second,
		MaxResponseHeaderBytes: 64 << 10,
	}
	f.client = &http.Client{Transport: tr, Jar: nil} // no cookies; redirects are checked per request (Do)
	return f
}

func (f *Fetcher) reason(a netip.Addr) string {
	if f.allow != nil && f.allow(a) {
		return ""
	}
	return BlockedReason(a)
}

// BlockedConnErr is a refusal at connect time.
type blockedConnErr struct{ msg string }

func (e *blockedConnErr) Error() string { return e.msg }

// control runs for every socket just before connect, with the exact address: the last word, whatever DNS said.
func (f *Fetcher) control(network, address string, _ syscall.RawConn) error {
	if network != "tcp4" && network != "tcp6" {
		return &blockedConnErr{"only TCP connections are allowed"}
	}
	ap, err := netip.ParseAddrPort(address)
	if err != nil {
		return &blockedConnErr{"bad address " + address}
	}
	if why := f.reason(ap.Addr()); why != "" {
		return &blockedConnErr{fmt.Sprintf("address not allowed (%s)", why)}
	}
	if !f.ports[strconv.Itoa(int(ap.Port()))] {
		return &blockedConnErr{fmt.Sprintf("port %d is not allowed", ap.Port())}
	}
	return nil
}

// dial resolves the name once, refuses it if any address is not public (a name mixing public and private
// addresses is a trap), and connects to the checked addresses, IPv4 first. control checks each socket again.
func (f *Fetcher) dial(ctx context.Context, network, addr string) (net.Conn, error) {
	host, port, err := net.SplitHostPort(addr)
	if err != nil {
		return nil, err
	}
	if !f.ports[port] {
		return nil, &blockedConnErr{fmt.Sprintf("port %s is not allowed", port)}
	}
	var addrs []netip.Addr
	if ip, ok := ParseIP(host); ok {
		addrs = []netip.Addr{ip}
	} else {
		addrs, err = f.lookup(ctx, host)
		if err != nil {
			var de *net.DNSError
			if errors.As(err, &de) && de.IsNotFound {
				return nil, fmt.Errorf("could not resolve %s: no such host", host)
			}
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}
			return nil, fmt.Errorf("could not resolve %s", host)
		}
		if len(addrs) == 0 {
			return nil, fmt.Errorf("could not resolve %s", host)
		}
	}
	for _, a := range addrs {
		if why := f.reason(a); why != "" {
			if len(addrs) == 1 && host == a.String() {
				return nil, &blockedConnErr{fmt.Sprintf("address not allowed (%s)", why)}
			}
			return nil, &blockedConnErr{fmt.Sprintf("%s resolves to an address that is not allowed (%s)", host, why)}
		}
	}
	var v4, v6 []netip.Addr
	for _, a := range addrs {
		if a.Unmap().Is4() {
			v4 = append(v4, a.Unmap())
		} else {
			v6 = append(v6, a)
		}
	}
	var last error
	for _, a := range append(v4, v6...) {
		c, err := f.dialer.DialContext(ctx, "tcp", net.JoinHostPort(a.String(), port))
		if err == nil {
			return c, nil
		}
		last = err
		var be *blockedConnErr
		if errors.As(err, &be) || ctx.Err() != nil {
			return nil, err
		}
	}
	return nil, last
}

var errTooMany = errors.New("too many redirects")

type redirectBlocked struct{ e *Error }

func (r *redirectBlocked) Error() string { return r.e.Message }

// Do runs one request. The request must have passed Check.
func (f *Fetcher) Do(ctx context.Context, r Request) (*Response, *Error) {
	t0 := time.Now()
	if e := r.checkShape(); e != nil {
		return nil, e
	}
	u, e := checkURL(r.URL, f.ports)
	if e != nil {
		return nil, e
	}
	maxBytes := f.maxBytes
	if r.MaxBytes > 0 && r.MaxBytes < maxBytes {
		maxBytes = r.MaxBytes
	}
	timeout := time.Duration(DefaultTimeoutMs) * time.Millisecond
	if r.TimeoutMs > 0 {
		timeout = time.Duration(r.TimeoutMs) * time.Millisecond
	}
	if timeout > f.timeout {
		timeout = f.timeout
	}
	maxRedirects := MaxRedirects
	if r.MaxRedirects != nil {
		maxRedirects = *r.MaxRedirects
	}
	var body io.Reader
	if r.Method == "POST" {
		maxRedirects = 0
		ok := false
		for _, a := range f.postAllow {
			if a.Matches(u) {
				ok = true
				break
			}
		}
		if !ok {
			return nil, blocked("POST is only allowed to this node's allowlist of search endpoints")
		}
		body = strings.NewReader(*r.Body)
	}

	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, r.Method, u.String(), body)
	if err != nil {
		return nil, invalid("bad request: %v", err)
	}
	req.Header.Set("User-Agent", UserAgent)
	req.Header.Set("Accept", "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.1")
	req.Header.Set("Accept-Language", "en;q=0.9,*;q=0.5")
	for k, v := range r.Headers {
		req.Header.Set(k, v)
	}
	redirects := 0
	client := *f.client
	client.CheckRedirect = func(next *http.Request, via []*http.Request) error {
		if len(via) > maxRedirects {
			return errTooMany
		}
		if e := checkParsed(next.URL, f.ports); e != nil {
			return &redirectBlocked{blocked("redirected to %s://%s, which is not allowed: %s", next.URL.Scheme, next.URL.Host, e.Message)}
		}
		redirects = len(via)
		next.Header.Del("Cookie")
		return nil
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil, f.mapErr(ctx, err, u, maxRedirects, timeout)
	}
	defer resp.Body.Close()
	if enc := strings.ToLower(resp.Header.Get("Content-Encoding")); !resp.Uncompressed && enc != "" && enc != "identity" {
		return nil, &Error{502, CodeFetchFailed, "the site sent an unsupported content encoding (" + enc + ")"}
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, maxBytes+1))
	if err != nil {
		if ctx.Err() == context.DeadlineExceeded {
			return nil, &Error{504, CodeTimeout, fmt.Sprintf("timed out after %s", timeout.Round(time.Millisecond))}
		}
		return nil, &Error{502, CodeFetchFailed, "reading the reply failed: " + short(err)}
	}
	truncated := int64(len(data)) > maxBytes
	if truncated {
		data = data[:maxBytes]
	}
	return &Response{
		Object: "web.fetch", Status: resp.StatusCode, URL: resp.Request.URL.String(),
		ContentType: resp.Header.Get("Content-Type"), BodyBase64: b64(data), Bytes: len(data),
		Truncated: truncated, Redirects: redirects, Ms: time.Since(t0).Milliseconds(),
	}, nil
}

func (f *Fetcher) mapErr(ctx context.Context, err error, u *url.URL, maxRedirects int, timeout time.Duration) *Error {
	var rb *redirectBlocked
	if errors.As(err, &rb) {
		return rb.e
	}
	var bc *blockedConnErr
	if errors.As(err, &bc) {
		return blocked("%s", bc.msg)
	}
	if errors.Is(err, errTooMany) {
		if maxRedirects == 0 {
			return &Error{502, CodeFetchFailed, "the site answered with a redirect, which this request does not follow"}
		}
		return &Error{502, CodeFetchFailed, fmt.Sprintf("too many redirects (more than %d)", maxRedirects)}
	}
	if ctx.Err() == context.DeadlineExceeded {
		return &Error{504, CodeTimeout, fmt.Sprintf("timed out after %s", timeout.Round(time.Millisecond))}
	}
	if ctx.Err() != nil {
		return &Error{502, CodeFetchFailed, "cancelled"}
	}
	return &Error{502, CodeFetchFailed, fmt.Sprintf("could not fetch from %s: %s", u.Host, short(err))}
}

// short is the innermost error text, without Go's "Get \"url\": " prefix (which would repeat the query).
func short(err error) string {
	var ue *url.Error
	if errors.As(err, &ue) {
		err = ue.Err
	}
	s := err.Error()
	if len(s) > 200 {
		s = s[:200]
	}
	return s
}
