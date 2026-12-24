package main

import (
	"encoding/xml"
	"io"
	"math"
	"regexp"
	"strconv"
	"strings"
	"time"
)

const (
	maxColumns = 1000
	// Empty rows in a row, before what comes after them is left out.
	maxGap     = 50_000
	maxStrings = 150 << 20
)

type cell struct {
	column int // from 0
	text   string
}

// grid writes a sheet so that line n is row n.
type grid struct {
	b    strings.Builder
	rows int // written so far
	room int
	far  bool
	full bool
}

// row takes the next row (from 1); false when no more fits.
func (g *grid) row(n int, cells []cell) bool {
	if len(cells) == 0 {
		return true
	}
	if n <= g.rows {
		n = g.rows + 1
	}
	if n-g.rows > maxGap {
		g.far = true
		return false
	}
	var line strings.Builder
	at := 0
	for _, c := range cells {
		if c.text == "" || c.column < at {
			continue
		}
		if c.column >= maxColumns {
			g.far = true
			break
		}
		for ; at < c.column; at++ {
			line.WriteByte('\t')
		}
		line.WriteString(c.text)
	}
	if line.Len() == 0 {
		return true
	}
	if g.b.Len()+line.Len()+n-g.rows > g.room || tooLong() {
		g.full = true
		return false
	}
	for ; g.rows < n; g.rows++ {
		if g.rows > 0 {
			g.b.WriteByte('\n')
		}
	}
	g.b.WriteString(line.String())
	return true
}

func (d *document) addSheet(name string, g *grid) {
	if g.far {
		d.say("far", 0)
	}
	if g.full {
		d.say("cut", 0)
	}
	d.add(name, g.b.String())
}

func cellText(value, formula string) string {
	value = strings.TrimSpace(strings.Map(func(r rune) rune {
		if r == '\n' || r == '\t' || r == '\r' {
			return ' '
		}
		return r
	}, value))
	if formula != "" {
		return strings.TrimSpace(value + " {=" + oneLine(formula) + "}")
	}
	return value
}

// ---- Excel ----

func readExcel(z *archive) (*document, error) {
	main := z.mainPart()
	book, err := z.tree(main, 20<<20)
	if err != nil {
		return nil, err
	}
	d := &document{Kind: "excel", Unit: "sheet", By: []string{"HIC"}}
	x := &excel{z: z}
	if p := book.first("workbookPr"); p != nil {
		x.from1904 = p.attr("date1904") == "1" || p.attr("date1904") == "true"
	}
	places := map[string]string{}
	for _, r := range z.relations(main) {
		switch {
		case strings.HasSuffix(r.kind, "/worksheet"):
			places[r.id] = r.target
		case strings.HasSuffix(r.kind, "/sharedStrings"):
			if err := x.readStrings(r.target); err != nil {
				return nil, err
			}
		case strings.HasSuffix(r.kind, "/styles"):
			x.readStyles(r.target)
		}
	}
	sheets := 0
	hidden := 0
	var problem error
	book.each("sheet", func(s *node) {
		place := places[s.attrIn("r", "id")]
		if place == "" {
			for _, a := range s.attrs { // the prefix can have another name
				if a.Name.Space != "" && a.Name.Local == "id" {
					place = places[a.Value]
				}
			}
		}
		if place == "" {
			return // a chart on a sheet of its own
		}
		sheets++
		if s.attr("state") != "" && s.attr("state") != "visible" {
			hidden++
		}
		if tooLong() || d.size >= maxText || len(d.parts) >= maxParts {
			return
		}
		g := &grid{room: maxText - d.size}
		if err := x.sheet(place, g); err != nil && problem == nil {
			problem = err
		}
		d.addSheet(s.attr("name"), g)
	})
	if d.size == 0 && problem != nil {
		return nil, problem
	}
	if problem != nil {
		d.say("damaged", 0)
	}
	if n := sheets - len(d.parts); n > 0 {
		d.say("sheets", n)
	}
	if hidden > 0 {
		d.say("hidden", hidden)
	}
	if z.has("xl/vbaProject.bin") {
		d.say("macros", 0)
	}
	if n := len(z.pictures()); n > 0 {
		d.Looks = &looks{"picture", n}
	}
	return d, nil
}

