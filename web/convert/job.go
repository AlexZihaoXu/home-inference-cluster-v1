// One job, inside the box: the file is "in" in the folder we are in, the answer goes to standard output at the end.
package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"syscall"
	"time"
	"unicode/utf8"
)

const (
	maxText  = 24 << 20 // of all parts together
	maxParts = 2000
	maxView  = 4
	// After this long, what is there is the answer, and the rest is left out.
	enough = 25 * time.Second

	endedWithWord = 3
)

var began = time.Now()

func tooLong() bool { return time.Since(began) > enough }

// trouble is why a file can't be read, in one word. The web server has the sentences.
type trouble string

func (t trouble) Error() string { return string(t) }

const (
	password trouble = "password"
	broken   trouble = "broken"
	old      trouble = "old"  // doc, xls, ppt, xlsb
	drm      trouble = "drm"  // a copy-protected book
	unknown  trouble = "kind" // nothing this program knows
	large    trouble = "large"
	late     trouble = "late"
	missing  trouble = "missing" // no such page or picture
	unshown  trouble = "unshown" // a page or picture that can't be drawn
)

var words = map[trouble]bool{password: true, broken: true, old: true, drm: true, unknown: true, large: true, late: true, missing: true, unshown: true}

type part struct{ name, text string }

type looks struct {
	Kind  string `json:"kind"` // page, picture
	Count int    `json:"count"`
}

// note is something worth a sentence, with how many of them there are.
type note struct {
	What string `json:"what"`
	N    int    `json:"n,omitempty"`
}

type document struct {
	Kind  string   `json:"kind"` // pdf, word, text, rtf, excel, sheet, powerpoint, slides, book, notebook, mail, zip
	Unit  string   `json:"unit"`
	Names []string `json:"names"`
	Looks *looks   `json:"looks"`
	By    []string `json:"by"` // programs that read it
	Notes []note   `json:"notes"`

	parts []part
	size  int
}

func (d *document) say(what string, n int) {
	for i := range d.Notes {
		if d.Notes[i].What == what {
			d.Notes[i].N += n
			return
		}
	}
	d.Notes = append(d.Notes, note{what, n})
}

// add takes one more part; false when there is no more room.
func (d *document) add(name, text string) bool {
	if len(d.parts) >= maxParts {
		return false
	}
	room := maxText - d.size
	full := len(text) > room
	if full {
		text = text[:lineEnd(text, room)]
		d.say("cut", 0)
	}
	d.parts = append(d.parts, part{cleanName(name), text})
	d.size += len(text)
	return !full
}

func lineEnd(s string, most int) int {
	if i := strings.LastIndexByte(s[:most], '\n'); i > 0 {
		return i
	}
	for most > 0 && !utf8.RuneStart(s[most]) {
		most--
	}
	return most
}

func job(args []string) int {
	w := bufio.NewWriterSize(os.Stdout, 1<<16)
	err := do(w, args)
	if err == nil {
		err = w.Flush()
	}
	if err == nil {
		return 0
	}
	w.Reset(io.Discard)
	why := broken
	errors.As(err, &why)
	os.Stdout.WriteString(string(why))
	return endedWithWord
}

func do(w io.Writer, args []string) error {
	switch args[0] {
	case "probe":
		_, err := io.WriteString(w, probe())
		return err
	case "read":
		d, err := read("in", 0)
		if err != nil {
			return err
		}
		if d.Notes == nil {
			d.Notes = []note{}
		}
		sizes, bodies := []int{}, [][]byte{}
		d.Names = []string{}
		for _, p := range d.parts {
			b := []byte(cleanText(p.text))
			d.Names, sizes, bodies = append(d.Names, p.name), append(sizes, len(b)), append(bodies, b)
		}
		return send(w, d, sizes, bodies)
	case "view":
		area, _ := parseArea(args[1:5])
		var numbers []int
		for _, a := range args[5:] {
			n, _ := strconv.Atoi(a)
			numbers = append(numbers, n)
		}
		pictures, err := view("in", numbers, area)
		if err != nil {
			return err
		}
		sizes := []int{}
		for _, p := range pictures {
			sizes = append(sizes, len(p))
		}
		return send(w, map[string]any{"numbers": numbers}, sizes, pictures)
	}
	return unknown
}

func send(w io.Writer, facts any, sizes []int, bodies [][]byte) error {
	if err := json.NewEncoder(w).Encode(map[string]any{"facts": facts, "sizes": sizes}); err != nil {
		return err
	}
	for _, b := range bodies {
		if _, err := w.Write(b); err != nil {
			return err
		}
	}
	return nil
}

