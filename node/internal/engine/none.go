package engine

import (
	"context"
	"errors"
)

// ErrNoEngine: this node runs without an engine (engine.adapter "none", a web proxy only).
var ErrNoEngine = errors.New("this node has no engine (it is a web proxy only)")

// None is the adapter of a proxy-only node: nothing to launch, no settings, no capacity. The manager stays
// stopped; the server answers engine endpoints with clear errors instead of reaching it.
type None struct{}

func (None) Name() string                          { return "none" }
func (None) Schema() Schema                        { return Schema{} }
func (None) Check(map[string]any) []FieldError     { return nil }
func (None) Launch(map[string]any) (Launch, error) { return Launch{}, ErrNoEngine }
func (None) Capacity(map[string]any) (int, int)    { return 0, 0 }
func (None) Numerics(map[string]any) string        { return "" }
func (None) Health(context.Context) error          { return ErrNoEngine }
func (None) Info(context.Context) Info             { return Info{} }
func (None) Release(context.Context, string) error { return ErrNoEngine }
func (None) Chat(context.Context, *ChatRequest, func(Delta) error) (*Final, error) {
	return nil, ErrNoEngine
}
