package main

import (
	"archive/zip"
	"bytes"
	"fmt"
	"io"
	"os"
	"path"
	"strings"
	"unicode/utf8"
)

const (
	maxFiles     = 1000
	maxTextFile  = 5 << 20
	maxFileInZip = 30 << 20
)

// skipped are folders, and what computers put into zips by themselves.
func skipped(f *zip.File) bool {
	name := strings.ReplaceAll(f.Name, `\`, "/")
	return strings.HasSuffix(name, "/") || strings.HasPrefix(name, "__MACOSX/") || path.Base(name) == ".DS_Store" || path.Base(name) == "Thumbs.db"
}

// entryName is only ever shown; nothing is unpacked under it. Still, it shouldn't look like a way out.
func entryName(f *zip.File) string {
	return strings.TrimPrefix(path.Clean("/"+strings.ReplaceAll(f.Name, `\`, "/")), "/")
}

// readZip gives each file in it as a part: texts, and documents of the kinds that can be read by themselves.
func readZip(z *archive) (*document, error) {
	d := &document{Kind: "zip", Unit: "file", By: []string{"HIC"}}
	pictures := map[*zip.File]int{}
	for i, f := range z.pictures() {
		pictures[f] = i + 1
	}
	files, locked, unread, others := 0, 0, 0, 0
	for _, f := range z.files {
		if skipped(f) {
			continue
		}
		files++
		if len(d.parts) >= maxFiles || d.size >= maxText {
			continue
		}
		name, text := entryName(f), ""
		switch {
		case f.Flags&1 != 0:
			locked++
		case pictures[f] > 0:
			text = pictureText(pictures[f], "", new(int))
		case tooLong() || z.left <= 0:
			unread++
		default:
			var err error
			if text, err = z.readEntry(f, d); err == errOther {
				others++
			} else if err != nil {
				unread++
			}
		}
		d.add(name, text)
	}
	if files > 0 && locked == files {
		return nil, password
	}
	for what, n := range map[string]int{"locked": locked, "unread": unread, "files": files - len(d.parts)} {
		if n > 0 {
			d.say(what, n)
		}
	}
	if others > 0 {
		d.say("others", others)
	}
	if n := len(z.pictures()); n > 0 {
		d.Looks = &looks{"picture", n}
	}
	return d, nil
}

var errOther = fmt.Errorf("neither text nor a document")

func (z *archive) readEntry(f *zip.File, d *document) (string, error) {
	r, err := z.unpack(f, maxFileInZip)
	if err != nil {
		return "", err
	}
	defer r.Close()
	head := make([]byte, 8192)
	n, err := io.ReadFull(r, head)
	head = head[:n]
	if err != nil && err != io.EOF && err != io.ErrUnexpectedEOF {
		return "", err
	}
	if n == 0 {
		return "", nil
	}
	whole := io.MultiReader(bytes.NewReader(head), r)
	if bytes.HasPrefix(head, []byte("%PDF-")) || bytes.HasPrefix(head, []byte("PK\x03\x04")) || bytes.HasPrefix(head, []byte(`{\rtf`)) {
		return readInner(whole, d)
	}
	if bytes.IndexByte(head, 0) >= 0 {
		return "", errOther
	}
	b, err := io.ReadAll(io.LimitReader(whole, maxTextFile+1))
	if err != nil {
		return "", err
	}
	if len(b) > maxTextFile {
		b = b[:lineEnd(string(b), maxTextFile)]
		d.say("cut", 0)
	}
	if bytes.IndexByte(b, 0) >= 0 {
		return "", errOther
	}
	if !utf8.Valid(b) {
		return latin(b)
	}
	return string(b), nil
}

// latin reads a text from before UTF-8. With many control characters it's no text.
func latin(b []byte) (string, error) {
	odd := 0
	var s strings.Builder
	for _, c := range b {
		if c < 32 && c != '\n' && c != '\r' && c != '\t' {
			odd++
		}
		s.WriteRune(rune(c))
	}
	if odd*100 > len(b) {
		return "", errOther
	}
	return s.String(), nil
}

// readInner reads a document that is in the zip, as one text.
func readInner(r io.Reader, d *document) (string, error) {
	const file = "inner"
	out, err := os.OpenFile(file, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600)
	if err != nil {
		return "", err
	}
	defer os.Remove(file)
	_, err = io.Copy(out, r)
	out.Close()
	if err != nil {
		return "", err
	}
	in, err := read(file, 1)
	if err == unknown {
		return "", errOther
	} else if err != nil {
		return "", err
	}
	for _, b := range in.By {
		if !strings.Contains(strings.Join(d.By, "\n"), b) {
			d.By = append(d.By, b)
		}
	}
	if len(in.parts) == 1 {
		return in.parts[0].text, nil
	}
	var s strings.Builder
	for i, p := range in.parts {
		head := in.Unit
		if head == "page" {
			head += " " + p.name
		} else {
			head += fmt.Sprintf(" %d: %s", i+1, p.name)
		}
		fmt.Fprintf(&s, "--- %s ---\n%s\n\n", head, p.text)
	}
	return strings.TrimRight(s.String(), "\n"), nil
}
