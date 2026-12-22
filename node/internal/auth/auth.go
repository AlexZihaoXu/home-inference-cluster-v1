// Package auth checks bearer keys and source addresses.
//
// Keys are stored only as SHA-256 hashes. Every stored hash is compared in constant time, and the loop never stops
// early, so timing does not tell which key (if any) was close.
package auth

import (
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"net/netip"
	"strings"
)

// Role of a key. Admin keys may also call inference endpoints; inference keys never reach admin endpoints.
type Role int

const (
	RoleNone Role = iota
	RoleInference
	RoleAdmin
)

func (r Role) String() string {
	switch r {
	case RoleInference:
		return "inference"
	case RoleAdmin:
		return "admin"
	}
	return "none"
}

// ParseRole turns the configuration text into a Role.
func ParseRole(s string) Role {
	switch s {
	case "inference":
		return RoleInference
	case "admin":
		return RoleAdmin
	}
	return RoleNone
}

// Allows reports whether a key with role r may call an endpoint that needs role need.
func (r Role) Allows(need Role) bool { return r >= need && r != RoleNone }

// Key is one accepted key.
type Key struct {
	Name string
	Role Role
	// Web: may use the web proxy. A separate permission, never implied by the role.
	Web  bool
	hash [32]byte
}

// MinKeyLength is the shortest key accepted, also for keys the user picks.
const MinKeyLength = 32

// Prefixes of generated keys.
const (
	PrefixInference = "nk_inf_"
	PrefixAdmin     = "nk_adm_"
	PrefixWeb       = "nk_web_" // an inference-role key made for the web proxy
)

// Generate makes a new random key: the prefix and 32 random bytes in base64url.
func Generate(role Role) (string, error) {
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	p := PrefixInference
	if role == RoleAdmin {
		p = PrefixAdmin
	}
	return p + base64.RawURLEncoding.EncodeToString(b), nil
}

// GenerateWeb makes a new random key for the web proxy (prefix nk_web_). Give it role inference and the web
// permission in the config.
func GenerateWeb() (string, error) {
	k, err := Generate(RoleInference)
	if err != nil {
		return "", err
	}
	return PrefixWeb + strings.TrimPrefix(k, PrefixInference), nil
}

// Hash returns the hex SHA-256 of a key, as stored in the configuration.
func Hash(key string) string {
	h := sha256.Sum256([]byte(key))
	return hex.EncodeToString(h[:])
}

// CheckChosenKey tells whether a key picked by the user is acceptable.
func CheckChosenKey(key string) error {
	if len(key) < MinKeyLength {
		return errors.New("key must be at least 32 characters")
	}
	for _, c := range key {
		if c <= ' ' || c > '~' {
			return errors.New("key must be printable ASCII without spaces")
		}
	}
	return nil
}

// Authenticator holds the accepted keys and source ranges.
type Authenticator struct {
	keys    []Key
	sources []netip.Prefix
}

// New builds an Authenticator. hashes are hex SHA-256 strings; web (may be nil) marks keys with the web
// permission.
func New(names []string, roles []Role, hashes []string, web []bool, sources []netip.Prefix) (*Authenticator, error) {
	a := &Authenticator{sources: sources}
	for i := range hashes {
		b, err := hex.DecodeString(hashes[i])
		if err != nil || len(b) != 32 {
			return nil, errors.New("bad key hash for " + names[i])
		}
		k := Key{Name: names[i], Role: roles[i], Web: i < len(web) && web[i]}
		copy(k.hash[:], b)
		a.keys = append(a.keys, k)
	}
	return a, nil
}

// Bearer extracts the token from an Authorization header value ("Bearer <key>").
func Bearer(header string) (string, bool) {
	const p = "bearer "
	if len(header) <= len(p) || !strings.EqualFold(header[:len(p)], p) {
		return "", false
	}
	tok := strings.TrimSpace(header[len(p):])
	return tok, tok != ""
}

// Check returns the key that matches token, or ok=false.
func (a *Authenticator) Check(token string) (Key, bool) {
	sum := sha256.Sum256([]byte(token))
	var found Key
	match := 0
	for _, k := range a.keys {
		eq := subtle.ConstantTimeCompare(sum[:], k.hash[:])
		if eq == 1 && match == 0 {
			found = k
		}
		match |= eq
	}
	return found, match == 1
}

// SourceAllowed reports whether addr may connect. An empty list allows every source.
func (a *Authenticator) SourceAllowed(addr netip.Addr) bool {
	if len(a.sources) == 0 {
		return true
	}
	addr = addr.Unmap()
	for _, p := range a.sources {
		if p.Contains(addr) {
			return true
		}
	}
	return false
}
