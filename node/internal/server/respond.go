package server

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"regexp"
)

// APIError is the one error format: {"error": {...}}. type is kept for OpenAI client compatibility.
type APIError struct {
	Status    int               `json:"-"`
	Code      string            `json:"code"`
	Type      string            `json:"type"`
	Message   string            `json:"message"`
	Param     string            `json:"param,omitempty"`
	RequestID string            `json:"request_id"`
	Details   any               `json:"details,omitempty"`
	Headers   map[string]string `json:"-"`
}

func errType(status int) string {
	switch status {
	case 400, 404, 405, 409, 410, 412, 413, 415:
		return "invalid_request_error"
	case 401:
		return "authentication_error"
	case 403:
		return "permission_error"
	case 429:
		return "rate_limit_error"
	case 503:
		return "service_unavailable"
	}
	return "server_error"
}

func apiErr(status int, code, msg string) *APIError {
	return &APIError{Status: status, Code: code, Type: errType(status), Message: msg}
}

type ctxKey int

const (
	keyRequestID ctxKey = iota
	keyActor
)

// requestID returns the request's id.
func requestID(r *http.Request) string {
	id, _ := r.Context().Value(keyRequestID).(string)
	return id
}

var requestIDPattern = regexp.MustCompile(`^[A-Za-z0-9._:-]{1,64}$`)

func newRequestID() string {
	b := make([]byte, 12)
	_, _ = rand.Read(b)
	return "req_" + hex.EncodeToString(b)
}

func withValue(r *http.Request, k ctxKey, v any) *http.Request {
	return r.WithContext(context.WithValue(r.Context(), k, v))
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	enc := json.NewEncoder(w)
	enc.SetEscapeHTML(false)
	_ = enc.Encode(v)
}

func writeError(w http.ResponseWriter, r *http.Request, e *APIError) {
	e.RequestID = requestID(r)
	for k, v := range e.Headers {
		w.Header().Set(k, v)
	}
	writeJSON(w, e.Status, map[string]any{"error": e})
}
