// Package thinking maps reasoning effort between clients, the node contract and engines.
//
// The node contract uses OpenAI's reasoning_effort vocabulary, in order:
//
//	none < minimal < low < medium < high < xhigh
//
// Each node model lists the canonical levels it supports and the engine value for each. A request names a level
// in any of the common ways (see FromRequest); Resolve then picks a supported level:
//   - a supported level is used as is;
//   - none on a model that cannot turn thinking off becomes its lowest level;
//   - any other level becomes the nearest supported thinking level; on a tie, the higher one. A request that asks
//     for thinking never gets thinking turned off.
//
// A level can have a budget: at most so many tokens of thinking, and notes that the engine writes into it on the way.
package thinking

import (
	"encoding/json"
	"fmt"
	"sort"
	"strings"
)

// Level is a canonical reasoning effort.
type Level int

const (
	None Level = iota
	Minimal
	Low
	Medium
	High
	XHigh
)

// Names in order.
var Names = []string{"none", "minimal", "low", "medium", "high", "xhigh"}

func (l Level) String() string {
	if l < None || l > XHigh {
		return "invalid"
	}
	return Names[l]
}

// MarshalText writes the canonical name.
func (l Level) MarshalText() ([]byte, error) { return []byte(l.String()), nil }

// Parse reads a level. "max" is accepted for xhigh (the name some templates and Anthropic use).
func Parse(s string) (Level, bool) {
	s = strings.ToLower(strings.TrimSpace(s))
	if s == "max" {
		return XHigh, true
	}
	for i, n := range Names {
		if s == n {
			return Level(i), true
		}
	}
	return None, false
}

// Budget limits the thinking of one request. The zero value is no limit.
type Budget struct {
	Tokens int
	Notes  []Note // in the order they come
}

// Note is a text that the engine writes into the thinking, in the form it is sent to the engine.
type Note struct {
	At   int    `json:"at"` // after so many tokens of thinking; at the budget it is the last thing before the answer
	Text string `json:"text"`
}

// Map is a model's supported levels with their engine values, and its default.
type Map struct {
	Engine  map[Level]string
	Budgets map[Level]Budget // only the levels that have one
	Default Level
}

// NewMap builds a Map from configuration text (canonical name -> engine value) and the default level name.
func NewMap(levels map[string]string, def string) (Map, error) {
	m := Map{Engine: map[Level]string{}}
	for k, v := range levels {
		l, ok := Parse(k)
		if !ok || strings.ToLower(k) == "max" {
			return m, fmt.Errorf("thinking level %q is not one of %s", k, strings.Join(Names, ", "))
		}
		if v == "" || len(v) > 32 {
			return m, fmt.Errorf("thinking level %q: engine value must be 1..32 characters", k)
		}
		m.Engine[l] = v
	}
	if len(m.Engine) == 0 {
		if def != "" && def != "none" {
			return m, fmt.Errorf("default reasoning_effort %q set on a model without thinking levels", def)
		}
		return m, nil
	}
	if def == "" {
		return m, fmt.Errorf("a model with thinking levels needs defaults.reasoning_effort")
	}
	d, ok := Parse(def)
	if !ok {
		return m, fmt.Errorf("default reasoning_effort %q is not a level", def)
	}
	if _, ok := m.Engine[d]; !ok {
		return m, fmt.Errorf("default reasoning_effort %q is not in thinking_levels", def)
	}
	m.Default = d
	return m, nil
}

// HasThinking reports whether the model thinks at any level.
func (m Map) HasThinking() bool {
	for l := range m.Engine {
		if l != None {
			return true
		}
	}
	return false
}

// CanDisable reports whether thinking can be turned off.
func (m Map) CanDisable() bool { _, ok := m.Engine[None]; return ok || !m.HasThinking() }

// Levels lists the supported levels in order.
func (m Map) Levels() []Level {
	var out []Level
	for l := range m.Engine {
		out = append(out, l)
	}
	sort.Slice(out, func(i, j int) bool { return out[i] < out[j] })
	return out
}

// Request is what a client asked for, after FromRequest.
type Request struct {
	Level    Level
	Explicit bool   // false: no level was asked for, the model default applies
	On       bool   // thinking was turned on without a level: the default, or the lowest level if that is none
	Source   string // which field it came from
}

// Result of Resolve.
type Result struct {
	Applied     Level
	EngineValue string // "" for a model without thinking
	Budget      Budget // the applied level's
	Requested   *Level // set when a level was asked for and changed
	Note        string // set when the level was changed
}

// Resolve picks the level to use for a request.
func (m Map) Resolve(r Request) Result {
	res := m.resolve(r)
	res.Budget = m.Budgets[res.Applied]
	return res
}