type excel struct {
	z        *archive
	strings  []string
	dates    []bool // by the number of a cell's style
	from1904 bool
}

func (x *excel) readStrings(place string) error {
	r, err := x.z.open(place)
	if err != nil {
		return err
	}
	defer r.Close()
	d := xmlReader(r)
	var b strings.Builder
	in, phonetic, size := false, false, 0
	for {
		t, err := d.RawToken()
		if err == io.EOF {
			return nil
		} else if err != nil {
			return troubleOf(err)
		}
		switch t := t.(type) {
		case xml.StartElement:
			switch t.Name.Local {
			case "si":
				b.Reset()
			case "t":
				in = !phonetic
			case "rPh":
				phonetic = true
			}
		case xml.EndElement:
			switch t.Name.Local {
			case "si":
				x.strings = append(x.strings, b.String())
				if size += b.Len() + 16; size > maxStrings {
					return large
				}
			case "t":
				in = false
			case "rPh":
				phonetic = false
			}
		case xml.CharData:
			if in {
				b.Write(t)
			}
		}
	}
}

var notInFormat = regexp.MustCompile(`"[^"]*"|\\.|\[[^\]]*\]|_.|\*.`)

func (x *excel) readStyles(place string) {
	n, err := x.z.tree(place, 40<<20)
	if err != nil {
		return
	}
	own := map[string]bool{}
	n.each("numFmt", func(f *node) {
		own[f.attr("numFmtId")] = strings.ContainsAny(strings.ToLower(notInFormat.ReplaceAllString(f.attr("formatCode"), "")), "ymdhs")
	})
	if c := n.first("cellXfs"); c != nil {
		c.each("xf", func(f *node) {
			id, _ := strconv.Atoi(f.attr("numFmtId"))
			date, mine := own[f.attr("numFmtId")]
			x.dates = append(x.dates, mine && date || !mine && (id >= 14 && id <= 22 || id >= 27 && id <= 36 || id >= 45 && id <= 47 || id >= 50 && id <= 58))
		})
	}
}

type shared struct {
	formula     string
	row, column int
}

func (x *excel) sheet(place string, g *grid) error {
	r, err := x.z.open(place)
	if err != nil {
		return err
	}
	defer r.Close()
	d := xmlReader(r)
	formulas := map[string]shared{}
	var (
		cells          []cell
		row, column    int
		kind, style    string
		value, formula strings.Builder
		into           *strings.Builder
		id             string // of a shared formula
		phonetic       bool
	)
	for {
		t, err := d.RawToken()
		if err == io.EOF {
			return nil
		} else if err != nil {
			return troubleOf(err)
		}
		switch t := t.(type) {
		case xml.StartElement:
			switch t.Name.Local {
			case "row":
				cells, column = cells[:0], -1
				if n, err := strconv.Atoi(attrOf(t.Attr, "r")); err == nil && n > 0 && n <= 1<<21 {
					row = n
				} else {
					row++
				}
			case "c":
				if _, c, ok := place2(attrOf(t.Attr, "r")); ok {
					column = c
				} else {
					column++
				}
				kind, style, id = attrOf(t.Attr, "t"), attrOf(t.Attr, "s"), ""
				value.Reset()
				formula.Reset()
			case "f":
				into = &formula
				if attrOf(t.Attr, "t") == "shared" {
					id = attrOf(t.Attr, "si")
				}
			case "v":
				into = &value
			case "t":
				if !phonetic && kind == "inlineStr" {
					into = &value
				}
			case "rPh":
				phonetic = true
			}
		case xml.CharData:
			if into != nil {
				into.Write(t)
			}
		case xml.EndElement:
			switch t.Name.Local {
			case "f", "v", "t":
				into = nil
			case "rPh":
				phonetic = false
			case "c":
				f := formula.String()
				if id != "" {
					if f != "" {
						formulas[id] = shared{f, row, column}
					} else if s, ok := formulas[id]; ok {
						f = shift(s.formula, row-s.row, column-s.column)
					}
				}
				if s := cellText(x.value(kind, style, value.String()), f); s != "" {
					cells = append(cells, cell{column, s})
				}
			case "row":
				if !g.row(row, cells) {
					return nil
				}
			case "sheetData":
				return nil
			}
		}
	}
}

