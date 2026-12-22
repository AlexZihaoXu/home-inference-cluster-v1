package config

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"sync"
	"time"
)

// SettingsState is the admin-editable engine settings, kept in settings.json next to the config.
//
//   - Active: what the engine runs with (or ran with last).
//   - Pending: saved by an admin, applied at the next start or restart.
//   - LastGood: the last settings the engine started with; used to roll back when new ones fail.
type SettingsState struct {
	Version    int            `json:"version"`
	Active     map[string]any `json:"active"`
	Pending    map[string]any `json:"pending,omitempty"`
	LastGood   map[string]any `json:"last_good,omitempty"`
	LastFailed *FailedRecord  `json:"last_failed,omitempty"`
	UpdatedAt  time.Time      `json:"updated_at"`
}

// FailedRecord remembers settings that did not start, and why.
type FailedRecord struct {
	Settings map[string]any `json:"settings"`
	Error    string         `json:"error"`
	Time     time.Time      `json:"time"`
}

// Store reads and writes the settings state file atomically.
type Store struct {
	mu    sync.Mutex
	path  string
	state SettingsState
}

// OpenStore loads the state file, or starts from the given initial settings when there is none.
func OpenStore(dir string, initial map[string]any) (*Store, error) {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	s := &Store{path: filepath.Join(dir, "settings.json")}
	data, err := os.ReadFile(s.path)
	switch {
	case err == nil:
		if err := json.Unmarshal(data, &s.state); err != nil {
			return nil, errors.New("settings.json: " + err.Error())
		}
	case errors.Is(err, os.ErrNotExist):
		s.state = SettingsState{Version: 1, Active: initial, UpdatedAt: time.Now().UTC()}
		if err := s.saveLocked(); err != nil {
			return nil, err
		}
	default:
		return nil, err
	}
	return s, nil
}

// MemoryStore keeps settings in memory only (a proxy-only node has no engine settings to save).
func MemoryStore(initial map[string]any) *Store {
	return &Store{state: SettingsState{Version: 1, Active: initial, UpdatedAt: time.Now().UTC()}}
}

// Get returns a deep copy of the state.
func (s *Store) Get() SettingsState {
	s.mu.Lock()
	defer s.mu.Unlock()
	return clone(s.state)
}

// Update changes the state under the lock and saves it; the version goes up by one.
func (s *Store) Update(fn func(st *SettingsState) error) (SettingsState, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	next := clone(s.state)
	if err := fn(&next); err != nil {
		return clone(s.state), err
	}
	next.Version = s.state.Version + 1
	next.UpdatedAt = time.Now().UTC()
	old := s.state
	s.state = next
	if err := s.saveLocked(); err != nil {
		s.state = old
		return clone(old), err
	}
	return clone(next), nil
}

func (s *Store) saveLocked() error {
	if s.path == "" {
		return nil
	}
	data, err := json.MarshalIndent(s.state, "", "  ")
	if err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(s.path), ".settings-*.json")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	if err := tmp.Chmod(0o600); err != nil {
		tmp.Close()
		return err
	}
	if _, err := tmp.Write(append(data, '\n')); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Sync(); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	return os.Rename(tmp.Name(), s.path)
}

// Equal reports whether two settings maps hold the same values.
func Equal(a, b map[string]any) bool {
	return reflect.DeepEqual(roundTrip(a), roundTrip(b))
}

func clone(st SettingsState) SettingsState {
	var out SettingsState
	data, _ := json.Marshal(st)
	_ = json.Unmarshal(data, &out)
	return out
}

func roundTrip(m map[string]any) map[string]any {
	if m == nil {
		return nil
	}
	var out map[string]any
	data, _ := json.Marshal(m)
	_ = json.Unmarshal(data, &out)
	return out
}
