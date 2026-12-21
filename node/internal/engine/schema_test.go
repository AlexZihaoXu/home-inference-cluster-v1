package engine

import "testing"

var testSchema = Schema{
	{Name: "ctx", Type: "integer", Min: 4096, Max: 1048576, Default: 307200},
	{Name: "kv", Type: "string", Enum: []string{"bf16", "q8_0"}, Default: "q8_0"},
	{Name: "bits", Type: "integer", IntEnum: []int{6, 8}, Default: 6},
	{Name: "reserve", Type: "number", Min: 0, Max: 16, Default: 1.0},
	{Name: "on", Type: "boolean", Default: true},
	{Name: "plan", Type: "string", Pattern: `^$|^[0-9]{1,2}:[0-9]{1,3}(,[0-9]{1,2}:[0-9]{1,3})*$`, MaxLen: 64, Default: ""},
}

func TestSchemaValidate(t *testing.T) {
	good := map[string]any{"ctx": 8192.0, "kv": "bf16", "bits": 8.0, "reserve": 0.5, "on": false, "plan": "4:45,5:60"}
	out, errs := testSchema.Validate(good, false)
	if len(errs) > 0 || out["ctx"] != 8192 || out["bits"] != 8 {
		t.Fatalf("good settings: %v %v", out, errs)
	}
	bad := map[string]any{"ctx": 1.5, "kv": "q2", "bits": 7.0, "reserve": 99.0, "on": "yes", "plan": "--rm -rf", "extra": 1.0}
	_, errs = testSchema.Validate(bad, false)
	fields := map[string]bool{}
	for _, e := range errs {
		fields[e.Field] = true
	}
	for _, f := range []string{"ctx", "kv", "bits", "reserve", "on", "plan", "extra"} {
		if !fields[f] {
			t.Errorf("%s should be rejected: %v", f, errs)
		}
	}
	_, errs = testSchema.Validate(map[string]any{"ctx": 8192.0}, false)
	if len(errs) != 5 {
		t.Fatalf("missing fields must be reported when not filling: %v", errs)
	}
	out, errs = testSchema.Validate(map[string]any{"ctx": 8192.0}, true)
	if len(errs) != 0 || out["kv"] != "q8_0" {
		t.Fatalf("fill: %v %v", out, errs)
	}
	js := testSchema.JSONSchema()
	if js["additionalProperties"] != false || len(js["required"].([]string)) != 6 {
		t.Fatalf("json schema: %v", js)
	}
}