func (x *excel) value(kind, style, v string) string {
	switch kind {
	case "s":
		if n, err := strconv.Atoi(strings.TrimSpace(v)); err == nil && n >= 0 && n < len(x.strings) {
			return x.strings[n]
		}
		return ""
	case "b":
		if v == "1" {
			return "TRUE"
		}
		return "FALSE"
	case "str", "inlineStr", "e", "d":
		return v
	}
	if v == "" {
		return ""
	}
	if n, err := strconv.Atoi(style); err == nil && n >= 0 && n < len(x.dates) && x.dates[n] {
		if f, err := strconv.ParseFloat(v, 64); err == nil {
			if s, ok := dateText(f, x.from1904); ok {
				return s
			}
		}
	}
	return numberText(v)
}

// numberText: as Excel shows it, with at most 15 digits (0.1+0.2 is 0.3).
func numberText(v string) string {
	if len(v) > 15 || strings.ContainsAny(v, "eE") {
		if f, err := strconv.ParseFloat(v, 64); err == nil {
			if a := math.Abs(f); a >= 1e-6 && a < 1e15 {
				f, _ = strconv.ParseFloat(strconv.FormatFloat(f, 'g', 15, 64), 64)
				return strconv.FormatFloat(f, 'f', -1, 64)
			}
			return strconv.FormatFloat(f, 'g', 15, 64)
		}
	}
	return v
}

// dateText: Excel counts days from the end of 1899, or from 1904.
func dateText(days float64, from1904 bool) (string, bool) {
	if days < 0 || days > 2958466 {
		return "", false
	}
	start := time.Date(1899, 12, 30, 0, 0, 0, 0, time.UTC)
	if from1904 {
		start = time.Date(1904, 1, 1, 0, 0, 0, 0, time.UTC)
	} else if days < 60 {
		start = start.AddDate(0, 0, 1) // Excel has a 29 February 1900
	}
	t := start.AddDate(0, 0, int(days)).Add(time.Duration(math.Round((days-math.Floor(days))*86400)) * time.Second)
	switch {
	case days < 1:
		return t.Format("15:04:05"), true
	case days == math.Floor(days):
		return t.Format("2006-01-02"), true
	}
	return t.Format("2006-01-02 15:04:05"), true
}

// place2: "AB12" → row 12, column 27.
func place2(s string) (row, column int, ok bool) {
	i := 0
	for ; i < len(s) && i < 4 && s[i] >= 'A' && s[i] <= 'Z'; i++ {
		column = column*26 + int(s[i]-'A') + 1
	}
	row, err := strconv.Atoi(s[i:])
	return row, column - 1, i > 0 && err == nil && row > 0
}

func columnName(n int) string {
	s := ""
	for n++; n > 0; n = (n - 1) / 26 {
		s = string(rune('A'+(n-1)%26)) + s
	}
	return s
}

var reference = regexp.MustCompile(`"[^"]*"|'[^']*'|[A-Za-z_][A-Za-z0-9_.]*\(|(\$?)\b([A-Z]{1,3})(\$?)([1-9][0-9]{0,6})\b`)

// shift moves the cells a formula is about, as Excel does when it's copied: Excel writes it once for all rows.
func shift(formula string, rows, columns int) string {
	return reference.ReplaceAllStringFunc(formula, func(m string) string {
		p := reference.FindStringSubmatch(m)
		if p[2] == "" {
			return m
		}
		row, column, ok := place2(p[2] + p[4])
		if !ok {
			return m
		}
		if p[1] == "" {
			column += columns
		}
		if p[3] == "" {
			row += rows
		}
		if row < 1 || column < 0 {
			return "#REF!"
		}
		return p[1] + columnName(column) + p[3] + strconv.Itoa(row)
	})
}

