package main

import (
	"strconv"
	"strings"
)

// slide collects a slide's text: its title, what's on it, and the speaker's notes.
type slide struct {
	title, notes string
	body         []string
	pictures     map[string]int
	hidden       int
}

func (s *slide) text() string {
	all := s.body
	if s.title != "" {
		all = append([]string{"# " + s.title}, all...)
	}
	if s.notes != "" {
		all = append(all, "Notes: "+s.notes)
	}
	return strings.Join(all, "\n\n")
}

func (d *document) addSlide(s *slide, n int) bool {
	name := s.title
	if name == "" {
		name = "Slide " + strconv.Itoa(n)
	}
	if s.hidden > 0 {
		d.say("pictures", s.hidden)
	}
	return d.add(name, s.text())
}

func readPowerPoint(z *archive) (*document, error) {
	main := z.mainPart()
	show, err := z.tree(main, 20<<20)
	if err != nil {
		return nil, err
	}
	d := &document{Kind: "powerpoint", Unit: "slide", By: []string{"HIC"}}
	places := map[string]string{}
	for _, r := range z.relations(main) {
		places[r.id] = r.target
	}
	pictures := z.pictureNumbers()
	slides, hidden := 0, 0
	show.each("sldId", func(id *node) {
		place := places[id.attrIn("r", "id")]
		if place == "" {
			return
		}
		slides++
		if tooLong() || d.size >= maxText || len(d.parts) >= maxParts {
			return
		}
		s := &slide{pictures: pictures}
		t, err := z.tree(place, 50<<20)
		if err != nil {
			d.say("damaged", 0)
			d.addSlide(s, slides)
			return
		}
		if sld := t.first("sld"); sld != nil && sld.attr("show") == "0" {
			hidden++
		}
		inside := map[string]string{}
		for _, r := range z.relations(place) {
			inside[r.id] = r.target
			if strings.HasSuffix(r.kind, "/notesSlide") {
				if n, err := z.tree(r.target, 10<<20); err == nil {
					notes := &slide{}
					n.each("sp", func(sp *node) {
						if p := sp.first("ph"); p != nil && p.attr("type") == "body" {
							notes.shape(sp, nil)
						}
					})
					s.notes = strings.Join(notes.body, "\n")
				}
			}
		}
		if t := t.first("spTree"); t != nil {
			s.shapes(t, inside)
		}
		d.addSlide(s, slides)
	})
	if slides == 0 {
		return nil, broken
	}
	if n := slides - len(d.parts); n > 0 {
		d.say("slides", n)
	}
	if hidden > 0 {
		d.say("hidden", hidden)
	}
	if z.has("ppt/vbaProject.bin") {
		d.say("macros", 0)
	}
	d.finishSlides(z)
	return d, nil
}

func (d *document) finishSlides(z *archive) {
	d.say("looks", 0)
	if n := len(z.pictures()); n > 0 {
		d.Looks = &looks{"picture", n}
	}
}

func (s *slide) shapes(n *node, inside map[string]string) {
	for _, c := range n.children {
		switch c.name {
		case "sp":
			s.shape(c, inside)
		case "pic":
			src, alt := "", ""
			if b := c.first("blip"); b != nil {
				src = inside[b.attrIn("r", "embed")]
			}
			if p := c.first("cNvPr"); p != nil {
				alt = oneLine(p.attr("descr"))
			}
			s.body = append(s.body, pictureText(s.pictures[strings.ToLower(src)], alt, &s.hidden))
		case "graphicFrame":
			if t := c.first("tbl"); t != nil {
				s.table(t, "tr", "tc")
			} else if c.first("chart") != nil {
				s.body = append(s.body, "[Chart]")
			} else {
				s.body = append(s.body, "[Drawing]")
			}
		case "grpSp", "AlternateContent", "Choice":
			s.shapes(c, inside)
		}
	}
}

