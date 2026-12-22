package webfetch

import (
	"encoding/json"
	"fmt"
	"net/url"
	"strings"
	"unicode"
)

// Request is one fetch, as the node API takes it (POST /v1/web/fetch) and as the node passes it to the fetcher.
type Request struct {
	URL string `json:"url"`
	// Method is GET (default) or POST. POST goes only to the fetcher's allowlist of exact URLs, with a JSON body.
	Method string `json:"method,omitempty"`
	// Headers: only accept, accept-language and (POST) content-type. The fetcher sets its own User-Agent.
	Headers map[string]string `json:"headers,omitempty"`
	// Body is the POST body: JSON text.
	Body *string `json:"body,omitempty"`
	// MaxBytes caps the reply body (after decompression); 0 = the default. Longer bodies are cut, truncated=true.
	MaxBytes int64 `json:"max_bytes,omitempty"`
	// TimeoutMs is one deadline for everything (DNS, connect, redirects, body); 0 = the default.
	TimeoutMs int `json:"timeout_ms,omitempty"`
	// MaxRedirects: 0..5, default 5 for GET. POST never follows redirects.
	MaxRedirects *int `json:"max_redirects,omitempty"`
}

// Response is a finished fetch. Any HTTP status from the site counts as finished (the caller decides).
type Response struct {
	Object      string `json:"object"` // "web.fetch"
	Status      int    `json:"status"`
	URL         string `json:"url"` // after redirects
	ContentType string `json:"content_type"`
	BodyBase64  string `json:"body_base64"`
	Bytes       int    `json:"bytes"`
	Truncated   bool   `json:"truncated"`
	Redirects   int    `json:"redirects"`
	Ms          int64  `json:"ms"`
}

// Error is a refusal or a failure, with the HTTP status the node API uses for it.
type Error struct {
	Status  int    `json:"-"`
	Code    string `json:"code"`
	Message string `json:"message"`
}

func (e *Error) Error() string { return e.Message }

// Error codes.
const (
	CodeInvalid     = "invalid_request" // 400: bad shape
	CodeBlocked     = "blocked"         // 403: the URL, an address or the POST target is not allowed
	CodeFetchFailed = "fetch_failed"    // 502: DNS, connect, TLS, too many redirects, …
	CodeTimeout     = "timeout"         // 504
	CodeBusy        = "busy"            // 429
)

func invalid(f string, a ...any) *Error { return &Error{400, CodeInvalid, fmt.Sprintf(f, a...)} }
func blocked(f string, a ...any) *Error { return &Error{403, CodeBlocked, fmt.Sprintf(f, a...)} }

// Limits on request shapes, shared by the node and the fetcher.
const (
	MaxURLLength   = 4096
	MaxPostBytes   = 64 << 10
	MaxHeaderValue = 512
	MaxRedirects   = 5
	// MaxRequestJSON is the most a request body (JSON) may be: a full POST body escaped, plus the rest.
	MaxRequestJSON = 6*MaxPostBytes + 16<<10
)

// DefaultPorts are the ports a URL may use, as on the web server.
var DefaultPorts = map[string]bool{"": true, "80": true, "443": true, "8080": true, "8443": true}

var localSuffixes = []string{
	".localhost", ".local", ".localdomain", ".internal", ".intranet", ".lan", ".home", ".corp", ".private",
	".home.arpa", ".ts.net", ".onion", ".test", ".invalid", ".example", ".arpa",
}

// CheckURL parses and checks a URL without touching the network (as checkUrl on the web server).
func CheckURL(raw string) (*url.URL, *Error) { return checkURL(raw, DefaultPorts) }

func checkURL(raw string, ports map[string]bool) (*url.URL, *Error) {
	u, err := url.Parse(raw)
	if err != nil || u.Opaque != "" {
		return nil, blocked("not a valid URL")
	}
	if err := checkParsed(u, ports); err != nil {
		return nil, err
	}
	return u, nil
}

func checkParsed(u *url.URL, ports map[string]bool) *Error {
	if u.Scheme != "http" && u.Scheme != "https" {
		if u.Scheme == "" {
			return blocked("not a valid URL (only http and https URLs)")
		}
		return blocked("only http and https URLs (got %s)", u.Scheme)
	}
	if u.User != nil {
		return blocked("URLs with a user name or password are not allowed")
	}
	host := strings.TrimSuffix(strings.ToLower(u.Hostname()), ".")
	if host == "" {
		return blocked("the URL has no host")
	}
	if ip, ok := ParseIP(host); ok {
		if why := BlockedReason(ip); why != "" {
			return blocked("address not allowed (%s)", why)
		}
	} else {
		for _, c := range host {
			if !(c == '.' || c == '-' || c == '_' || unicode.IsLetter(c) || unicode.IsDigit(c)) {
				return blocked("not a valid host name")
			}
		}
		if host == "localhost" || hasLocalSuffix(host) {
			return blocked("local and internal host names are not allowed")
		}
		if !strings.Contains(host, ".") {
			return blocked("single-label host names are not allowed")
		}
		// "127.1", "0x7f.0.0.1": browsers and the web server's URL parser read these as IPv4 addresses.
		labels := strings.Split(host, ".")
		last := labels[len(labels)-1]
		if allDigits(last) || strings.HasPrefix(last, "0x") {
			return blocked("unusual IP address forms are not allowed")
		}
	}
	if !ports[u.Port()] {
		return blocked("port %s is not allowed (only 80, 443, 8080, 8443)", u.Port())
	}
	return nil
}