func (m Map) resolve(r Request) Result {
	if !m.HasThinking() {
		res := Result{Applied: None}
		if r.Explicit && r.Level != None {
			lv := r.Level
			res.Requested = &lv
			res.Note = fmt.Sprintf("this model does not think; reasoning_effort %q was ignored", r.Level)
		}
		return res
	}
	want := m.Default
	if r.Explicit {
		want = r.Level
	} else if r.On && want == None {
		for _, l := range m.Levels() {
			if l != None {
				return Result{Applied: l, EngineValue: m.Engine[l]}
			}
		}
	}
	if v, ok := m.Engine[want]; ok {
		return Result{Applied: want, EngineValue: v}
	}
	var got Level
	if want == None {
		got = m.Levels()[0] // None is not supported, so this is the lowest thinking level
	} else {
		best, bestD := Level(-1), 99
		for _, l := range m.Levels() {
			if l == None {
				continue
			}
			d := int(l - want)
			if d < 0 {
				d = -d
			}
			if d < bestD || (d == bestD && l > best) {
				best, bestD = l, d
			}
		}
		got = best
	}
	lv := want
	res := Result{Applied: got, EngineValue: m.Engine[got], Requested: &lv}
	if want == None {
		res.Note = fmt.Sprintf("this model cannot turn thinking off; used %q", got)
	} else {
		res.Note = fmt.Sprintf("reasoning_effort %q is not supported by this model; used %q", want, got)
	}
	return res
}

// Fields are the request fields that can name a reasoning level. All are optional.
type Fields struct {
	ReasoningEffort    json.RawMessage `json:"reasoning_effort"`
	Reasoning          json.RawMessage `json:"reasoning"`
	ChatTemplateKwargs json.RawMessage `json:"chat_template_kwargs"`
	EnableThinking     json.RawMessage `json:"enable_thinking"`
}

// FromRequest turns the request fields into one canonical level. The first of these that is present wins:
//
//  1. reasoning_effort                         (OpenAI Chat Completions)
//  2. reasoning.effort, reasoning.enabled      (OpenRouter / OpenAI Responses)
//  3. chat_template_kwargs.reasoning_effort    (vLLM / llama.cpp)
//  4. chat_template_kwargs.enable_thinking     (vLLM / llama.cpp; false = none)
//  5. enable_thinking                          (some clients send it at the top level; false = none)
//
// enable_thinking=true or reasoning.enabled=true without a level means "the model's default, but thinking on".
func FromRequest(f Fields) (Request, error) {
	str := func(raw json.RawMessage, name string) (*Level, error) {
		if len(raw) == 0 || string(raw) == "null" {
			return nil, nil
		}
		var s string
		if err := json.Unmarshal(raw, &s); err != nil {
			return nil, fmt.Errorf("%s must be a string", name)
		}
		l, ok := Parse(s)
		if !ok {
			return nil, fmt.Errorf("%s %q is not one of %s", name, s, strings.Join(Names, ", "))
		}
		return &l, nil
	}
	boolean := func(raw json.RawMessage, name string) (*bool, error) {
		if len(raw) == 0 || string(raw) == "null" {
			return nil, nil
		}
		var b bool
		if err := json.Unmarshal(raw, &b); err != nil {
			return nil, fmt.Errorf("%s must be true or false", name)
		}
		return &b, nil
	}
	obj := func(raw json.RawMessage, name string) (map[string]json.RawMessage, error) {
		if len(raw) == 0 || string(raw) == "null" {
			return nil, nil
		}
		var m map[string]json.RawMessage
		if err := json.Unmarshal(raw, &m); err != nil {
			return nil, fmt.Errorf("%s must be an object", name)
		}
		return m, nil
	}

	if l, err := str(f.ReasoningEffort, "reasoning_effort"); err != nil || l != nil {
		return explicit(l, "reasoning_effort"), err
	}
	r, err := obj(f.Reasoning, "reasoning")
	if err != nil {
		return Request{}, err
	}
	if l, err := str(r["effort"], "reasoning.effort"); err != nil || l != nil {
		return explicit(l, "reasoning.effort"), err
	}
	if b, err := boolean(r["enabled"], "reasoning.enabled"); err != nil || b != nil {
		return onOff(b, "reasoning.enabled"), err
	}
	k, err := obj(f.ChatTemplateKwargs, "chat_template_kwargs")
	if err != nil {
		return Request{}, err
	}
	if l, err := str(k["reasoning_effort"], "chat_template_kwargs.reasoning_effort"); err != nil || l != nil {
		return explicit(l, "chat_template_kwargs.reasoning_effort"), err
	}
	if b, err := boolean(k["enable_thinking"], "chat_template_kwargs.enable_thinking"); err != nil || b != nil {
		return onOff(b, "chat_template_kwargs.enable_thinking"), err
	}
	if b, err := boolean(f.EnableThinking, "enable_thinking"); err != nil || b != nil {
		return onOff(b, "enable_thinking"), err
	}
	return Request{}, nil
}

func explicit(l *Level, src string) Request {
	if l == nil {
		return Request{}
	}
	return Request{Level: *l, Explicit: true, Source: src}
}

// onOff: false means none; true means thinking on at the default level.
func onOff(b *bool, src string) Request {
	if b == nil {
		return Request{}
	}
	if !*b {
		return Request{Level: None, Explicit: true, Source: src}
	}
	return Request{On: true, Source: src}
}

// FromBudget maps a token budget (Anthropic thinking.budget_tokens, Gemini thinkingBudget) to a level. The web UI
// uses this; it lives here so both sides share one table: 0 none, <=1024 minimal, <=4096 low, <=16384 medium,
// <=32768 high, more xhigh.
func FromBudget(tokens int) Level {
	switch {
	case tokens <= 0:
		return None
	case tokens <= 1024:
		return Minimal
	case tokens <= 4096:
		return Low
	case tokens <= 16384:
		return Medium
	case tokens <= 32768:
		return High
	}
	return XHigh
}
