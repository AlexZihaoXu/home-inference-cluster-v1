package thinking

import (
	"encoding/json"
	"testing"
)

// strataMap is the NemoChonk table: the chat template accepts low, high and max; the engine turns thinking off
// with an empty think block.
func strataMap(t *testing.T, def string) Map {
	m, err := NewMap(map[string]string{"none": "none", "low": "low", "high": "high", "xhigh": "max"}, def)
	if err != nil {
		t.Fatal(err)
	}
	return m
}

func TestResolve(t *testing.T) {
	m := strataMap(t, "low")
	noOff, _ := NewMap(map[string]string{"low": "low", "high": "high"}, "high")
	cases := []struct {
		name    string
		m       Map
		req     Request
		applied Level
		engine  string
		changed bool
	}{
		{"default", m, Request{}, Low, "low", false},
		{"exact none", m, Request{Level: None, Explicit: true}, None, "none", false},
		{"exact high", m, Request{Level: High, Explicit: true}, High, "high", false},
		{"xhigh maps to engine max", m, Request{Level: XHigh, Explicit: true}, XHigh, "max", false},
		{"medium ties low/high: higher wins", m, Request{Level: Medium, Explicit: true}, High, "high", true},
		{"minimal ties none/low: never turns thinking off", m, Request{Level: Minimal, Explicit: true}, Low, "low", true},
		{"none unsupported: lowest level", noOff, Request{Level: None, Explicit: true}, Low, "low", true},
		{"xhigh unsupported: nearest", noOff, Request{Level: XHigh, Explicit: true}, High, "high", true},
		{"thinking on, default none: lowest level", strataMap(t, "none"), Request{On: true}, Low, "low", false},
		{"thinking on, default low", m, Request{On: true}, Low, "low", false},
	}
	for _, c := range cases {
		r := c.m.Resolve(c.req)
		if r.Applied != c.applied || r.EngineValue != c.engine || (r.Note != "") != c.changed {
			t.Errorf("%s: got %v/%q note=%q", c.name, r.Applied, r.EngineValue, r.Note)
		}
	}
}

func TestNoThinkingModel(t *testing.T) {
	m, err := NewMap(nil, "")
	if err != nil {
		t.Fatal(err)
	}
	r := m.Resolve(Request{Level: High, Explicit: true})
	if r.Applied != None || r.EngineValue != "" || r.Note == "" {
		t.Fatalf("got %+v", r)
	}
	if !m.CanDisable() || m.HasThinking() {
		t.Fatal("a model without thinking is always off")
	}
}

func TestNewMapErrors(t *testing.T) {
	if _, err := NewMap(map[string]string{"medium": "medium"}, "low"); err == nil {
		t.Error("default not in levels")
	}
	if _, err := NewMap(map[string]string{"turbo": "x"}, "turbo"); err == nil {
		t.Error("unknown level")
	}
	if _, err := NewMap(map[string]string{"low": "low"}, ""); err == nil {
		t.Error("missing default")
	}
}

func fields(t *testing.T, js string) Fields {
	var f Fields
	if err := json.Unmarshal([]byte(js), &f); err != nil {
		t.Fatal(err)
	}
	return f
}

func TestFromRequest(t *testing.T) {
	cases := []struct {
		js       string
		level    Level
		explicit bool
		on       bool
	}{
		{`{}`, None, false, false},
		{`{"reasoning_effort":"high"}`, High, true, false},
		{`{"reasoning_effort":"MAX"}`, XHigh, true, false},
		{`{"reasoning":{"effort":"low"}}`, Low, true, false},
		{`{"reasoning":{"enabled":false}}`, None, true, false},
		{`{"reasoning":{"enabled":true}}`, None, false, true},
		{`{"chat_template_kwargs":{"enable_thinking":false}}`, None, true, false},
		{`{"chat_template_kwargs":{"reasoning_effort":"medium"}}`, Medium, true, false},
		{`{"enable_thinking":false}`, None, true, false},
		// precedence: top-level reasoning_effort wins over everything else
		{`{"reasoning_effort":"low","chat_template_kwargs":{"enable_thinking":false}}`, Low, true, false},
		{`{"reasoning":{"effort":"high"},"enable_thinking":false}`, High, true, false},
	}
	for _, c := range cases {
		r, err := FromRequest(fields(t, c.js))
		if err != nil || r.Level != c.level || r.Explicit != c.explicit || r.On != c.on {
			t.Errorf("%s: got %+v err=%v", c.js, r, err)
		}
	}
	for _, js := range []string{`{"reasoning_effort":"turbo"}`, `{"reasoning_effort":3}`, `{"reasoning":"high"}`, `{"enable_thinking":"no"}`} {
		if _, err := FromRequest(fields(t, js)); err == nil {
			t.Errorf("%s: expected an error", js)
		}
	}
}

func TestFromBudget(t *testing.T) {
	for _, c := range []struct {
		n int
		l Level
	}{{0, None}, {1, Minimal}, {1024, Minimal}, {1025, Low}, {4096, Low}, {16384, Medium}, {32768, High}, {32769, XHigh}} {
		if got := FromBudget(c.n); got != c.l {
			t.Errorf("%d: got %v want %v", c.n, got, c.l)
		}
	}
}
