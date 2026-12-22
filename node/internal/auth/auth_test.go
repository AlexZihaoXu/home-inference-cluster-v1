package auth

import (
	"net/netip"
	"strings"
	"testing"
)

func TestKeys(t *testing.T) {
	inf, _ := Generate(RoleInference)
	adm, _ := Generate(RoleAdmin)
	if !strings.HasPrefix(inf, PrefixInference) || !strings.HasPrefix(adm, PrefixAdmin) || len(inf) != len(PrefixInference)+43 {
		t.Fatalf("key format: %q %q", inf, adm)
	}
	a, err := New([]string{"i", "a"}, []Role{RoleInference, RoleAdmin}, []string{Hash(inf), Hash(adm)}, []bool{true, false}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if k, ok := a.Check(inf); !ok || k.Role != RoleInference || k.Name != "i" {
		t.Fatal("inference key")
	}
	if k, _ := a.Check(inf); !k.Web {
		t.Fatal("web permission")
	}
	if w, _ := GenerateWeb(); !strings.HasPrefix(w, PrefixWeb) || len(w) != len(PrefixWeb)+43 {
		t.Fatalf("web key format: %q", w)
	}
	if k, ok := a.Check(adm); !ok || k.Role != RoleAdmin || k.Web {
		t.Fatal("admin key")
	}
	if _, ok := a.Check(inf + "x"); ok {
		t.Fatal("wrong key accepted")
	}
	if RoleInference.Allows(RoleAdmin) || !RoleAdmin.Allows(RoleInference) || RoleNone.Allows(RoleNone) {
		t.Fatal("roles")
	}
}

func TestBearer(t *testing.T) {
	if k, ok := Bearer("Bearer abc"); !ok || k != "abc" {
		t.Fatal("bearer")
	}
	if k, ok := Bearer("bearer  abc "); !ok || k != "abc" {
		t.Fatal("case and spaces")
	}
	for _, h := range []string{"", "Basic abc", "Bearer ", "Bearerabc"} {
		if _, ok := Bearer(h); ok {
			t.Errorf("%q accepted", h)
		}
	}
}

func TestSources(t *testing.T) {
	a, _ := New(nil, nil, nil, nil, []netip.Prefix{netip.MustParsePrefix("203.0.113.0/24")})
	if !a.SourceAllowed(netip.MustParseAddr("203.0.113.7")) || a.SourceAllowed(netip.MustParseAddr("192.168.1.2")) {
		t.Fatal("prefix check")
	}
	if !a.SourceAllowed(netip.MustParseAddr("::ffff:203.0.113.7")) {
		t.Fatal("mapped IPv4")
	}
	open, _ := New(nil, nil, nil, nil, nil)
	if !open.SourceAllowed(netip.MustParseAddr("8.8.8.8")) {
		t.Fatal("empty list allows all")
	}
}

func TestChosenKey(t *testing.T) {
	if CheckChosenKey("short") == nil || CheckChosenKey(strings.Repeat("a", 31)+" ") == nil {
		t.Fatal("weak keys accepted")
	}
	if CheckChosenKey(strings.Repeat("Ab1-", 8)) != nil {
		t.Fatal("good key refused")
	}
}