func (s *slide) shape(sp *node, _ map[string]string) {
	kind := ""
	if p := sp.first("ph"); p != nil {
		kind = p.attr("type")
	}
	if kind == "sldNum" || kind == "dt" || kind == "ftr" || kind == "hdr" {
		return
	}
	body := sp.first("txBody")
	if body == nil {
		return
	}
	var lines []string
	body.each("p", func(p *node) {
		text := strings.TrimSpace(runs(p))
		if text == "" {
			return
		}
		if props := p.first("pPr"); props != nil {
			if level, _ := strconv.Atoi(props.attr("lvl")); level > 0 && level < 10 {
				text = strings.Repeat("  ", level) + "- " + text
			}
		}
		lines = append(lines, text)
	})
	if len(lines) == 0 {
		return
	}
	if (kind == "title" || kind == "ctrTitle") && s.title == "" {
		s.title = oneLine(strings.Join(lines, " "))
		return
	}
	s.body = append(s.body, strings.Join(lines, "\n"))
}

// runs is the text of a paragraph, in PowerPoint's words or in OpenDocument's.
func runs(n *node) string {
	var b strings.Builder
	for _, c := range n.children {
		switch c.name {
		case "":
			b.WriteString(strings.Trim(c.text, "\n\r\t"))
		case "br", "line-break":
			b.WriteByte('\n')
		case "tab", "s":
			b.WriteByte(' ')
		case "pPr", "rPr", "endParaRPr", "annotation":
		default:
			b.WriteString(runs(c))
		}
	}
	return b.String()
}

func (s *slide) table(t *node, row, column string) {
	var lines []string
	t.each(row, func(r *node) {
		var cells []string
		r.each(column, func(c *node) {
			var text []string
			c.each("p", func(p *node) { text = append(text, runs(p)) })
			cells = append(cells, strings.ReplaceAll(oneLine(strings.Join(text, " / ")), "|", `\|`))
		})
		if len(cells) == 0 || len(cells) > maxColumns {
			return
		}
		lines = append(lines, "| "+strings.Join(cells, " | ")+" |")
		if len(lines) == 1 {
			lines = append(lines, "|"+strings.Repeat(" --- |", len(cells)))
		}
	})
	if len(lines) > 0 {
		s.body = append(s.body, strings.Join(lines, "\n"))
	}
}

func readODP(z *archive) (*document, error) {
	content, err := z.tree("content.xml", 80<<20)
	if err != nil {
		return nil, err
	}
	d := &document{Kind: "slides", Unit: "slide", By: []string{"HIC"}}
	pictures := z.pictureNumbers()
	slides := 0
	content.each("page", func(p *node) {
		slides++
		if d.size >= maxText || len(d.parts) >= maxParts {
			return
		}
		s := &slide{pictures: pictures}
		s.frames(p)
		d.addSlide(s, slides)
	})
	if slides == 0 {
		return nil, broken
	}
	if n := slides - len(d.parts); n > 0 {
		d.say("slides", n)
	}
	d.finishSlides(z)
	return d, nil
}

func (s *slide) frames(n *node) {
	for _, c := range n.children {
		switch c.name {
		case "notes":
			notes := &slide{}
			notes.frames(c)
			s.notes = strings.Join(notes.body, "\n")
		case "frame", "custom-shape", "rect", "ellipse", "line", "connector", "path", "polygon", "g":
			if t := c.first("table"); t != nil {
				s.table(t, "table-row", "table-cell")
				continue
			}
			if c.name == "g" {
				s.frames(c)
				continue
			}
			var lines []string
			lists(c, 0, &lines)
			if c.attr("class") == "title" && s.title == "" && len(lines) > 0 {
				s.title = oneLine(strings.Join(lines, " "))
				continue
			}
			if class := c.attr("class"); class == "page-number" || class == "date-time" || class == "footer" || class == "header" {
				continue
			}
			if len(lines) > 0 {
				s.body = append(s.body, strings.Join(lines, "\n"))
			} else if i := c.first("image"); i != nil {
				s.body = append(s.body, pictureText(s.pictures[strings.ToLower(i.attr("href"))], "", &s.hidden))
			}
		}
	}
}

func lists(n *node, level int, lines *[]string) {
	for _, c := range n.children {
		switch c.name {
		case "p", "h":
			if t := strings.TrimSpace(runs(c)); t != "" {
				if level > 1 {
					t = strings.Repeat("  ", level-1) + "- " + t
				}
				*lines = append(*lines, t)
			}
		case "list":
			lists(c, level+1, lines)
		case "":
		default:
			lists(c, level, lines)
		}
	}
}
