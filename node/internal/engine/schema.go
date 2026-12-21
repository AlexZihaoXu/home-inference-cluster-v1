package engine

import (
	"fmt"
	"math"
	"regexp"
	"sort"
)

// Field is one setting: a typed value with a range or a fixed list. Free text is only allowed with a pattern.
type Field struct {
	Name        string
	Type        string // "integer", "number", "boolean", "string"
	Min, Max    float64
	Enum        []string // for strings (and integers given as text in Enum are not used)
	IntEnum     []int    // for integers with a fixed list
	Pattern     string   // for strings without Enum
	MaxLen      int
	Default     any
	Description string
}

// FieldError is a validation problem with one field.
type FieldError struct {
	Field   string `json:"field"`
	Message string `json:"message"`
}

// Schema is the list of settings of an adapter.
type Schema []Field

// Defaults returns every field's default value.
func (s Schema) Defaults() map[string]any {
	out := map[string]any{}
	for _, f := range s {
		out[f.Name] = f.Default
	}
	return out
}

// Validate checks a complete settings object: every field present, no unknown fields, types and ranges right.
// When fill is true, missing fields take their defaults (used for the config file, not for the API).
func (s Schema) Validate(in map[string]any, fill bool) (map[string]any, []FieldError) {
	out := map[string]any{}
	var errs []FieldError
	known := map[string]bool{}
	for _, f := range s {
		known[f.Name] = true
		v, ok := in[f.Name]
		if !ok {
			if fill {
				out[f.Name] = f.Default
				continue
			}
			errs = append(errs, FieldError{f.Name, "missing"})
			continue
		}
		nv, msg := f.check(v)
		if msg != "" {
			errs = append(errs, FieldError{f.Name, msg})
			continue
		}
		out[f.Name] = nv
	}
	var unknown []string
	for k := range in {
		if !known[k] {
			unknown = append(unknown, k)
		}
	}
	sort.Strings(unknown)
	for _, k := range unknown {
		errs = append(errs, FieldError{k, "unknown setting"})
	}
	return out, errs
}

func (f Field) check(v any) (any, string) {
	switch f.Type {
	case "integer":
		var n float64
		switch x := v.(type) {
		case float64:
			n = x
		case int:
			n = float64(x)
		default:
			return nil, "must be an integer"
		}
		if n != math.Trunc(n) {
			return nil, "must be an integer"
		}
		if len(f.IntEnum) > 0 {
			for _, e := range f.IntEnum {
				if int(n) == e {
					return int(n), ""
				}
			}
			return nil, fmt.Sprintf("must be one of %v", f.IntEnum)
		}
		if n < f.Min || n > f.Max {
			return nil, fmt.Sprintf("must be in %g..%g", f.Min, f.Max)
		}
		return int(n), ""
	case "number":
		var n float64
		switch x := v.(type) {
		case float64:
			n = x
		case int:
			n = float64(x)
		default:
			return nil, "must be a number"
		}
		if math.IsNaN(n) || n < f.Min || n > f.Max {
			return nil, fmt.Sprintf("must be in %g..%g", f.Min, f.Max)
		}
		return n, ""
	case "boolean":
		b, ok := v.(bool)
		if !ok {
			return nil, "must be true or false"
		}
		return b, ""
	case "string":
		str, ok := v.(string)
		if !ok {
			return nil, "must be a string"
		}
		if len(f.Enum) > 0 {
			for _, e := range f.Enum {
				if str == e {
					return str, ""
				}
			}
			return nil, fmt.Sprintf("must be one of %v", f.Enum)
		}
		if f.MaxLen > 0 && len(str) > f.MaxLen {
			return nil, fmt.Sprintf("at most %d characters", f.MaxLen)
		}
		if f.Pattern == "" || !regexp.MustCompile(f.Pattern).MatchString(str) {
			return nil, "does not match " + f.Pattern
		}
		return str, ""
	}
	return nil, "unknown type"
}

// JSONSchema describes the settings as JSON Schema (draft 2020-12), so a web UI can draw a form from it.
func (s Schema) JSONSchema() map[string]any {
	props := map[string]any{}
	var required []string
	for _, f := range s {
		p := map[string]any{"type": f.Type, "default": f.Default, "description": f.Description}
		switch {
		case len(f.Enum) > 0:
			p["enum"] = f.Enum
		case len(f.IntEnum) > 0:
			p["enum"] = f.IntEnum
		case f.Type == "integer" || f.Type == "number":
			p["minimum"], p["maximum"] = f.Min, f.Max
		case f.Type == "string":
			p["pattern"] = f.Pattern
			if f.MaxLen > 0 {
				p["maxLength"] = f.MaxLen
			}
		}
		props[f.Name] = p
		required = append(required, f.Name)
	}
	return map[string]any{
		"$schema":              "https://json-schema.org/draft/2020-12/schema",
		"type":                 "object",
		"properties":           props,
		"required":             required,
		"additionalProperties": false,
	}
}

// Int reads an integer setting (as validated by Schema).
func Int(m map[string]any, k string) int {
	switch v := m[k].(type) {
	case int:
		return v
	case float64:
		return int(v)
	}
	return 0
}

// Float reads a number setting.
func Float(m map[string]any, k string) float64 {
	switch v := m[k].(type) {
	case int:
		return float64(v)
	case float64:
		return v
	}
	return 0
}

// Bool reads a boolean setting.
func Bool(m map[string]any, k string) bool { b, _ := m[k].(bool); return b }

// Str reads a string setting.
func Str(m map[string]any, k string) string { s, _ := m[k].(string); return s }
