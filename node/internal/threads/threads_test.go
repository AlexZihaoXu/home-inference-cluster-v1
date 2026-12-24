package threads

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

// The web server's tests and those of the example client read the same file.
func TestNames(t *testing.T) {
	data, err := os.ReadFile(filepath.Join("..", "..", "..", "web", "server", "test", "thread-cases.json"))
	if err != nil {
		t.Fatal(err)
	}
	var doc struct {
		Start string
		Cases []struct {
			About, Messages string
			Names           []string
		}
	}
	if err := json.Unmarshal(data, &doc); err != nil || len(doc.Cases) < 5 {
		t.Fatal(err, len(doc.Cases))
	}
	if Start.String() != doc.Start {
		t.Fatalf("start: %s", Start)
	}
	for _, c := range doc.Cases {
		// The way the node takes a request apart.
		var body struct{ Messages json.RawMessage }
		if err := json.Unmarshal([]byte(`{"messages": `+c.Messages+` }`), &body); err != nil {
			t.Fatal(c.About, err)
		}
		var list []json.RawMessage
		if err := json.Unmarshal(body.Messages, &list); err != nil || len(list) != len(c.Names) {
			t.Fatal(c.About, err, len(list))
		}
		n := Start
		for i, raw := range list {
			if n = Next(n, raw); n.String() != c.Names[i] {
				t.Errorf("%s, message %d: %s, want %s", c.About, i, n, c.Names[i])
			}
		}
	}
}

func TestParseName(t *testing.T) {
	if n, ok := ParseName(Start.String()); !ok || n != Start {
		t.Fatal(n, ok)
	}
	for _, s := range []string{"", "ab", strings.ToUpper(Start.String()), Start.String() + "00", strings.Repeat("g", 64)} {
		if _, ok := ParseName(s); ok {
			t.Errorf("%q is no name", s)
		}
	}
}

type clock struct{ now time.Time }

func store(max int64) (*Store, *clock) {
	c := &clock{time.Unix(1000, 0)}
	return &Store{Max: max, TTL: 10 * time.Minute, Now: func() time.Time { return c.now }}, c
}

func msgs(texts ...string) (out []Message) {
	for _, s := range texts {
		out = append(out, Message{Raw: json.RawMessage(s)})
	}
	return
}

func text(c *Conversation) string {
	var s []string
	for _, m := range c.Messages {
		s = append(s, string(m))
	}
	return strings.Join(s, " ")
}

const big = 1 << 30

// open fails the test when it doesn't work, or isn't remembered.
func open(t *testing.T, s *Store, in string, base *Name, texts ...string) *Conversation {
	t.Helper()
	c, err := s.Open(in, base, msgs(texts...), big, "")
	if err != nil || c.Name == nil {
		t.Fatalf("%v %v: %v", in, texts, err)
	}
	c.Done()
	return c
}

func TestGoingOnEditingBranching(t *testing.T) {
	s, _ := store(big)
	one := open(t, s, "a", nil, "sys", "q1")
	two := open(t, s, "a", one.Name, "a1", "q2")
	if text(two) != "sys q1 a1 q2" {
		t.Fatal(text(two))
	}
	// Written anew: nothing is added.
	if again := open(t, s, "a", two.Name); text(again) != text(two) || *again.Name != *two.Name {
		t.Fatal(text(again))
	}
	// Another branch, from any message before, not only where a request ended.
	mid := Next(*one.Name, []byte("a1"))
	edited := open(t, s, "a", &mid, "q2 edited")
	if text(edited) != "sys q1 a1 q2 edited" || *edited.Name == *two.Name {
		t.Fatal(text(edited))
	}
	// All of it, sent whole: nothing is kept twice.
	before := s.Stats()
	if whole := open(t, s, "a", nil, "sys", "q1", "a1", "q2"); *whole.Name != *two.Name {
		t.Fatal("another name")
	}
	if after := s.Stats(); after != before || after.Messages != 5 || after.Conversations != 3 {
		t.Fatalf("%+v, before %+v", after, before)
	}
	for _, base := range []Name{Start, {}, Next(*one.Name, []byte("x"))} {
		if _, err := s.Open("a", &base, msgs("q"), big, ""); !errors.Is(err, ErrUnknown) {
			t.Fatal(err)
		}
	}
	if after := s.Stats(); after != before {
		t.Fatalf("a refused request changed something: %+v", after)
	}
}