func hasLocalSuffix(host string) bool {
	for _, s := range localSuffixes {
		if strings.HasSuffix(host, s) {
			return true
		}
	}
	return false
}

func allDigits(s string) bool {
	if s == "" {
		return false
	}
	for _, c := range s {
		if c < '0' || c > '9' {
			return false
		}
	}
	return true
}

func cleanHeaderValue(v string) bool {
	if len(v) > MaxHeaderValue {
		return false
	}
	for i := 0; i < len(v); i++ {
		if v[i] < 0x20 || v[i] > 0x7e {
			return false
		}
	}
	return true
}

// Check validates a request without the network (shape and URL) and fills Method. It does not know the POST
// allowlist or the fetcher's caps; the fetcher checks those.
func (r *Request) Check() *Error {
	if e := r.checkShape(); e != nil {
		return e
	}
	_, e := CheckURL(r.URL)
	return e
}

func (r *Request) checkShape() *Error {
	if r.URL == "" {
		return invalid("url is required")
	}
	if len(r.URL) > MaxURLLength {
		return invalid("url is longer than %d characters", MaxURLLength)
	}
	switch strings.ToUpper(r.Method) {
	case "", "GET":
		r.Method = "GET"
		if r.Body != nil {
			return invalid("body is only for POST")
		}
	case "POST":
		r.Method = "POST"
		if r.Body == nil {
			return invalid("POST needs a body (JSON text)")
		}
		if len(*r.Body) > MaxPostBytes {
			return invalid("body is larger than %d KiB", MaxPostBytes>>10)
		}
		if !json.Valid([]byte(*r.Body)) {
			return invalid("body must be JSON text")
		}
	default:
		return invalid("method must be GET or POST")
	}
	for k, v := range r.Headers {
		switch strings.ToLower(k) {
		case "accept", "accept-language":
		case "content-type":
			if r.Method != "POST" || !strings.HasPrefix(strings.ToLower(v), "application/json") {
				return invalid("content-type is only for POST, and must be application/json")
			}
		default:
			return invalid("header %q is not allowed (only accept, accept-language and content-type)", k)
		}
		if !cleanHeaderValue(v) {
			return invalid("header %q has a bad value", k)
		}
	}
	if r.MaxBytes < 0 {
		return invalid("max_bytes must not be negative")
	}
	if r.TimeoutMs < 0 {
		return invalid("timeout_ms must not be negative")
	}
	if r.MaxRedirects != nil && (*r.MaxRedirects < 0 || *r.MaxRedirects > MaxRedirects) {
		return invalid("max_redirects must be 0..%d", MaxRedirects)
	}
	return nil
}

// Host returns the URL's host (with a non-default port) for logs: never the path or query, which can hold
// search terms or keys.
func Host(raw string) string {
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" {
		return "?"
	}
	return u.Host
}

// AllowedPost is one entry of the POST allowlist: scheme, host, port and path must match exactly; any query.
type AllowedPost struct {
	Scheme, Host, Port, Path string
}

// ParseAllowedPost reads an allowlist entry such as "https://mcp.exa.ai/mcp".
func ParseAllowedPost(s string) (AllowedPost, error) {
	u, err := url.Parse(s)
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return AllowedPost{}, fmt.Errorf("%q: must be an http(s) URL without user, query or fragment", s)
	}
	return AllowedPost{u.Scheme, strings.TrimSuffix(strings.ToLower(u.Hostname()), "."), portOf(u), pathOf(u)}, nil
}

func portOf(u *url.URL) string {
	if p := u.Port(); p != "" {
		return p
	}
	if u.Scheme == "https" {
		return "443"
	}
	return "80"
}

func pathOf(u *url.URL) string {
	if u.EscapedPath() == "" {
		return "/"
	}
	return u.EscapedPath()
}

// Matches reports whether u is this allowlist entry (any query).
func (a AllowedPost) Matches(u *url.URL) bool {
	return u.Scheme == a.Scheme && strings.TrimSuffix(strings.ToLower(u.Hostname()), ".") == a.Host && portOf(u) == a.Port && pathOf(u) == a.Path
}

func (a AllowedPost) String() string {
	p := ""
	if (a.Scheme == "https" && a.Port != "443") || (a.Scheme == "http" && a.Port != "80") {
		p = ":" + a.Port
	}
	return a.Scheme + "://" + a.Host + p + a.Path
}
