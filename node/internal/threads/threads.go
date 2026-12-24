// Package threads remembers conversations, so that a request can name what the node already has instead of sending it
// again (docs/node-api.md, "Sending only what's new").
//
// In memory only, for a while: nothing here is written to disk or logged, and it's gone with the process. Messages are
// kept as the bytes they came as, in a tree: what conversations have in common is there once.
package threads

import (
	"container/list"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"runtime/debug"
	"sync"
	"time"
)

// Name of a conversation: a hash over its messages, each building on the one before. The web server and other callers
// compute the same (web/server/test/thread-cases.json has examples that all test suites read).
type Name [sha256.Size]byte

// Start is the name of a conversation without messages.
var Start = Name(sha256.Sum256([]byte("inference-thread-v1")))

// Next is the name after one more message. raw is the message's JSON, byte for byte as it was sent.
func Next(before Name, raw []byte) Name {
	h := sha256.New()
	h.Write(before[:])
	h.Write(raw)
	return Name(h.Sum(nil))
}

func (n Name) String() string { return hex.EncodeToString(n[:]) }

// ParseName reads 64 lower-case hex digits.
func ParseName(s string) (n Name, ok bool) {
	b, err := hex.DecodeString(s)
	if err != nil || len(b) != len(n) || hex.EncodeToString(b) != s {
		return n, false
	}
	return Name(b), true
}

var (
	// ErrUnknown: no such conversation in this scope. It was never here, its time is over, or it had to make room.
	ErrUnknown = errors.New("unknown conversation")
	// ErrTooLarge: with what is remembered, the conversation is larger than a request may be.
	ErrTooLarge = errors.New("conversation too large")
)

// Message is one message as it was sent.
type Message struct {
	Raw   json.RawMessage
	Image bool // it has a picture
}

// overhead is about what a message takes besides its bytes (its entry, its place in the map), and so does a tip.
const overhead = 320

type message struct {
	Message
	name   Name
	before *message // nil: it's the first
	refs   int      // messages after it, a tip, and whoever holds it for a moment
	tip    *list.Element
}

// tip is where a request's conversation ended.
type tip struct {
	at    *message
	used  time.Time
	users int                 // requests that are still running
	whose map[string]struct{} // the conversations that ended here, "": one without a name
}

// ownerSize is about what one of them takes.
const ownerSize = 160

type scope struct {
	messages map[Name]*message
	tips     *list.List // the last used in front
	size     int64
}

// Store holds the conversations of all scopes. Its limits must not change once it's used.
type Store struct {
	Max int64         // bytes in all, with the overhead; 0 = remember nothing
	TTL time.Duration // since the last use
	// Short tells whether the machine is short of memory: then everything is dropped and nothing new is kept.
	Short func() bool
	Now   func() time.Time // for tests

	mu     sync.Mutex
	scopes map[string]*scope
	size   int64
	freed  int64 // since memory was last given back to the system
}

// Conversation is all of a request's messages, those from before included.
type Conversation struct {
	Messages []json.RawMessage
	Images   bool
	// Name is set when the conversation is remembered: a later request may go on from here.
	Name *Name
	// Done says that the request is over. The time a conversation is kept counts from there.
	Done func()
}

func (s *Store) now() time.Time {
	if s.Now != nil {
		return s.Now()
	}
	return time.Now()
}

