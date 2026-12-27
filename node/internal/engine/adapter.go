// Package engine runs one inference engine process behind an adapter, and tracks its state.
//
// The node is never tied to one engine. An Adapter knows one engine (strata today; llama.cpp, vLLM or others
// later): its settings, how to launch it, how to check its health, and how to translate chat requests and its
// streamed replies. Process supervision, draining, settings rollback and slot queueing are shared here.
package engine

import (
	"context"
	"encoding/json"

	"github.com/AlexZihaoXu/inference-v1/node/internal/thinking"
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

// SlotReporter is an adapter whose engine says how its slots are used.
type SlotReporter interface {
	// SlotReport asks the running engine; nil when it does not say (an older build).
	SlotReport(ctx context.Context) (*SlotReport, error)
}

// Forgetter is an adapter whose engine can forget a conversation.
type Forgetter interface {
	// CanForget: the engine that runs, or ran last, can.
	CanForget() bool
	// Forget returns nil when nothing that only this conversation had is left: on disk, in memory or on the card.
	Forget(ctx context.Context, keep string) error
}

// SlotReport is what a running engine says of its slots: sizes and token counts, never whose conversations they are.
type SlotReport struct {
	Slots  []SlotUse
	Memory *Memory
	// Room is how many tokens the conversations that are read or written at the same time can have together; 0: not said,
	// each slot has its own.
	Room int
}

// SlotUse is one slot.
type SlotUse struct {
	Ctx    int  `json:"ctx"`    // tokens it has room for
	Tokens int  `json:"tokens"` // tokens it holds
	Busy   bool `json:"busy"`   // a request has it
}

// Memory is what slots take, so that a choice of sizes can be judged before the engine starts with it.
type Memory struct {
	TokenBytes int64 `json:"token_bytes"` // for each token of a slot's size
	SlotBytes  int64 `json:"slot_bytes"`  // for each slot, besides its tokens, at most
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
	Effort         string          // engine value; "" when the model does not think
	Budget         thinking.Budget // how much it may think; only engines that know budgets get one
	PauseAfter     int             // pause the reply after this many tokens; 0 = never
	Keep           string          // the conversation's name for Forget; "": it has none
	ResumeID       string          // go on with this paused reply; everything above is then the first request's
}

// Delta is a piece of the reply. Tool call pieces use OpenAI's streaming form (index, id, type, function).
type Delta struct {
	Reasoning string
	Content   string
	ToolCalls []json.RawMessage
	Prompt    *PromptRead // once, when the prompt has been read; nil from engines that do not say
	Queued    *Queued     // the request waits inside the engine; nothing else is in this piece
}

// Queued says that a request has to wait for a slot that is large enough for it, though others may be free. It is
// repeated while it waits, and comes once more with On false when it goes on.
type Queued struct {
	On      bool `json:"-"`
	Slots   int  `json:"slots"`   // slots that are large enough for it
	Waiting int  `json:"waiting"` // requests that wait for one of them, this one included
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
