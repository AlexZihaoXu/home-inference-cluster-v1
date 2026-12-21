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
