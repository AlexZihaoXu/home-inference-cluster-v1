package server

import (
	"encoding/json"
	"net/http"
	"sync"
	"time"
)

// sseWriter writes Server-Sent Events. It sends a comment line when nothing was written for a while, so proxies
// that cut idle connections (Cloudflare: about 100 s) keep the stream open while the engine reads a long prompt.
type sseWriter struct {
	mu     sync.Mutex
	w      http.ResponseWriter
	rc     *http.ResponseController
	last   time.Time
	failed bool
	stop   chan struct{}
	once   sync.Once
}

// startSSE writes the headers and starts keep-alives every interval.
func startSSE(w http.ResponseWriter, interval time.Duration, extra map[string]string) *sseWriter {
	h := w.Header()
	h.Set("Content-Type", "text/event-stream; charset=utf-8")
	h.Set("Cache-Control", "no-cache")
	h.Set("X-Accel-Buffering", "no")
	for k, v := range extra {
		h.Set(k, v)
	}
	w.WriteHeader(http.StatusOK)
	s := &sseWriter{w: w, rc: http.NewResponseController(w), last: time.Now(), stop: make(chan struct{})}
	_ = s.rc.Flush()
	go s.keepAlive(interval)
	return s
}

func (s *sseWriter) keepAlive(interval time.Duration) {
	t := time.NewTicker(interval / 2)
	defer t.Stop()
	for {
		select {
		case <-s.stop:
			return
		case <-t.C:
			s.mu.Lock()
			if !s.failed && time.Since(s.last) >= interval {
				s.writeLocked([]byte(": keep-alive\n\n"))
			}
			s.mu.Unlock()
		}
	}
}

func (s *sseWriter) writeLocked(b []byte) bool {
	if s.failed {
		return false
	}
	_ = s.rc.SetWriteDeadline(time.Now().Add(30 * time.Second))
	if _, err := s.w.Write(b); err != nil {
		s.failed = true
		return false
	}
	if err := s.rc.Flush(); err != nil {
		s.failed = true
		return false
	}
	_ = s.rc.SetWriteDeadline(time.Time{})
	s.last = time.Now()
	return true
}

// event writes one event; name may be "" for plain data events.
func (s *sseWriter) event(name string, v any) bool {
	var data []byte
	switch x := v.(type) {
	case string:
		data = []byte(x)
	default:
		data, _ = json.Marshal(v)
	}
	var b []byte
	if name != "" {
		b = append(b, "event: "+name+"\n"...)
	}
	b = append(b, "data: "...)
	b = append(b, data...)
	b = append(b, "\n\n"...)
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.writeLocked(b)
}

func (s *sseWriter) close() { s.once.Do(func() { close(s.stop) }) }

// ok reports whether writes still work.
func (s *sseWriter) ok() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return !s.failed
}
