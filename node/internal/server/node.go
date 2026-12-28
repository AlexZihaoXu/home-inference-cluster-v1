package server

import (
	"net/http"
	"strconv"
	"time"

	"github.com/AlexZihaoXu/inference-v1/node/internal/engine"
	"github.com/AlexZihaoXu/inference-v1/node/internal/models"
	"github.com/AlexZihaoXu/inference-v1/node/internal/thinking"
)

func (s *Server) modelJSON(m *models.Model, st engine.Status) map[string]any {
	status := "ready"
	if st.State != engine.Ready {
		status = "unavailable"
	}
	defaults := map[string]any{"max_tokens": m.Defaults.MaxTokens, "reasoning_effort": m.Thinking.Default}
	if m.Defaults.Temperature != nil {
		defaults["temperature"] = *m.Defaults.Temperature
	}
	if m.Defaults.TopP != nil {
		defaults["top_p"] = *m.Defaults.TopP
	}
	if m.Defaults.MinP != nil {
		defaults["min_p"] = *m.Defaults.MinP
	}
	if m.Defaults.TopK != nil {
		defaults["top_k"] = *m.Defaults.TopK
	}
	levels := m.Thinking.Levels()
	if levels == nil {
		levels = []thinking.Level{}
	}
	return map[string]any{
		"id": m.ID, "object": "model", "created": m.Created, "owned_by": s.Cfg.Node.Name,
		"max_context": st.MaxContext, "slots": st.Slots, "status": status,
		"capabilities": map[string]bool{"thinking": m.Thinking.HasThinking(), "tools": m.Tools, "images": m.Images},
		"thinking":     map[string]any{"levels": levels, "default": m.Thinking.Default, "can_disable": m.Thinking.CanDisable()},
		"defaults":     defaults,
		"fingerprint":  s.fingerprint(m),
	}
}

func (s *Server) listModels(w http.ResponseWriter, r *http.Request) {
	st := s.Engine.Status()
	data := []any{}
	for _, m := range s.Models {
		data = append(data, s.modelJSON(m, st))
	}
	writeJSON(w, 200, map[string]any{"object": "list", "data": data})
}

func (s *Server) getModel(w http.ResponseWriter, r *http.Request) {
	m := s.model(r.PathValue("id"))
	if m == nil {
		writeError(w, r, apiErr(404, "model_not_found", "no such model on this node"))
		return
	}
	writeJSON(w, 200, s.modelJSON(m, s.Engine.Status()))
}

func (s *Server) info(w http.ResponseWriter, r *http.Request) {
	st := s.Engine.Status()
	writeJSON(w, 200, map[string]any{
		"object": "node.info", "name": s.Cfg.Node.Name, "version": s.Version, "api_version": APIVersion,
		"go_version": goVersion(), "started_at": s.started, "uptime_s": int64(time.Since(s.started).Seconds()),
		"adapter": st.Adapter, "engine": map[string]any{"name": st.Engine.Name, "version": st.Engine.Version, "state": st.State},
		"capabilities": map[string]bool{"chat": !s.Cfg.ProxyOnly(), "web_fetch": s.webEnabled(), "threads": s.Threads.Max > 0 && !s.Cfg.ProxyOnly(), "forget": s.canForget(), "live": true},
		"threads":      map[string]any{"ttl_s": int(s.Threads.TTL.Seconds()), "max_bytes": s.Threads.Max}, "request_encodings": []string{"gzip"},
		"web": s.webJSON(false),
	})
}

// canForget: as the running engine says, or the last one that ran. Not known before the first is ready.
func (s *Server) canForget() bool {
	f, ok := s.Engine.Adapter.(engine.Forgetter)
	return ok && !s.Cfg.ProxyOnly() && f.CanForget()
}

func (s *Server) load(w http.ResponseWriter, r *http.Request) {
	st := s.Engine.Status()
	out := map[string]any{
		"object": "node.load", "state": st.State, "accepting": st.State == engine.Ready,
		"slots": st.Slots, "slots_busy": st.SlotsBusy, "queued": st.Queued, "max_queue": s.Cfg.Limits.MaxQueue,
		"recent": s.Engine.Recent().Speeds(),
	}
	if st.LastTrip != nil {
		out["last_trip"] = st.LastTrip
	}
	if r := s.Engine.SlotReport(); r != nil {
		out["slot_list"] = r.Slots
		if r.Room > 0 {
			out["context_room"] = r.Room
		}
	}
	writeJSON(w, 200, out)
}

func (s *Server) statsJSON() map[string]any {
	st := s.Engine.Status()
	snap := s.Stats.Snapshot()
	return map[string]any{
		"object": "node.stats", "time": snap.Time, "cpu": snap.CPU, "memory": snap.Memory, "gpus": snap.GPUs,
		"disks": snap.Disks, "checkpoints": snap.Checkpoints,
		"engine": map[string]any{"state": st.State, "since": st.Since, "slots_busy": st.SlotsBusy, "queued": st.Queued,
			"last_error": st.LastError, "last_exit": st.LastExit},
		"watchdog": map[string]any{"active": !s.Cfg.ProxyOnly(), "limits": s.Watchdog.PublicLimits(), "events": s.Watchdog.Events(), "last_trip": st.LastTrip},
		"web":      s.webJSON(true), "threads": s.Threads.Stats(),
	}
}

func (s *Server) stats(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, 200, s.statsJSON())
}

// statsStream sends a stats event every interval seconds (1..10, default 2).
func (s *Server) statsStream(w http.ResponseWriter, r *http.Request) {
	interval := 2
	if v := r.URL.Query().Get("interval"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 1 || n > 10 {
			writeError(w, r, bad("interval", "interval must be 1..10 seconds"))
			return
		}
		interval = n
	}
	sse := startSSE(w, time.Duration(s.Cfg.Limits.KeepAliveS)*time.Second, nil)
	defer sse.close()
	t := time.NewTicker(time.Duration(interval) * time.Second)
	defer t.Stop()
	for {
		if !sse.event("stats", s.statsJSON()) {
			return
		}
		select {
		case <-r.Context().Done():
			return
		case <-t.C:
		}
	}
}

// live sends a live event with power, temperatures and slots in use: 10 a second while they change, else fewer.
func (s *Server) live(w http.ResponseWriter, r *http.Request) {
	sse := startSSE(w, time.Duration(s.Cfg.Limits.KeepAliveS)*time.Second, nil)
	defer sse.close()
	readings, stop := s.Live.Follow()
	defer stop()
	for {
		select {
		case <-r.Context().Done():
			return
		case v := <-readings:
			if !sse.event("live", v) {
				return
			}
		}
	}
}
