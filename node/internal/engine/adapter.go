// Package engine runs one inference engine process behind an adapter, and tracks its state.
//
// The node is never tied to one engine. An Adapter knows one engine (strata today; llama.cpp, vLLM or others
// later): its settings, how to launch it, how to check its health, and how to translate chat requests and its
// streamed replies. Process supervision, draining, settings rollback and slot queueing are shared here.
package engine

import (
	"context"
	"encoding/json"
)

// Adapter is everything engine-specific. Keep it small.
type Adapter interface {
	// Name of the adapter, e.g. "strata".
	Name() string
	// Schema of the admin-editable settings.
	Schema() Schema
	// Check is for rules between settings fields, after Schema validation.
	Check(settings map[string]any) []FieldError
	// Launch builds the program, arguments and environment. Never a shell string.
	Launch(settings map[string]any) (Launch, error)
	// Capacity returns how many requests the engine runs at once and its context length.
	Capacity(settings map[string]any) (slots, maxContext int)
	// Numerics describes what changes the model's outputs (quantisation, KV type, engine build) for fingerprints.
	Numerics(settings map[string]any) string
	// Health checks a running engine.
	Health(ctx context.Context) error
	// Info returns the engine's name and version.
	Info(ctx context.Context) Info
	// Chat runs one request. It calls emit for each piece as it arrives and returns the end of the reply.
	// When ctx is cancelled the engine request is cancelled too.
	Chat(ctx context.Context, req *ChatRequest, emit func(Delta) error) (*Final, error)
	// Release forgets a paused reply that will not be resumed.
	Release(ctx context.Context, resumeID string) error
}

// Launch is a process to start.
type Launch struct {
	Path string
	Args []string
	Env  []string
	Dir  string
	Port int // the engine's local port; must be free before start, so health checks reach our process only
}

// Info about the engine.
type Info struct {
	Name    string `json:"name"`
	Version string `json:"version"`
}

// ChatRequest is a request the node has already checked, with sampling values filled from model defaults.
type ChatRequest struct {
	Model          string
	Messages       []json.RawMessage // each as it was sent; not to be changed, they may be shared
	Tools          json.RawMessage
	ToolChoice     json.RawMessage
	ResponseFormat json.RawMessage
	MaxTokens      int
	Temperature    *float64
	TopP           *float64
	MinP           *float64
	TopK           *int
	Seed           *int64
	Stop           []string
	Effort         string // engine value; "" when the model does not think
	PauseAfter     int    // pause the reply after this many tokens; 0 = never
	ResumeID       string // go on with this paused reply; everything above is then the first request's
}

// Delta is a piece of the reply. Tool call pieces use OpenAI's streaming form (index, id, type, function).
type Delta struct {
	Reasoning string
	Content   string
	ToolCalls []json.RawMessage
	Prompt    *PromptRead // once, when the prompt has been read; nil from engines that do not say
}

// PromptRead is the size of a prompt, known as soon as the engine has read it.
type PromptRead struct {
	Tokens       int  `json:"tokens"`
	CachedTokens int  `json:"cached_tokens"`
	DiskTokens   *int `json:"disk_tokens,omitempty"`
	NewTokens    *int `json:"new_tokens,omitempty"`
}

// Final is the end of a reply.
type Final struct {
	FinishReason     string
	ResumeID         string // with finish reason "paused"
	PromptTokens     int
	CachedTokens     int
	DiskTokens       *int // of the cached ones, those loaded from disk; nil when the engine does not say
	NewTokens        *int // of the prompt, those after the last assistant message; nil when the engine does not say
	CompletionTokens int
	ReasoningTokens  *int // nil when the engine does not report it
	Timings          Timings
}

// Timings of one request as the engine measured them.
type Timings struct {
	PromptN     int     `json:"prompt_n"`
	PromptMs    float64 `json:"prompt_ms"`
	PredictedN  int     `json:"predicted_n"`
	PredictedMs float64 `json:"predicted_ms"`
}

// Error from an engine with an HTTP status worth passing on (for example 400: prompt longer than the context).
type Error struct {
	Status  int
	Code    string
	Message string
}

func (e *Error) Error() string { return e.Message }