// ---- OpenDocument ----

var odsReference = regexp.MustCompile(`\[([^\]]*)\]`)

func readODS(z *archive) (*document, error) {
	r, err := z.open("content.xml")
	if err != nil {
		return nil, err
	}
	defer r.Close()
	doc := &document{Kind: "sheet", Unit: "sheet", By: []string{"HIC"}}
	d := xmlReader(r)
	var (
		g                    *grid
		name                 string
		cells                []cell
		row, rows            int
		column, columns      int
		kind, value, formula string
		text                 strings.Builder
		inText, note         int
		stop                 bool
	)
	times := func(t xml.StartElement, name string) int {
		n, err := strconv.Atoi(attrOf(t.Attr, name))
		if err != nil || n < 1 {
			return 1
		}
		return min(n, 1<<21)
	}
	for !tooLong() {
		t, err := d.RawToken()
		if err == io.EOF {
			break
		} else if err != nil {
			if len(doc.parts) == 0 {
				return nil, troubleOf(err)
			}
			doc.say("damaged", 0)
			break
		}
		switch t := t.(type) {
		case xml.StartElement:
			switch t.Name.Local {
			case "table":
				g, name, row, stop = &grid{room: maxText - doc.size}, attrOf(t.Attr, "name"), 0, false
			case "table-row":
				cells, column, rows = cells[:0], 0, times(t, "number-rows-repeated")
			case "table-cell", "covered-table-cell":
				columns = times(t, "number-columns-repeated")
				kind, formula = attrOf(t.Attr, "value-type"), attrOf(t.Attr, "formula")
				value = ""
				for _, a := range []string{"date-value", "time-value", "boolean-value", "value"} {
					if v := attrOf(t.Attr, a); v != "" {
						value = v
						break
					}
				}
				text.Reset()
			case "annotation":
				note++
			case "p":
				if inText++; text.Len() > 0 {
					text.WriteByte(' ')
				}
			case "s", "tab", "line-break":
				if inText > 0 {
					text.WriteByte(' ')
				}
			}
		case xml.CharData:
			if inText > 0 && note == 0 {
				text.Write(t)
			}
		case xml.EndElement:
			switch t.Name.Local {
			case "annotation":
				note--
			case "p":
				inText--
			case "table-cell", "covered-table-cell":
				s := value
				if kind == "string" || kind == "" {
					s = text.String()
				} else if kind == "float" || kind == "percentage" || kind == "currency" {
					s = numberText(value)
				} else if kind == "boolean" {
					s = strings.ToUpper(value)
				} else if kind == "time" {
					s = text.String()
				}
				if s = cellText(s, odsFormula(formula)); s != "" {
					for i := 0; i < columns && column+i <= maxColumns; i++ {
						cells = append(cells, cell{column + i, s})
					}
				}
				column += columns
			case "table-row":
				for i := 0; i < rows && len(cells) > 0 && !stop && g != nil; i++ {
					stop = !g.row(row+i+1, cells)
				}
				row += rows
			case "table":
				if g != nil && doc.size < maxText {
					doc.addSheet(name, g)
				}
				g = nil
			}
		}
	}
	if tooLong() {
		doc.say("cut", 0)
	}
	if n := len(z.pictures()); n > 0 {
		doc.Looks = &looks{"picture", n}
	}
	return doc, nil
}

// odsFormula: "of:=SUM([.A1:.A3])" → "SUM(A1:A3)"
func odsFormula(f string) string {
	if i := strings.IndexByte(f, '='); i >= 0 {
		f = f[i+1:]
	}
	return odsReference.ReplaceAllStringFunc(f, func(m string) string {
		m = strings.TrimPrefix(m[1:len(m)-1], ".")
		return strings.ReplaceAll(strings.ReplaceAll(m, ":.", ":"), ".", "!")
	})
}
