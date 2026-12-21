package config

import (
	"strings"
	"testing"
)

func TestMmprojAndImagesFlag(t *testing.T) {
	yes, no := true, false
	cases := []struct {
		mmproj string
		images *bool
		errHas string
	}{
		{"", nil, ""},
		{"/m/mmproj.gguf", nil, ""},
		{"/m/mmproj.gguf", &yes, ""},
		{"", &no, ""},
		{"mmproj.gguf", nil, "mmproj: must be an absolute path"},
		{"", &yes, "true needs mmproj"},
		{"/m/mmproj.gguf", &no, "remove capabilities.images"},
	}
	for i, c := range cases {
		cfg := Defaults()
		cfg.Keys = []KeyConfig{{Name: "k", Role: "admin", SHA256: strings.Repeat("ab", 32)}}
		cfg.Engine.Binary = "/bin/engine"
		cfg.Models = []ModelConfig{{ID: "m", Weights: "/m/w.gguf", Mmproj: c.mmproj, Capabilities: Capabilities{Images: c.images}}}
		err := cfg.Check()
		if (c.errHas == "") != (err == nil) || (err != nil && !strings.Contains(err.Error(), c.errHas)) {
			t.Errorf("case %d: %v", i, err)
		}
	}
}