// read finds out what a file is and reads it. Depth 1: a file out of a zip.
func read(path string, depth int) (*document, error) {
	k, z, err := kindOf(path)
	if err != nil {
		return nil, err
	}
	if z != nil {
		defer z.close()
	}
	switch k {
	case "pdf":
		return readPDF(path)
	case "word", "text", "rtf", "book":
		return readWord(path, k, z)
	case "excel":
		return readExcel(z)
	case "sheet":
		return readODS(z)
	case "powerpoint":
		return readPowerPoint(z)
	case "slides":
		return readODP(z)
	case "notebook":
		return readNotebook(path)
	case "mail":
		return readMail(path)
	case "zip":
		if depth == 0 {
			return readZip(z)
		}
	}
	return nil, unknown
}

func view(path string, numbers []int, a area) ([][]byte, error) {
	k, z, err := kindOf(path)
	if err != nil {
		return nil, err
	}
	if k == "pdf" {
		return viewPDF(path, numbers, a)
	}
	if k == "picture" { // one that was uploaded, for a part of it
		b, err := os.ReadFile(path)
		if err != nil || len(numbers) != 1 || numbers[0] != 1 {
			return nil, missing
		}
		p, err := redraw(b, a)
		if err != nil {
			return nil, unshown
		}
		return [][]byte{p}, nil
	}
	if z == nil {
		return nil, missing
	}
	defer z.close()
	return z.view(numbers, a)
}

var versions = func() map[string]string {
	m := map[string]string{}
	b, _ := os.ReadFile("/usr/share/convert/versions.json")
	json.Unmarshal(b, &m)
	return m
}()

// by names a program as people know it: "pdftotext 25.03".
func by(program, pkg string) string {
	if v := versions[pkg]; v != "" {
		return program + " " + v
	}
	return program
}

type ended struct {
	out    []byte
	errors string
	cut    bool // there was more
}

// program runs one of the programs in the image, with limits of its own.
func program(seconds, mib, most int, name string, args ...string) (*ended, error) {
	cmd := exec.Command(self(), append([]string{"limit", strconv.Itoa(seconds), strconv.Itoa(mib), "/usr/bin/" + name}, args...)...)
	said := &short{}
	cmd.Stderr = said
	pipe, err := cmd.StdoutPipe()
	if err != nil {
		return nil, err
	}
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	out, _ := io.ReadAll(io.LimitReader(pipe, int64(most)+1))
	e := &ended{out: out}
	if len(out) > most {
		e.out, e.cut = out[:most], true
	}
	pipe.Close() // it ends when it writes on
	err = cmd.Wait()
	e.errors = said.String()
	if ws, ok := cmd.ProcessState.Sys().(syscall.WaitStatus); ok && ws.Signaled() && (ws.Signal() == syscall.SIGXCPU || ws.Signal() == syscall.SIGKILL) {
		return e, late
	}
	if e.cut {
		err = nil
	}
	return e, err
}

// short keeps the beginning of what a program complains about; a broken file can make it complain for megabytes.
type short struct{ bytes.Buffer }

func (s *short) Write(p []byte) (int, error) {
	if room := 16<<10 - s.Len(); room > 0 {
		s.Buffer.Write(p[:min(room, len(p))])
	}
	return len(p), nil
}

// cleanText: valid UTF-8, "\n" between lines, and no control characters but tabs.
func cleanText(s string) string {
	s = strings.ToValidUTF8(s, "\uFFFD")
	if !strings.ContainsFunc(s, control) {
		return s
	}
	s = strings.ReplaceAll(s, "\r\n", "\n")
	return strings.Map(func(r rune) rune {
		if r == '\r' {
			return '\n'
		}
		if control(r) {
			return -1
		}
		return r
	}, s)
}

func control(r rune) bool {
	return r < 32 && r != '\n' && r != '\t' || r >= 0x7f && r < 0xa0 || r == 0xFEFF || r >= 0x202A && r <= 0x202E || r >= 0x2066 && r <= 0x2069
}

// cleanName makes one line of a name, not too long.
func cleanName(s string) string {
	s = strings.Join(strings.Fields(cleanText(s)), " ")
	if r := []rune(s); len(r) > 200 {
		s = string(r[:199]) + "…"
	}
	return s
}

func unwrapped(err error) (syscall.Errno, bool) {
	var e syscall.Errno
	ok := errors.As(err, &e)
	return e, ok
}
