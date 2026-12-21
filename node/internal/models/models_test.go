package models

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestValidID(t *testing.T) {
	good := []string{"qwen-3-8-flash-next_iq4_xxs", "nemochonk-nano-95b-a7b_mxfp4", "a", "m1", "llama.3.1-8b", strings.Repeat("a", 64)}
	bad := []string{"", "Qwen", "-lead", "trail-", "_x", "x.", "has space", "slash/no", strings.Repeat("a", 65), "ünï", "a\n"}
	for _, s := range good {
		if !ValidID(s) {
			t.Errorf("%q should be valid", s)
		}
	}
	for _, s := range bad {
		if ValidID(s) {
			t.Errorf("%q should be invalid", s)
		}
	}
}

func TestShardsAndFingerprint(t *testing.T) {
	dir := t.TempDir()
	a := filepath.Join(dir, "M-00001-of-00002.gguf")
	b := filepath.Join(dir, "M-00002-of-00002.gguf")
	os.WriteFile(a, []byte("one"), 0o600)
	os.WriteFile(b, []byte("two"), 0o600)
	s := Shards(a)
	if len(s) != 2 || s[1] != b {
		t.Fatalf("shards: %v", s)
	}
	f1, err := FileFingerprint(s)
	if err != nil {
		t.Fatal(err)
	}
	os.WriteFile(b, []byte("TWO"), 0o600)
	f2, _ := FileFingerprint(s)
	if f1 == f2 {
		t.Fatal("fingerprint must change when a shard changes")
	}
	if Fingerprint(f1, "strata", "kv=q8_0") == Fingerprint(f1, "strata", "kv=bf16") {
		t.Fatal("fingerprint must change with numerics")
	}
}

func TestWeightsFingerprintCountsProjector(t *testing.T) {
	dir := t.TempDir()
	w, p := filepath.Join(dir, "m.gguf"), filepath.Join(dir, "mmproj.gguf")
	os.WriteFile(w, []byte("weights"), 0o600)
	os.WriteFile(p, []byte("projector"), 0o600)
	plain, _ := FileFingerprint([]string{w})
	m := &Model{Weights: w}
	if f, _ := m.WeightsFingerprint(); f != plain {
		t.Fatal("without a projector the fingerprint must be the weights' own")
	}
	m.Mmproj = p
	f1, err := m.WeightsFingerprint()
	if err != nil || f1 == plain {
		t.Fatalf("the projector must count: %v", err)
	}
	os.WriteFile(p, []byte("PROJECTOR"), 0o600)
	if f2, _ := m.WeightsFingerprint(); f2 == f1 {
		t.Fatal("a changed projector must change the fingerprint")
	}
	m.Mmproj = filepath.Join(dir, "missing.gguf")
	if _, err := m.WeightsFingerprint(); err == nil {
		t.Fatal("a missing projector must be an error")
	}
}
