// Package logbuf keeps the last lines of a log in memory and lets readers follow new ones.
package logbuf

import (
	"bytes"
	"sync"
	"time"
)

// Line is one log line.
type Line struct {
	Seq    uint64    `json:"seq"`
	Time   time.Time `json:"time"`
	Source string    `json:"source"`
	Text   string    `json:"text"`
}

// Buffer is a ring of lines. Writes never block on readers: a slow follower misses lines instead.
type Buffer struct {
	mu    sync.Mutex
	lines []Line
	next  int
	full  bool
	seq   uint64
	subs  map[chan Line]struct{}
}

// MaxLineBytes caps one line; longer lines are cut.
const MaxLineBytes = 8192

// New makes a buffer for n lines.
func New(n int) *Buffer {
	return &Buffer{lines: make([]Line, n), subs: map[chan Line]struct{}{}}
}

// Add appends one line.
func (b *Buffer) Add(source, text string) {
	if len(text) > MaxLineBytes {
		text = text[:MaxLineBytes] + "…"
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	b.seq++
	l := Line{Seq: b.seq, Time: time.Now().UTC(), Source: source, Text: text}
	b.lines[b.next] = l
	b.next = (b.next + 1) % len(b.lines)
	if b.next == 0 {
		b.full = true
	}
	for c := range b.subs {
		select {
		case c <- l:
		default:
		}
	}
}

// Tail returns up to n of the newest lines from source ("" for all), oldest first.
func (b *Buffer) Tail(n int, source string) []Line {
	b.mu.Lock()
	defer b.mu.Unlock()
	var all []Line
	if b.full {
		all = append(all, b.lines[b.next:]...)
	}
	all = append(all, b.lines[:b.next]...)
	out := make([]Line, 0, n)
	for i := len(all) - 1; i >= 0 && len(out) < n; i-- {
		if source == "" || all[i].Source == source {
			out = append(out, all[i])
		}
	}
	for i, j := 0, len(out)-1; i < j; i, j = i+1, j-1 {
		out[i], out[j] = out[j], out[i]
	}
	return out
}

// Subscribe returns a channel of new lines and a function to stop.
func (b *Buffer) Subscribe() (<-chan Line, func()) {
	c := make(chan Line, 256)
	b.mu.Lock()
	b.subs[c] = struct{}{}
	b.mu.Unlock()
	return c, func() {
		b.mu.Lock()
		delete(b.subs, c)
		b.mu.Unlock()
	}
}

// Writer returns an io.Writer that adds each written line under source.
func (b *Buffer) Writer(source string) *Writer { return &Writer{b: b, source: source} }

// Writer splits written bytes into lines.
type Writer struct {
	mu      sync.Mutex
	b       *Buffer
	source  string
	pending []byte
}

func (w *Writer) Write(p []byte) (int, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.pending = append(w.pending, p...)
	for {
		i := bytes.IndexByte(w.pending, '\n')
		if i < 0 {
			break
		}
		w.b.Add(w.source, string(bytes.TrimRight(w.pending[:i], "\r")))
		w.pending = w.pending[i+1:]
	}
	if len(w.pending) > MaxLineBytes {
		w.b.Add(w.source, string(w.pending))
		w.pending = w.pending[:0]
	}
	return len(p), nil
}
