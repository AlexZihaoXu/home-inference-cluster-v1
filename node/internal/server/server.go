// Package server is the node's HTTP API. See docs/node-api.md and spec/node.openapi.yaml.
package server

import (
	"context"
	"log/slog"
	"net"
	"net/http"
	"net/netip"
	"runtime"
	"strings"
	"time"

	"github.com/AlexZihaoXu/inference-v1/node/internal/auth"
	"github.com/AlexZihaoXu/inference-v1/node/internal/config"
	"github.com/AlexZihaoXu/inference-v1/node/internal/engine"
	"github.com/AlexZihaoXu/inference-v1/node/internal/logbuf"
	"github.com/AlexZihaoXu/inference-v1/node/internal/models"
	"github.com/AlexZihaoXu/inference-v1/node/internal/stats"
	"github.com/AlexZihaoXu/inference-v1/node/internal/threads"
	"github.com/AlexZihaoXu/inference-v1/node/internal/watchdog"
)

// APIVersion is the contract version in the URL.
const APIVersion = "v1"

// Server holds everything the handlers need.
type Server struct {
	Cfg      *config.Config
	Auth     *auth.Authenticator
	Models   []*models.Model
	WeightFP map[string]string // model id -> weights fingerprint
	Engine   *engine.Manager
	Stats    *stats.Collector
	Live     *stats.Live
	Watchdog *watchdog.Watchdog
	Logs     *logbuf.Buffer
	Audit    *Audit
	Log      *slog.Logger
	Version  string
	Web      *WebProxy // nil when the web proxy is off
	Threads  *threads.Store

	started time.Time
	keeps   keeps
}

type actor struct {
	key    auth.Key
	source string
}

// Handler returns the routed handler with all middleware.
func (s *Server) Handler() http.Handler {
	s.started = time.Now().UTC()
	mux := http.NewServeMux()
	inf, adm := auth.RoleInference, auth.RoleAdmin
	route := func(pattern string, need auth.Role, h http.HandlerFunc) {
		mux.Handle(pattern, s.require(need, h))
	}
	mux.HandleFunc("GET /healthz", s.healthz)
	route("POST /v1/chat/completions", inf, s.chat)
	route("GET /v1/models", inf, s.listModels)
	route("GET /v1/models/{id}", inf, s.getModel)
	route("DELETE /v1/chat/completions/{resume_id}", inf, s.release)
	route("DELETE /v1/conversations/{id}", inf, s.forget)
	route("GET /v1/node/info", inf, s.info)
	route("GET /v1/node/load", inf, s.load)
	route("GET /v1/node/stats", inf, s.stats)
	route("GET /v1/node/stats/stream", inf, s.statsStream)
	route("GET /v1/node/live", inf, s.live)
	route("GET /v1/admin/engine", adm, s.engineStatus)
	route("POST /v1/admin/engine/{action}", adm, s.engineAction)
	route("GET /v1/admin/settings", adm, s.getSettings)
	route("PUT /v1/admin/settings", adm, s.putSettings)
	route("GET /v1/admin/logs", adm, s.logs)
	route("GET /v1/admin/audit", adm, s.audit)
	mux.Handle("POST /v1/web/fetch", s.requireWeb(s.webFetch))
	// Same paths with any other method: JSON 405 instead of the default text.
	for _, p := range []string{"/healthz", "/v1/chat/completions", "/v1/chat/completions/{resume_id}", "/v1/conversations/{id}", "/v1/models", "/v1/models/{id}", "/v1/node/info",
		"/v1/node/load", "/v1/node/stats", "/v1/node/stats/stream", "/v1/node/live", "/v1/admin/engine", "/v1/admin/engine/{action}",
		"/v1/admin/settings", "/v1/admin/logs", "/v1/admin/audit", "/v1/web/fetch"} {
		mux.HandleFunc(p, func(w http.ResponseWriter, r *http.Request) {
			writeError(w, r, apiErr(405, "method_not_allowed", r.Method+" is not allowed here"))
		})
	}
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		writeError(w, r, apiErr(404, "not_found", "no such endpoint"))
	})
	return s.outer(mux)
}

