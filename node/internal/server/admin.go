package server

import (
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/AlexZihaoXu/inference-v1/node/internal/config"
	"github.com/AlexZihaoXu/inference-v1/node/internal/engine"
)

func (s *Server) engineStatus(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, 200, s.Engine.Status())
}

// engineAction starts, stops or restarts the engine. It answers 202 at once; poll GET /v1/admin/engine.
func (s *Server) engineAction(w http.ResponseWriter, r *http.Request) {
	action := r.PathValue("action")
	drain := time.Duration(s.Cfg.Limits.DrainTimeoutS) * time.Second
	if v := r.URL.Query().Get("drain_timeout_s"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 0 || n > 3600 {
			writeError(w, r, bad("drain_timeout_s", "drain_timeout_s must be 0..3600"))
			return
		}
		drain = time.Duration(n) * time.Second
	}
	before := s.Engine.Status().State
	var err error
	switch action {
	case "start":
		err = s.Engine.Start()
	case "stop":
		err = s.Engine.Stop(drain)
	case "restart":
		err = s.Engine.Restart(drain)
	default:
		writeError(w, r, apiErr(404, "not_found", "action must be start, stop or restart"))
		return
	}
	a := actorOf(r)
	entry := AuditEntry{RequestID: requestID(r), Actor: a.key.Name, Source: a.source, Action: "engine." + action,
		Old: map[string]any{"state": before}, Result: "accepted"}
	if err != nil {
		entry.Result = "refused: " + err.Error()
		_ = s.Audit.Add(entry)
		code := "conflict"
		if errors.Is(err, engine.ErrBusy) {
			code = "operation_in_progress"
		} else if errors.Is(err, engine.ErrNoEngine) {
			code = "no_engine"
		}
		writeError(w, r, apiErr(409, code, err.Error()))
		return
	}
	_ = s.Audit.Add(entry)
	w.Header().Set("Location", "/v1/admin/engine")
	writeJSON(w, 202, s.Engine.Status())
}

func (s *Server) settingsJSON(st config.SettingsState) map[string]any {
	out := map[string]any{
		"adapter": s.Engine.Adapter.Name(), "version": st.Version, "active": st.Active, "pending": st.Pending,
		"last_good": st.LastGood, "last_failed": st.LastFailed, "restart_required": st.Pending != nil,
		"updated_at": st.UpdatedAt, "schema": s.Engine.Adapter.Schema().JSONSchema(),
	}
	if r := s.Engine.SlotReport(); r != nil && r.Memory != nil {
		out["memory"] = r.Memory
	}
	return out
}

func etag(v int) string { return `"` + strconv.Itoa(v) + `"` }

func (s *Server) getSettings(w http.ResponseWriter, r *http.Request) {
	st := s.Engine.Store.Get()
	w.Header().Set("ETag", etag(st.Version))
	writeJSON(w, 200, s.settingsJSON(st))
}

// putSettings replaces the pending settings with a complete, valid settings object. They apply at the next
// start or restart. If-Match with the ETag from GET guards against lost updates.
func (s *Server) putSettings(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Settings map[string]any `json:"settings"`
	}
	if e := s.readBody(w, r, &body); e != nil {
		writeError(w, r, e)
		return
	}
	if body.Settings == nil {
		writeError(w, r, bad("settings", `send {"settings": {...}} with every field`))
		return
	}
	ad := s.Engine.Adapter
	clean, errs := ad.Schema().Validate(body.Settings, false)
	if len(errs) == 0 {
		errs = ad.Check(clean)
	}
	if len(errs) > 0 {
		e := apiErr(400, "invalid_settings", "settings are not valid")
		e.Details = errs
		writeError(w, r, e)
		return
	}
	match := strings.TrimSpace(r.Header.Get("If-Match"))
	var old config.SettingsState
	st, err := s.Engine.Store.Update(func(st *config.SettingsState) error {
		if match != "" && match != "*" && match != etag(st.Version) {
			return errPrecondition
		}
		old = *st
		if config.Equal(clean, st.Active) {
			st.Pending = nil
		} else {
			st.Pending = clean
		}
		return nil
	})
	a := actorOf(r)
	entry := AuditEntry{RequestID: requestID(r), Actor: a.key.Name, Source: a.source, Action: "settings.update",
		Old: map[string]any{"active": old.Active, "pending": old.Pending}, New: clean, Result: "saved"}
	if errors.Is(err, errPrecondition) {
		writeError(w, r, apiErr(412, "precondition_failed", "settings changed since you read them; GET them again"))
		return
	}
	if err != nil {
		writeError(w, r, apiErr(500, "internal_error", "could not save settings"))
		return
	}
	_ = s.Audit.Add(entry)
	w.Header().Set("ETag", etag(st.Version))
	writeJSON(w, 200, s.settingsJSON(st))
}

var errPrecondition = errors.New("precondition failed")

func (s *Server) logs(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	source := q.Get("source")
	if source != "" && source != "engine" && source != "node" {
		writeError(w, r, bad("source", "source must be engine or node"))
		return
	}
	tail := 200
	if v := q.Get("tail"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 0 || n > 2000 {
			writeError(w, r, bad("tail", "tail must be 0..2000"))
			return
		}
		tail = n
	}
	follow := q.Get("follow") == "true" || strings.Contains(r.Header.Get("Accept"), "text/event-stream")
	if !follow {
		writeJSON(w, 200, map[string]any{"object": "list", "data": s.Logs.Tail(tail, source)})
		return
	}
	ch, stop := s.Logs.Subscribe()
	defer stop()
	sse := startSSE(w, time.Duration(s.Cfg.Limits.KeepAliveS)*time.Second, nil)
	defer sse.close()
	for _, l := range s.Logs.Tail(tail, source) {
		if !sse.event("log", l) {
			return
		}
	}
	for {
		select {
		case <-r.Context().Done():
			return
		case l := <-ch:
			if source != "" && l.Source != source {
				continue
			}
			if !sse.event("log", l) {
				return
			}
		}
	}
}

func (s *Server) audit(w http.ResponseWriter, r *http.Request) {
	n := 100
	if v := r.URL.Query().Get("limit"); v != "" {
		x, err := strconv.Atoi(v)
		if err != nil || x < 1 || x > 1000 {
			writeError(w, r, bad("limit", "limit must be 1..1000"))
			return
		}
		n = x
	}
	writeJSON(w, 200, map[string]any{"object": "list", "data": s.Audit.Last(n)})
}
