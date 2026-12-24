package main

import (
	"encoding/xml"
	"io"
	"path"
	"regexp"
	"strconv"
	"strings"
)

// Above this pandoc needs more memory than there is; such a document is read as plain paragraphs.
const maxForPandoc = 40 << 20

var pandocFrom = map[string]string{"word": "docx", "text": "odt", "rtf": "rtf", "book": "epub"}

// readWord reads Word, OpenDocument text, rtf and e-books with pandoc, as Markdown.
func readWord(file, kind string, z *archive) (*document, error) {
	d := &document{Kind: kind, Unit: "document", By: []string{by("pandoc", "pandoc")}}
	main := map[string]string{"word": "word/document.xml", "text": "content.xml"}[kind]
	var pictures map[string]int
	plain := false
	if z != nil {
		if kind == "word" {
			main = z.mainPart()
		}
		pictures = z.pictureNumbers()
		// Everything once through the counter, so that pandoc never gets a zip that grows without end.
		var text int64
		for _, f := range z.files {
			r, err := z.unpack(f, maxInflated)
			if err != nil {
				if err == password {
					return nil, err
				}
				continue
			}
			n, err := io.Copy(io.Discard, r)
			r.Close()
			if err == large {
				return nil, large
			}
			if ext := strings.ToLower(path.Ext(f.Name)); ext == ".xml" || strings.HasSuffix(ext, "html") || ext == ".htm" {
				text += n
			}
		}
		z.left = maxInflated
		plain = text > maxForPandoc
	}
	var out string
	if !plain {
		args := []string{"--sandbox", "--from", pandocFrom[kind], "--to", "gfm-raw_html", "--wrap=none", "--lua-filter=/usr/share/convert/clean.lua"}
		if kind == "word" {
			args = append(args, "--metadata=titled")
		}
		e, err := program(22, 800, maxText, "pandoc", append(args, file)...)
		if err == nil {
			out = string(e.out)
			if e.cut {
				d.say("cut", 0)
			}
			// This pandoc drops what is in a table without the widths of its columns, which some programs leave out.
			plain = kind == "word" && lostTable.MatchString(out)
		} else if main == "" {
			return nil, troubleOf(err)
		} else {
			plain = true
		}
	}
	if plain {
		if main == "" {
			return nil, large
		}
		text, err := paragraphs(z, main)
		if err != nil {
			return nil, err
		}
		d.By = []string{"HIC"}
		d.say("plain", 0)
		out = text
	}
	hidden := 0
	prefix := ""
	if kind == "word" {
		prefix = path.Dir(main) + "/"
	}
	out = pictureMark.ReplaceAllStringFunc(out, func(m string) string {
		p := pictureMark.FindStringSubmatch(m)
		src, alt := unescape(p[1]), oneLine(unescape(p[2]))
		n := pictures[strings.ToLower(prefix+src)]
		for name, number := range pictures {
			if n == 0 && src != "" && (name == strings.ToLower(src) || strings.HasSuffix(name, "/"+strings.ToLower(src))) {
				n = number // a book's folder isn't in its links
			}
		}
		return pictureText(n, alt, &hidden)
	})
	if hidden > 0 {
		d.say("pictures", hidden)
	}
	if kind == "book" {
		d.Unit = "chapter"
		for _, c := range strings.Split(out, "\x1ec\x1e") {
			c = strings.Trim(c, "\n ")
			if c == "" {
				continue
			}
			name := "Part " + strconv.Itoa(len(d.parts)+1)
			if m := heading.FindStringSubmatch(c); m != nil && oneLine(unescape(m[1])) != "" {
				name = strings.Trim(oneLine(unescape(m[1])), "*_ ")
			}
			if !d.add(name, c) {
				break
			}
		}
	} else {
		d.add("Text", strings.Trim(out, "\n"))
		d.say("looks", 0)
	}
	if z != nil {
		if c, err := z.all("word/comments.xml", 20<<20); err == nil && strings.Contains(string(c), ":comment ") {
			d.say("comments", 0)
		}
		if z.has("word/vbaProject.bin") {
			d.say("macros", 0)
		}
		if len(pictures) > 0 {
			d.Looks = &looks{"picture", len(z.pictures())}
		}
	}
	return d, nil
}

var (
	pictureMark = regexp.MustCompile(`\x1ep\x1f([^\x1e\x1f]*)\x1f([^\x1e\x1f]*)\x1e`)
	lostTable   = regexp.MustCompile(`(?m)^ *\|\|$`)
	heading     = regexp.MustCompile(`(?m)^#{1,3} +(.+)$`)
	escaped     = regexp.MustCompile(`\\([[:punct:]])`)
)

func unescape(s string) string { return escaped.ReplaceAllString(s, "$1") }

// pictureText stands where a picture is: with the number it can be looked at by.
func pictureText(n int, alt string, hidden *int) string {
	s := "[Picture"
	if n > 0 {
		s += " " + strconv.Itoa(n)
	} else {
		*hidden++
	}
	if alt != "" {
		s += ": " + alt
	}
	return s + "]"
}

// paragraphs reads only the words of a Word or OpenDocument text, whatever its size.
func paragraphs(z *archive, main string) (string, error) {
	r, err := z.open(main)
	if err != nil {
		return "", err
	}
	defer r.Close()
	d := xmlReader(r)
	var b strings.Builder
	depth := 0 // inside of an element whose text counts
	for b.Len() < maxText && !tooLong() {
		t, err := d.RawToken()
		if err == io.EOF {
			break
		} else if err != nil {
			if err == large && b.Len() > 0 {
				break
			}
			return "", troubleOf(err)
		}
		switch t := t.(type) {
		case xml.StartElement:
			switch t.Name.Local {
			case "t", "h":
				depth++
			case "p":
				if t.Name.Space == "text" {
					depth++
				}
			case "tab", "s":
				b.WriteByte(' ')
			case "br", "line-break":
				b.WriteByte('\n')
			}
		case xml.EndElement:
			switch t.Name.Local {
			case "t":
				depth--
			case "h", "p":
				if t.Name.Space == "text" {
					depth--
				}
				b.WriteByte('\n')
			case "tc", "table-cell":
				b.WriteByte('\n')
			}
		case xml.CharData:
			if depth > 0 {
				b.Write(t)
			}
		}
	}
	return b.String(), nil
}
