package server

import (
	"bufio"
	"encoding/json"
	"os"
	"path/filepath"
	"sync"
	"time"
)

// AuditEntry records one admin change.
type AuditEntry struct {
	Time      time.Time `json:"time"`
	RequestID string    `json:"request_id"`
	Actor     string    `json:"actor"`  // key name from the config, never the key
	Source    string    `json:"source"` // client address
	Action    string    `json:"action"`
	Old       any       `json:"old,omitempty"`
	New       any       `json:"new,omitempty"`
	Result    string    `json:"result"`
}

// Audit appends entries to audit.jsonl and keeps the last ones in memory.
type Audit struct {
	mu      sync.Mutex
	path    string
	entries []AuditEntry
}

const auditKeep = 1000

// OpenAudit loads the existing log.
func OpenAudit(dir string) (*Audit, error) {
	a := &Audit{path: filepath.Join(dir, "audit.jsonl")}
	f, err := os.Open(a.path)
	if err == nil {
		sc := bufio.NewScanner(f)
		sc.Buffer(make([]byte, 64<<10), 4<<20)
		for sc.Scan() {
			var e AuditEntry
			if json.Unmarshal(sc.Bytes(), &e) == nil {
				a.entries = append(a.entries, e)
				if len(a.entries) > auditKeep {
					a.entries = a.entries[1:]
				}
			}
		}
		f.Close()
	} else if !os.IsNotExist(err) {
		return nil, err
	}
	return a, nil
}

// Add records an entry.
func (a *Audit) Add(e AuditEntry) error {
	e.Time = time.Now().UTC()
	line, err := json.Marshal(e)
	if err != nil {
		return err
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	a.entries = append(a.entries, e)
	if len(a.entries) > auditKeep {
		a.entries = a.entries[1:]
	}
	f, err := os.OpenFile(a.path, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	defer f.Close()
	_, err = f.Write(append(line, '\n'))
	return err
}

// Last returns up to n entries, newest last.
func (a *Audit) Last(n int) []AuditEntry {
	a.mu.Lock()
	defer a.mu.Unlock()
	if n > len(a.entries) {
		n = len(a.entries)
	}
	return append([]AuditEntry{}, a.entries[len(a.entries)-n:]...)
}
