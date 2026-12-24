package main

import (
	"bytes"
	"fmt"
	"math"
	"regexp"
	"strconv"
	"strings"
)

const maxPages = 2000

func pdfTrouble(e *ended, err error) error {
	if e != nil && strings.Contains(e.errors, "Incorrect password") {
		return password
	}
	if e != nil && strings.Contains(e.errors, "Wrong page range") {
		return missing
	}
	if err == late {
		return late
	}
	return broken
}

var infoLine = regexp.MustCompile(`(?m)^(Pages|Page +(\d+) (size|rot)): +(.*)$`)

type sheetSize struct{ width, height float64 }

// pdfInfo: how many pages there are, and the size of one of them as it's shown, in points.
func pdfInfo(path string, page int) (int, sheetSize, error) {
	p := strconv.Itoa(page)
	e, err := program(10, 400, 1<<20, "pdfinfo", "-f", p, "-l", p, path)
	if err != nil {
		return 0, sheetSize{}, pdfTrouble(e, err)
	}
	pages, size, turned := 0, sheetSize{}, false
	for _, m := range infoLine.FindAllStringSubmatch(string(e.out), -1) {
		switch {
		case m[1] == "Pages":
			pages, _ = strconv.Atoi(strings.TrimSpace(m[4]))
		case m[3] == "size":
			fmt.Sscanf(m[4], "%g x %g", &size.width, &size.height)
		case m[3] == "rot":
			turned = strings.TrimSpace(m[4]) == "90" || strings.TrimSpace(m[4]) == "270"
		}
	}
	if pages < 1 {
		return 0, size, broken
	}
	if turned {
		size.width, size.height = size.height, size.width
	}
	return pages, size, nil
}

func readPDF(path string) (*document, error) {
	pages, _, err := pdfInfo(path, 1)
	if err == missing {
		return nil, broken // not even a first page
	} else if err != nil {
		return nil, err
	}
	d := &document{Kind: "pdf", Unit: "page", Looks: &looks{"page", pages}, By: []string{by("pdftotext", "poppler")}}
	last := strconv.Itoa(min(pages, maxPages))
	// As it's laid out, so that tables stay tables.
	e, err := program(20, 500, maxText, "pdftotext", "-layout", "-enc", "UTF-8", "-l", last, path, "-")
	if err != nil && len(e.out) == 0 {
		return nil, pdfTrouble(e, err)
	}
	if err != nil || e.cut {
		d.say("cut", 0)
	}
	laid := split(e.out)
	// Pages with two columns of prose are read one column after the other instead.
	var flowing []string
	for _, t := range laid {
		if inColumns(t) {
			if e, err := program(15, 500, maxText, "pdftotext", "-enc", "UTF-8", "-l", last, path, "-"); err == nil && !e.cut {
				flowing = split(e.out)
			}
			break
		}
	}
	empty := 0
	for i := range min(pages, maxPages) {
		text := ""
		if i < len(laid) {
			text = laid[i]
			if i < len(flowing) && inColumns(text) {
				text = flowing[i]
			}
		}
		text = tidy(text)
		if text == "" {
			empty++
		}
		if !d.add(strconv.Itoa(i+1), text) {
			break
		}
	}
	if left := pages - len(d.parts); left > 0 {
		d.say("pages", left)
	}
	if empty > 0 && empty == len(d.parts) {
		d.say("scan", 0)
	} else if empty > 0 {
		d.say("empty", empty)
	}
	return d, nil
}

func split(out []byte) []string {
	var pages []string
	for _, p := range bytes.Split(out, []byte{'\f'}) {
		pages = append(pages, string(p))
	}
	return pages
}

// tidy takes away the margin, spaces at the ends and more than one empty line in a row.
func tidy(text string) string {
	lines := strings.Split(text, "\n")
	margin := math.MaxInt
	for i, l := range lines {
		lines[i] = strings.TrimRight(l, " \t\r")
		if lines[i] != "" {
			margin = min(margin, len(lines[i])-len(strings.TrimLeft(lines[i], " ")))
		}
	}
	var out []string
	for _, l := range lines {
		if l == "" && (len(out) == 0 || out[len(out)-1] == "") {
			continue
		}
		out = append(out, l[min(margin, len(l)):])
	}
	return strings.TrimRight(strings.Join(out, "\n"), "\n")
}

var gap = regexp.MustCompile(`\S( {3,})\S`)

// inColumns: many lines are prose, a gap, and prose again. In a table the cells are short, or there are more gaps.
func inColumns(page string) bool {
	full, two := 0, 0
	for _, l := range strings.Split(page, "\n") {
		l = strings.TrimSpace(l)
		if len(l) < 40 {
			continue
		}
		full++
		if g := gap.FindAllStringSubmatchIndex(l, 2); len(g) == 1 && prose(l[:g[0][2]]) && prose(l[g[0][3]:]) {
			two++
		}
	}
	return two >= 8 && two*5 >= full*2
}

func prose(s string) bool {
	words, letters := strings.Fields(s), 0
	for _, w := range words {
		if len(w) > 1 && (w[0] >= 'a' && w[0] <= 'z' || w[0] >= 'A' && w[0] <= 'Z' || w[0] >= 0x80) {
			letters++
		}
	}
	return len(words) >= 4 && letters*3 >= len(words)*2
}

// Longest side in pixels: a whole page, and a part of one.
const (
	wholeSide = 1240
	partSide  = 1540
)

type area struct{ x, y, width, height float64 }

func (a area) whole() bool { return a == area{0, 0, 1, 1} }

func parseArea(s []string) (area, bool) {
	if len(s) != 4 {
		return area{}, false
	}
	var v [4]float64
	for i := range v {
		f, err := strconv.ParseFloat(s[i], 64)
		if err != nil || !(f >= 0 && f <= 1) {
			return area{}, false
		}
		v[i] = f
	}
	a := area{v[0], v[1], v[2], v[3]}
	return a, a.width >= 0.01 && a.height >= 0.01 && a.x+a.width <= 1.0001 && a.y+a.height <= 1.0001
}

func viewPDF(path string, numbers []int, a area) ([][]byte, error) {
	var all [][]byte
	for _, n := range numbers {
		pages, size, err := pdfInfo(path, n)
		if err != nil {
			return nil, err
		}
		if n > pages {
			return nil, missing
		}
		if !(size.width > 0 && size.height > 0 && size.width < 1e6 && size.height < 1e6) {
			return nil, unshown
		}
		side := float64(wholeSide)
		if !a.whole() {
			side = partSide
		}
		w, h := size.width*a.width, size.height*a.height
		scale := min((side-1)/max(w, h), 1200.0/72) // pixels for a point
		if w*scale < 1 || h*scale < 1 {
			return nil, unshown
		}
		args := []string{"-f", strconv.Itoa(n), "-l", strconv.Itoa(n), "-cropbox", "-r", strconv.FormatFloat(scale*72, 'f', 4, 64), "-jpeg", "-jpegopt", "quality=88"}
		if !a.whole() {
			px := func(v float64) string { return strconv.Itoa(int(v * scale)) }
			args = append(args, "-x", px(a.x*size.width), "-y", px(a.y*size.height), "-W", px(w), "-H", px(h))
		}
		e, err := program(15, 600, 12<<20, "pdftoppm", append(args, path)...)
		if err != nil {
			if t := pdfTrouble(e, err); t != broken {
				return nil, t
			}
			return nil, unshown
		}
		if e.cut || !bytes.HasPrefix(e.out, []byte{0xff, 0xd8}) {
			return nil, unshown
		}
		all = append(all, e.out)
	}
	return all, nil
}
