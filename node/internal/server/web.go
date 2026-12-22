package server

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"sync/atomic"
	"time"

	"github.com/AlexZihaoXu/inference-v1/node/internal/auth"
	"github.com/AlexZihaoXu/inference-v1/node/internal/webfetch"
)

// WebProxy is the node's side of the optional web proxy: it checks the caller and the request shape, limits how
// many run at once, logs, and forwards to the fetcher service on localhost (which does the fetching and enforces
// the address rules itself).
type WebProxy struct {
	Client *webfetch.Client
	sem    chan struct{}

	active, total, failed, refused atomic.Int64
}

// NewWebProxy builds the proxy side; maxConcurrent fetches run at once.
func NewWebProxy(c *webfetch.Client, maxConcurrent int) *WebProxy {
	return &WebProxy{Client: c, sem: make(chan struct{}, maxConcurrent)}
}

// webEnabled: the node offers the web proxy.
func (s *Server) webEnabled() bool { return s.Web != nil && s.Cfg.Web.Enabled }

// webJSON is the proxy's part of info and stats.
func (s *Server) webJSON(withCounts bool) map[string]any {
	if !s.webEnabled() {
		return map[string]any{"enabled": false}
	}
	out := map[string]any{"enabled": true, "methods": []string{"GET", "POST"}}
	if withCounts {
		ctx, cancel := context.WithTimeout(context.Background(), time.Second)
		defer cancel()
		state := "down"
		if s.Web.Client.Healthy(ctx) {
			state = "up"
		}
		out["fetcher"] = state
		out["active"] = s.Web.active.Load()
		out["requests_total"] = s.Web.total.Load()
		out["failed_total"] = s.Web.failed.Load()
		out["refused_total"] = s.Web.refused.Load()
	}
	return out
}

// requireWeb: a valid key with the web permission (any role).
func (s *Server) requireWeb(h http.HandlerFunc) http.Handler {
	return s.require(auth.RoleInference, func(w http.ResponseWriter, r *http.Request) {
		if !actorOf(r).key.Web {
			writeError(w, r, apiErr(403, "forbidden", "this key does not have the web permission"))
			return
		}
		h(w, r)
	})
}

// webFetch is POST /v1/web/fetch.
func (s *Server) webFetch(w http.ResponseWriter, r *http.Request) {
	if !s.webEnabled() {
		writeError(w, r, apiErr(404, "web_disabled", "the web proxy is off on this node"))
		return
	}
	t0 := time.Now()
	var req webfetch.Request
	rc := http.NewResponseController(w)
	_ = rc.SetReadDeadline(time.Now().Add(30 * time.Second))
	if ct := r.Header.Get("Content-Type"); ct != "" && !jsonType(ct) {
		writeError(w, r, apiErr(415, "unsupported_media_type", "send application/json"))
		return
	}
	data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, webfetch.MaxRequestJSON))
	_ = rc.SetReadDeadline(time.Time{})
	if err != nil {
		var mbe *http.MaxBytesError
		if errors.As(err, &mbe) {
			writeError(w, r, apiErr(413, "payload_too_large", "the fetch request is too large"))
			return
		}
		writeError(w, r, apiErr(400, "invalid_json", "could not read the body"))
		return
	}
	if err := strictJSON(data, &req); err != nil {
		writeError(w, r, apiErr(400, "invalid_json", "body is not a valid fetch request: "+err.Error()))
		return
	}
	a := actorOf(r)
	logDone := func(status int, code string, extra ...any) {
		attrs := []any{"request_id", requestID(r), "key", a.key.Name, "method", req.Method, "host", webfetch.Host(req.URL),
			"ms", time.Since(t0).Milliseconds()}
		if code != "" {
			attrs = append(attrs, "code", code)
		} else {
			attrs = append(attrs, "status", status)
		}
		s.Log.Info("web fetch", append(attrs, extra...)...)
	}
	// The same checks as the fetcher's, without the network: refuse early, and keep refusing if the fetcher is
	// ever misconfigured.
	if e := req.Check(); e != nil {
		s.Web.refused.Add(1)
		ae := apiErr(e.Status, e.Code, e.Message)
		if e.Code == webfetch.CodeInvalid {
			ae.Code = "invalid_request"
		}
		logDone(0, e.Code)
		writeError(w, r, ae)
		return
	}
	select {
	case s.Web.sem <- struct{}{}:
		defer func() { <-s.Web.sem }()
	default:
		logDone(0, "web_busy")
		e := apiErr(429, "web_busy", "too many web fetches at once; try again shortly")
		e.Headers = map[string]string{"Retry-After": "1"}
		writeError(w, r, e)
		return
	}
	s.Web.active.Add(1)
	defer s.Web.active.Add(-1)
	s.Web.total.Add(1)

	limit := time.Duration(s.Cfg.Web.TimeoutS) * time.Second
	if req.TimeoutMs <= 0 {
		req.TimeoutMs = webfetch.DefaultTimeoutMs
	}
	if time.Duration(req.TimeoutMs)*time.Millisecond > limit {
		req.TimeoutMs = int(limit.Milliseconds())
	}
	ctx, cancel := context.WithTimeout(r.Context(), time.Duration(req.TimeoutMs)*time.Millisecond+5*time.Second)
	defer cancel()
	status, body, err := s.Web.Client.Fetch(ctx, req, requestID(r))
	if err != nil {
		s.Web.failed.Add(1)
		if errors.Is(err, context.DeadlineExceeded) {
			logDone(0, "timeout")
			writeError(w, r, apiErr(504, "timeout", "the web fetcher did not answer in time"))
			return
		}
		logDone(0, "web_unavailable")
		e := apiErr(503, "web_unavailable", "the web fetcher is not running on this node")
		e.Headers = map[string]string{"Retry-After": "10"}
		writeError(w, r, e)
		return
	}
	if status == 200 {
		var res webfetch.Response
		if json.Unmarshal(body, &res) != nil || res.Object != "web.fetch" {
			s.Web.failed.Add(1)
			logDone(0, "web_unavailable")
			writeError(w, r, apiErr(502, "web_unavailable", "the web fetcher sent an unreadable reply"))
			return
		}
		logDone(res.Status, "", "bytes", res.Bytes, "redirects", res.Redirects)
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		w.WriteHeader(200)
		_, _ = w.Write(body)
		return
	}
	var fe struct {
		Error webfetch.Error `json:"error"`
	}
	if json.Unmarshal(body, &fe) != nil || fe.Error.Code == "" {
		s.Web.failed.Add(1)
		logDone(0, "web_unavailable")
		writeError(w, r, apiErr(502, "web_unavailable", "the web fetcher sent an unreadable error"))
		return
	}
	code, st := fe.Error.Code, status
	switch code {
	case webfetch.CodeBlocked:
		s.Web.refused.Add(1)
	case webfetch.CodeBusy:
		code = "web_busy"
	case "unauthorized":
		// Our own secret was refused: a setup problem on this node, not the caller's.
		code, st = "web_unavailable", 503
		fe.Error.Message = "the web fetcher refused this node's secret (check web.fetcher_secret_file)"
		s.Web.failed.Add(1)
	default:
		s.Web.failed.Add(1)
	}
	logDone(0, code)
	writeError(w, r, apiErr(st, code, fe.Error.Message))
}

func jsonType(ct string) bool { return strings.HasPrefix(strings.ToLower(ct), "application/json") }

func strictJSON(data []byte, v any) error {
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.DisallowUnknownFields()
	if err := dec.Decode(v); err != nil {
		return err
	}
	if dec.More() {
		return errors.New("extra data after the JSON object")
	}
	return nil
}