func TestScopesDontSeeEachOther(t *testing.T) {
	s, _ := store(big)
	a := open(t, s, "a", nil, "secret")
	if _, err := s.Open("b", a.Name, msgs("q"), big, ""); !errors.Is(err, ErrUnknown) {
		t.Fatal(err)
	}
	open(t, s, "b", nil, "secret")
	if n := s.Stats().Messages; n != 2 {
		t.Fatal("shared between scopes:", n)
	}
}

func TestTime(t *testing.T) {
	s, c := store(big)
	one := open(t, s, "a", nil, "q1")
	c.now = c.now.Add(6 * time.Minute)
	two := open(t, s, "a", one.Name, "a1", "q2")
	c.now = c.now.Add(6 * time.Minute)
	three := open(t, s, "a", one.Name, "other") // it's part of the second one
	c.now = c.now.Add(6 * time.Minute)
	if _, err := s.Open("a", two.Name, nil, big, ""); !errors.Is(err, ErrUnknown) {
		t.Fatal(err)
	}
	running, err := s.Open("a", three.Name, msgs("long"), big, "")
	if err != nil {
		t.Fatal(err)
	}
	c.now = c.now.Add(time.Hour)
	s.Sweep()
	hold := s.Hold("a", *running.Name) // a part of the same reply
	running.Done()
	running.Done()
	c.now = c.now.Add(time.Hour)
	s.Sweep()
	if text(open(t, s, "a", running.Name)) != "q1 other long" {
		t.Fatal("lost while it was needed")
	}
	hold()
	c.now = c.now.Add(11 * time.Minute)
	s.Sweep()
	if st := s.Stats(); st.Messages != 0 || st.Conversations != 0 || st.Bytes != 0 || len(s.scopes) != 0 {
		t.Fatalf("%+v", st)
	}
	s.Hold("a", *running.Name)()
}

func TestRoom(t *testing.T) {
	const mib = 1 << 20
	pic := func(c string) string { return strings.Repeat(c, mib) }
	s, c := store(10 * mib)
	var first []*Conversation
	for i := range 3 {
		first = append(first, open(t, s, "small", nil, pic(fmt.Sprint(i))))
		c.now = c.now.Add(time.Second)
	}
	var last *Conversation
	for i := range 30 { // someone with a lot pushes out their own
		last = open(t, s, "large", nil, pic(string(rune('a'+i))))
		c.now = c.now.Add(time.Second)
		if st := s.Stats(); st.Bytes > s.Max {
			t.Fatalf("%+v", st)
		}
	}
	for _, f := range first {
		open(t, s, "small", f.Name)
	}
	// The newest are there, also while they grow.
	for i := range 4 {
		last = open(t, s, "large", last.Name, pic(string(rune('A'+i))))
	}
	if len(last.Messages) != 5 {
		t.Fatal(len(last.Messages))
	}
	// Larger than the memory: answered, not remembered, and nobody else loses anything for it.
	before := s.Stats()
	huge, err := s.Open("large", nil, msgs(strings.Repeat("x", 11*mib)), big, "")
	if err != nil || huge.Name != nil || len(huge.Messages) != 1 {
		t.Fatal(err, huge.Name)
	}
	huge.Done()
	if s.Stats() != before {
		t.Fatal("something had to go")
	}
	// One that fits only alone: the conversation it goes on from isn't what makes room.
	for i := range 4 {
		last = open(t, s, "large", last.Name, pic(string(rune('F'+i))))
	}
	if len(last.Messages) != 9 || s.Stats().Bytes > s.Max {
		t.Fatalf("%d %+v", len(last.Messages), s.Stats())
	}
	if _, err := s.Open("large", last.Name, msgs(pic("z")), 9*mib, ""); !errors.Is(err, ErrTooLarge) {
		t.Fatal(err)
	}
}

func TestTinyMessagesCountWithWhatTheyTake(t *testing.T) {
	s, _ := store(1 << 20)
	c := open(t, s, "a", nil, "0")
	for i := range 5000 {
		n, err := s.Open("a", c.Name, msgs(fmt.Sprint(i)), big, "")
		if err != nil {
			t.Fatal(i, err)
		}
		n.Done()
		if n.Name == nil {
			if i < 1000 {
				t.Fatal("full after", i)
			}
			if s.Stats().Bytes > s.Max {
				t.Fatalf("%+v", s.Stats())
			}
			return
		}
		c = n
	}
	t.Fatal("never full")
}

