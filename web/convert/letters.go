// Notebooks and mail: text inside, but hard to read as it is.
package main

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"io"
	"mime"
	"mime/multipart"
	"mime/quotedprintable"
	"net/mail"
	"os"
	"strings"
	"unicode/utf8"
)

// lines of a notebook: one text, or a list of them.
type lines string

func (l *lines) UnmarshalJSON(b []byte) error {
	var one string
	var many []string
	if json.Unmarshal(b, &one) == nil {
		*l = lines(one)
	} else if json.Unmarshal(b, &many) == nil {
		*l = lines(strings.Join(many, ""))
	}
	return nil
}

type notebook struct {
	Format   int `json:"nbformat"`
	Metadata struct {
		Language struct {
			Name string `json:"name"`
		} `json:"language_info"`
	} `json:"metadata"`
	Cells []struct {
		Kind    string `json:"cell_type"`
		Source  lines  `json:"source"`
		Outputs []struct {
			Text      lines            `json:"text"`
			Data      map[string]lines `json:"data"`
			Name      string           `json:"ename"`
			Value     string           `json:"evalue"`
			Traceback []string         `json:"traceback"`
		} `json:"outputs"`
	} `json:"cells"`
}

func readNotebook(path string) (*document, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, broken
	}
	defer f.Close()
	var n notebook
	if err := json.NewDecoder(io.LimitReader(f, maxFile)).Decode(&n); err != nil || n.Format < 4 {
		return nil, unknown
	}
	d := &document{Kind: "notebook", Unit: "document", By: []string{"HIC"}}
	language := strings.Join(strings.Fields(n.Metadata.Language.Name), "")
	pictures := 0
	var b strings.Builder
	fenced := func(kind, text string) {
		if text = strings.TrimRight(text, "\n"); text == "" {
			return
		}
		fence := "```"
		for strings.Contains(text, fence) {
			fence += "`"
		}
		b.WriteString(fence + kind + "\n" + text + "\n" + fence + "\n\n")
	}
	for _, c := range n.Cells {
		if b.Len() > maxText {
			break
		}
		if c.Kind != "code" {
			b.WriteString(strings.Trim(string(c.Source), "\n") + "\n\n")
			continue
		}
		fenced(language, string(c.Source))
		for _, o := range c.Outputs {
			text := string(o.Text)
			if text == "" {
				text = string(o.Data["text/plain"])
			}
			if o.Name != "" {
				text = o.Name + ": " + o.Value
			}
			fenced("output", text)
			for kind := range o.Data {
				if strings.HasPrefix(kind, "image/") {
					pictures++
					b.WriteString("[Picture]\n\n")
				}
			}
		}
	}
	if pictures > 0 {
		d.say("pictures", pictures)
	}
	d.add("Text", strings.TrimRight(b.String(), "\n"))
	return d, nil
}

// looksLikeMail: lines of a mail's head, among them who it's from and when or what about.
func looksLikeMail(head []byte) bool {
	h, _, _ := bytes.Cut(bytes.ReplaceAll(head, []byte("\r\n"), []byte("\n")), []byte("\n\n"))
	h = append([]byte("\n"), bytes.ToLower(h)...)
	first, _, ok := bytes.Cut(h[1:], []byte(":"))
	return ok && len(first) > 0 && !bytes.ContainsAny(first, " \t\n") && bytes.Contains(h, []byte("\nfrom:")) && (bytes.Contains(h, []byte("\ndate:")) || bytes.Contains(h, []byte("\nsubject:")))
}

type letter struct {
	plain, page []string
	attached    []string
	parts       int
}

func readMail(path string) (*document, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, broken
	}
	defer f.Close()
	m, err := mail.ReadMessage(io.LimitReader(f, maxFile))
	if err != nil {
		return nil, unknown
	}
	d := &document{Kind: "mail", Unit: "document", By: []string{"HIC"}}
	l := &letter{}
	l.part(m.Header.Get("Content-Type"), m.Header.Get("Content-Transfer-Encoding"), m.Header.Get("Content-Disposition"), m.Body, 0)
	var b strings.Builder
	names := &mime.WordDecoder{CharsetReader: func(string, io.Reader) (io.Reader, error) { return nil, broken }}
	for _, key := range []string{"From", "To", "Cc", "Date", "Subject"} {
		if v := m.Header.Get(key); v != "" {
			if s, err := names.DecodeHeader(v); err == nil {
				v = s
			}
			b.WriteString(key + ": " + oneLine(v) + "\n")
		}
	}
	for _, a := range l.attached {
		b.WriteString("Attached: " + a + "\n")
	}
	if len(l.attached) > 0 {
		d.say("attached", len(l.attached))
	}
	body := strings.Join(l.plain, "\n\n")
	if strings.TrimSpace(body) == "" && len(l.page) > 0 {
		if err := os.WriteFile("page.html", []byte(strings.Join(l.page, "\n")), 0o600); err != nil {
			return nil, large
		}
		e, err := program(15, 800, maxText, "pandoc", "--sandbox", "--from", "html", "--to", "gfm-raw_html", "--wrap=none", "--lua-filter=/usr/share/convert/clean.lua", "page.html")
		if err != nil {
			return nil, troubleOf(err)
		}
		d.By = append(d.By, by("pandoc", "pandoc"))
		body = pictureMark.ReplaceAllString(string(e.out), "")
	}
	b.WriteString("\n" + strings.Trim(body, "\r\n"))
	d.add("Text", b.String())
	return d, nil
}

func (l *letter) part(kind, coding, place string, r io.Reader, depth int) {
	if l.parts++; l.parts > 500 || depth > 10 {
		return
	}
	media, params, err := mime.ParseMediaType(kind)
	if err != nil {
		media, params = "text/plain", map[string]string{}
	}
	if strings.HasPrefix(media, "multipart/") {
		for m := multipart.NewReader(r, params["boundary"]); params["boundary"] != ""; {
			p, err := m.NextRawPart()
			if err != nil {
				return
			}
			l.part(p.Header.Get("Content-Type"), p.Header.Get("Content-Transfer-Encoding"), p.Header.Get("Content-Disposition"), p, depth+1)
		}
		return
	}
	how, more, _ := mime.ParseMediaType(place)
	name := more["filename"]
	if name == "" {
		name = params["name"]
	}
	if how == "attachment" || name != "" || media != "text/plain" && media != "text/html" {
		if name == "" {
			name = media
		}
		if len(l.attached) < 100 {
			l.attached = append(l.attached, cleanName(name))
		}
		return
	}
	switch strings.ToLower(strings.TrimSpace(coding)) {
	case "base64":
		r = base64.NewDecoder(base64.StdEncoding, r)
	case "quoted-printable":
		r = quotedprintable.NewReader(r)
	}
	b, _ := io.ReadAll(r)
	text := string(b)
	if !utf8.Valid(b) {
		text, _ = latin(b)
	}
	if media == "text/html" {
		l.page = append(l.page, text)
	} else {
		l.plain = append(l.plain, text)
	}
}