// Open puts a request's conversation together: the messages after base (nil: from the start), and remembers it if there
// is room. maxBytes limits the whole. A base that isn't there is ErrUnknown, and nothing is changed. keep
// is the caller's name for the conversation (see Forget), or "".
func (s *Store) Open(in string, base *Name, added []Message, maxBytes int64, keep string) (*Conversation, error) {
	// Hashing takes the longest: outside the lock.
	names := make([]Name, len(added))
	last := Start
	if base != nil {
		last = *base
	}
	for i, m := range added {
		last = Next(last, m.Raw)
		names[i] = last
	}
	short := s.Max > 0 && s.Short != nil && s.Short()

	s.mu.Lock()
	defer s.mu.Unlock()
	s.expire()
	sc := s.scopes[in]
	c := &Conversation{Done: func() {}}
	var at *message
	if base != nil {
		if sc != nil {
			at = sc.messages[*base]
		}
		if at == nil {
			return nil, ErrUnknown
		}
	}
	for m := at; m != nil; m = m.before {
		c.Messages = append(c.Messages, m.Raw)
		c.Images = c.Images || m.Image
	}
	for i, j := 0, len(c.Messages)-1; i < j; i, j = i+1, j-1 {
		c.Messages[i], c.Messages[j] = c.Messages[j], c.Messages[i]
	}
	for _, m := range added {
		c.Messages = append(c.Messages, m.Raw)
		c.Images = c.Images || m.Image
	}
	var whole int64
	for _, raw := range c.Messages {
		whole += int64(len(raw)) + 1
	}
	if whole > maxBytes {
		return nil, ErrTooLarge
	}
	if short {
		s.clear()
	}
	if short || len(c.Messages) == 0 || whole+int64(len(c.Messages)+1)*overhead > s.Max {
		return c, nil
	}

	// What is there already, from an earlier request or another branch.
	if sc == nil {
		sc = &scope{messages: map[Name]*message{}, tips: list.New()}
		if s.scopes == nil {
			s.scopes = map[string]*scope{}
		}
		s.scopes[in] = sc
	}
	for len(added) > 0 {
		m := sc.messages[names[0]]
		if m == nil {
			break
		}
		at, added, names = m, added[1:], names[1:]
	}
	need := int64(overhead + ownerSize) // for the tip
	for _, m := range added {
		need += int64(len(m.Raw)) + overhead
	}
	if at != nil {
		at.refs++ // it stays while room is made
	}
	ok := s.makeRoom(sc, need)
	if at != nil {
		at.refs--
	}
	if !ok {
		s.tidy(in, sc, at)
		return c, nil
	}
	for i, m := range added {
		next := &message{Message: m, name: names[i], before: at}
		if at != nil {
			at.refs++
		}
		sc.messages[next.name] = next
		s.grow(sc, int64(len(m.Raw))+overhead)
		at = next
	}
	if at.tip == nil {
		at.tip = sc.tips.PushFront(&tip{at: at, whose: map[string]struct{}{}})
		at.refs++
		s.grow(sc, overhead)
	}
	if whose := at.tip.Value.(*tip).whose; !has(whose, keep) {
		whose[keep] = struct{}{}
		s.grow(sc, ownerSize)
	}
	name := at.name
	c.Name, c.Done = &name, s.hold(in, sc, at.tip)
	return c, nil
}

// Hold keeps a conversation while a request runs that belongs to it but brings no messages. Unknown ones are no error.
func (s *Store) Hold(in string, name Name) (done func()) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.expire()
	if sc := s.scopes[in]; sc != nil {
		if m := sc.messages[name]; m != nil && m.tip != nil {
			return s.hold(in, sc, m.tip)
		}
	}
	return func() {}
}

func (s *Store) hold(in string, sc *scope, e *list.Element) (done func()) {
	t := e.Value.(*tip)
	use := func() {
		t.used = s.now()
		if t.at.tip == e { // it may have had to make room
			sc.tips.MoveToFront(e)
		}
	}
	t.users++
	use()
	return sync.OnceFunc(func() {
		s.mu.Lock()
		defer s.mu.Unlock()
		t.users--
		use()
	})
}

func (s *Store) grow(sc *scope, n int64) {
	sc.size += n
	s.size += n
	if n < 0 {
		s.freed -= n
	}
}

// drop forgets a conversation: its messages that no other one has.
func (s *Store) drop(in string, sc *scope, e *list.Element) {
	t := e.Value.(*tip)
	m := t.at
	sc.tips.Remove(e)
	m.tip = nil
	m.refs--
	s.grow(sc, -overhead-int64(len(t.whose))*ownerSize)
	s.tidy(in, sc, m)
}

func has(set map[string]struct{}, k string) bool { _, ok := set[k]; return ok }