func TestShortOfMemoryAndOff(t *testing.T) {
	s, _ := store(big)
	short := false
	s.Short = func() bool { return short }
	c := open(t, s, "a", nil, "q")
	short = true
	if n, err := s.Open("a", c.Name, msgs("a", "q2"), big, ""); err != nil || n.Name != nil || text(n) != "q a q2" {
		t.Fatal(err)
	}
	if _, err := s.Open("a", c.Name, nil, big, ""); !errors.Is(err, ErrUnknown) || s.Stats().Bytes != 0 {
		t.Fatal(err)
	}
	off, _ := store(0)
	if n, err := off.Open("a", nil, msgs("q"), big, ""); err != nil || n.Name != nil || text(n) != "q" {
		t.Fatal(err)
	}
	if _, err := off.Open("a", c.Name, nil, big, ""); !errors.Is(err, ErrUnknown) {
		t.Fatal(err)
	}
}

// Many at once, with too little room for all: nobody ever gets another conversation than their own.
func TestAtOnce(t *testing.T) {
	s, _ := store(200_000)
	s.Now = nil
	s.TTL = time.Millisecond
	var wg sync.WaitGroup
	for w := range 16 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			in := fmt.Sprint(w % 4)
			var base *Name
			want := ""
			for i := range 400 {
				m := fmt.Sprintf("%d-%d-%s", w%8, i%50, strings.Repeat("x", 500))
				if i%50 == 0 {
					base, want = nil, ""
				}
				c, err := s.Open(in, base, msgs(m), big, "")
				want = strings.TrimSpace(want + " " + m)
				if errors.Is(err, ErrUnknown) {
					c, err = s.Open(in, nil, msgs(strings.Split(want, " ")...), big, "")
				}
				if err != nil || text(c) != want {
					t.Error(err, "another conversation")
					return
				}
				if base = c.Name; base == nil {
					n := Start
					for _, m := range c.Messages {
						n = Next(n, m)
					}
					base = &n
				}
				c.Done()
			}
		}()
	}
	wg.Wait()
	time.Sleep(5 * time.Millisecond)
	s.Sweep()
	if st := s.Stats(); st.Bytes != 0 || st.Messages != 0 {
		t.Fatalf("%+v", st)
	}
}

func TestForget(t *testing.T) {
	s := &Store{Max: big, TTL: time.Minute}
	keepIn := func(keep string, base *Name, texts ...string) *Conversation {
		t.Helper()
		c, err := s.Open("person", base, msgs(texts...), big, keep)
		if err != nil || c.Name == nil {
			t.Fatal(err)
		}
		c.Done()
		return c
	}
	there := func(n *Name) bool {
		c, err := s.Open("person", n, nil, big, "look")
		if err == nil {
			c.Done()
		}
		s.Forget("look")
		return err == nil
	}
	sys := Next(Start, []byte("sys"))
	a := keepIn("a", nil, "sys", "q1")
	a2 := keepIn("a", a.Name, "a1", "q2")
	b := keepIn("b", &sys, "other") // goes on from the message they share: it is b's as well
	c := keepIn("c", a.Name, "a1", "branch")
	s.Forget("nobody")
	s.Forget("a")
	if there(a2.Name) || !there(a.Name) || !there(b.Name) || !there(c.Name) || !there(&sys) {
		t.Fatal("a's own must be gone, and what b and c go on from there")
	}
	s.Forget("c")
	if there(c.Name) || there(a.Name) || !there(&sys) {
		t.Fatal("the last one that had it is forgotten")
	}
	s.Forget("b")
	if st := s.Stats(); st.Bytes != 0 || st.Conversations != 0 || st.Messages != 0 {
		t.Fatal(st)
	}
	// The very same conversation under two names, and once without one.
	keepIn("a", nil, "x", "y")
	n := keepIn("b", nil, "x", "y")
	s.Forget("a")
	if !there(n.Name) {
		t.Fatal("it is b's too")
	}
	keepIn("", nil, "x", "y")
	s.Forget("b")
	if !there(n.Name) {
		t.Fatal("somebody without a name has it")
	}
	s.Forget("")
	if !there(n.Name) {
		t.Fatal("nobody can't be forgotten")
	}
	// While a request of it still runs: gone at once, and its end does no harm.
	r, _ := s.Open("person", nil, msgs("run"), big, "r")
	s.Forget("r")
	if there(r.Name) {
		t.Fatal("still there")
	}
	r.Done()
	s.Now = func() time.Time { return time.Now().Add(time.Hour) }
	s.Sweep()
	if st := s.Stats(); st.Bytes != 0 {
		t.Fatal(st)
	}
}