// statusWriter remembers the status for the access log.
type statusWriter struct {
	http.ResponseWriter
	status int
}

func (w *statusWriter) WriteHeader(code int) {
	if w.status == 0 {
		w.status = code
	}
	w.ResponseWriter.WriteHeader(code)
}

func (w *statusWriter) Write(b []byte) (int, error) {
	if w.status == 0 {
		w.status = 200
	}
	return w.ResponseWriter.Write(b)
}

func (w *statusWriter) Unwrap() http.ResponseWriter { return w.ResponseWriter }

// outer adds the request id, checks the source address and writes the access log. Prompts and keys are never
// logged.
func (s *Server) outer(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		t0 := time.Now()
		id := r.Header.Get("X-Request-Id")
		if !requestIDPattern.MatchString(id) {
			id = newRequestID()
		}
		r = withValue(r, keyRequestID, id)
		src := remoteAddr(r)
		a := &actor{source: src.String()} // filled by require
		r = withValue(r, keyActor, a)
		w.Header().Set("X-Request-Id", id)
		w.Header().Set("X-Content-Type-Options", "nosniff")
		sw := &statusWriter{ResponseWriter: w}
		if !s.Auth.SourceAllowed(src) {
			writeError(sw, r, apiErr(403, "source_not_allowed", "this address may not use the node"))
		} else {
			next.ServeHTTP(sw, r)
		}
		path := r.URL.Path
		if strings.HasPrefix(path, "/v1/conversations/") {
			path = "/v1/conversations/{id}" // what was deleted leaves nothing here either
		}
		attrs := []any{"request_id", id, "method", r.Method, "path", path, "status", sw.status,
			"ms", time.Since(t0).Milliseconds(), "source", src.String()}
		if a.key.Name != "" {
			attrs = append(attrs, "key", a.key.Name)
		}
		s.Log.Info("request", attrs...)
	})
}

func remoteAddr(r *http.Request) netip.Addr {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		host = r.RemoteAddr
	}
	a, _ := netip.ParseAddr(host)
	return a.Unmap()
}

// require checks the bearer key. Missing or wrong: 401. Right key, wrong role: 403.
func (s *Server) require(need auth.Role, h http.HandlerFunc) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		a := actorOf(r)
		tok, ok := auth.Bearer(r.Header.Get("Authorization"))
		if !ok {
			e := apiErr(401, "unauthorized", "missing bearer key")
			e.Headers = map[string]string{"WWW-Authenticate": `Bearer realm="inference-node"`}
			writeError(w, r, e)
			return
		}
		key, ok := s.Auth.Check(tok)
		if !ok {
			e := apiErr(401, "unauthorized", "invalid key")
			e.Headers = map[string]string{"WWW-Authenticate": `Bearer realm="inference-node", error="invalid_token"`}
			writeError(w, r, e)
			return
		}
		a.key = key
		if !key.Role.Allows(need) {
			writeError(w, r, apiErr(403, "forbidden", "this key may not use this endpoint"))
			return
		}
		h(w, r)
	})
}

func actorOf(r *http.Request) *actor {
	a, _ := r.Context().Value(keyActor).(*actor)
	if a == nil {
		return &actor{}
	}
	return a
}

// healthz needs no key and says only up (engine ready) or down. A proxy-only node is up when its fetcher answers.
func (s *Server) healthz(w http.ResponseWriter, r *http.Request) {
	up := s.Engine.Status().State == engine.Ready
	if s.Cfg.ProxyOnly() && s.webEnabled() {
		ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
		up = s.Web.Client.Healthy(ctx)
		cancel()
	}
	if up {
		writeJSON(w, 200, map[string]string{"status": "up"})
		return
	}
	writeJSON(w, 503, map[string]string{"status": "down"})
}

func goVersion() string { return runtime.Version() }

func (s *Server) model(id string) *models.Model {
	for _, m := range s.Models {
		if m.ID == id {
			return m
		}
	}
	return nil
}

func (s *Server) fingerprint(m *models.Model) string {
	active := s.Engine.Store.Get().Active
	return models.Fingerprint(s.WeightFP[m.ID], s.Engine.Adapter.Name(), s.Engine.Adapter.Numerics(active))
}