// Forget drops what only the conversation with this name has. What others go on from too, such as a system message that all
// of a person's conversations begin with, stays until the last of them is forgotten, or its time is over.
func (s *Store) Forget(keep string) {
	if keep == "" {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	for in, sc := range s.scopes {
		for e := sc.tips.Front(); e != nil; {
			next, t := e.Next(), e.Value.(*tip)
			if has(t.whose, keep) {
				if len(t.whose) == 1 {
					s.drop(in, sc, e)
				} else {
					delete(t.whose, keep)
					s.grow(sc, -ownerSize)
				}
				s.freed = max(s.freed, giveBackAt) // the next Sweep gives the memory back
			}
			e = next
		}
	}
}

// tidy removes m, and what is before it, if nothing needs it any more; and the scope when it's empty.
func (s *Store) tidy(in string, sc *scope, m *message) {
	for m != nil && m.refs == 0 {
		delete(sc.messages, m.name)
		s.grow(sc, -int64(len(m.Raw))-overhead)
		if m = m.before; m != nil {
			m.refs--
		}
	}
	if len(sc.messages) == 0 && s.scopes[in] == sc {
		delete(s.scopes, in)
	}
}

// makeRoom drops conversations until need more bytes fit for sc. The scope that takes the most loses first, its oldest
// first: whoever has a lot doesn't push out those who have little.
func (s *Store) makeRoom(sc *scope, need int64) bool {
	for s.size+need > s.Max {
		var most int64 = -1
		var name string
		var from *scope
		for in, o := range s.scopes {
			size := o.size
			if o == sc {
				size += need
			}
			if o.tips.Len() > 0 && size > most {
				most, name, from = size, in, o
			}
		}
		if from == nil {
			return false
		}
		s.drop(name, from, from.tips.Back())
		if from == sc {
			s.scopes[name] = sc // it's about to be filled again
		}
	}
	return true
}

// expire drops what wasn't used for TTL. Those that a request still needs begin anew.
func (s *Store) expire() {
	now := s.now()
	for in, sc := range s.scopes {
		for e := sc.tips.Back(); e != nil; e = sc.tips.Back() {
			t := e.Value.(*tip)
			if now.Sub(t.used) < s.TTL {
				break
			}
			if t.users > 0 {
				t.used = now
				sc.tips.MoveToFront(e)
				continue
			}
			s.drop(in, sc, e)
		}
	}
}

func (s *Store) clear() {
	for in, sc := range s.scopes {
		for e := sc.tips.Back(); e != nil; e = sc.tips.Back() {
			s.drop(in, sc, e)
		}
	}
}

// giveBackAt: from so many freed bytes on, the memory is given back to the system at once.
const giveBackAt = 16 << 20

// Sweep drops what is too old, or everything when the machine is short of memory.
func (s *Store) Sweep() {
	short := s.Short != nil && s.Short()
	s.mu.Lock()
	s.expire()
	if short {
		s.clear()
	}
	give := s.freed >= giveBackAt
	if give {
		s.freed = 0
	}
	s.mu.Unlock()
	if give {
		debug.FreeOSMemory()
	}
}

// Run sweeps now and again until stop is closed.
func (s *Store) Run(stop <-chan struct{}) {
	if s.Max <= 0 {
		return
	}
	t := time.NewTicker(10 * time.Second)
	defer t.Stop()
	for {
		select {
		case <-stop:
			return
		case <-t.C:
			s.Sweep()
		}
	}
}

// Stats are numbers only.
type Stats struct {
	Enabled       bool  `json:"enabled"`
	Bytes         int64 `json:"bytes"`
	MaxBytes      int64 `json:"max_bytes"`
	TTLSeconds    int   `json:"ttl_s"`
	Conversations int   `json:"conversations"`
	Messages      int   `json:"messages"`
}

// Stats says how much is remembered.
func (s *Store) Stats() Stats {
	s.mu.Lock()
	defer s.mu.Unlock()
	st := Stats{Enabled: s.Max > 0, Bytes: s.size, MaxBytes: s.Max, TTLSeconds: int(s.TTL.Seconds())}
	for _, sc := range s.scopes {
		st.Conversations += sc.tips.Len()
		st.Messages += len(sc.messages)
	}
	return st
}
