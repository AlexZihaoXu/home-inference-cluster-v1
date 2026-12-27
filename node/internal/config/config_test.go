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

func TestEngineFolders(t *testing.T) {
	for _, c := range []struct {
		adapter, ckpt, draft string
		wrong                string
	}{
		{"strata", "auto", "", ""}, {"pyroclast", "", "/head", ""}, {"pyroclast", "", "", ""},
		{"strata", "", "/head", "draft_dir"}, {"pyroclast", "auto", "", "ckpt_dir"}, {"pyroclast", "", "head", "draft_dir"}, {"other", "", "", "adapter"},
	} {
		cfg := Defaults()
		cfg.Engine.Adapter, cfg.Engine.CkptDir, cfg.Engine.DraftDir = c.adapter, c.ckpt, c.draft
		err := cfg.Check() // other parts are missing, which it says as well
		if c.wrong != "" && (err == nil || !strings.Contains(err.Error(), "engine."+c.wrong)) {
			t.Errorf("%+v: %v", c, err)
		}
		if c.wrong == "" && err != nil && (strings.Contains(err.Error(), "engine.adapter") || strings.Contains(err.Error(), "_dir")) {
			t.Errorf("%+v: %v", c, err)
		}
	}
}
