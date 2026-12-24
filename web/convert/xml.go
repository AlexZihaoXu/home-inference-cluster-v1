package main

import (
	"encoding/xml"
	"io"
	"strings"
)

// Go's XML reader never loads anything and never replaces entities of a file's own, so neither can be used against us.
func xmlReader(r io.Reader) *xml.Decoder {
	d := xml.NewDecoder(r)
	d.Strict = false
	d.CharsetReader = func(string, io.Reader) (io.Reader, error) { return nil, broken }
	return d
}

const (
	maxNodes = 1_500_000
	maxDepth = 200
)

// node is an element with what's in it. Names are without their prefix.
type node struct {
	name     string
	attrs    []xml.Attr
	children []*node
	text     string // of a text between elements: name is ""
}

func (z *archive) tree(name string, most int64) (*node, error) {
	r, err := z.open(name)
	if err != nil {
		return nil, err
	}
	defer r.Close()
	return tree(io.LimitReader(r, most))
}

func tree(r io.Reader) (*node, error) {
	d := xmlReader(r)
	root := &node{}
	open := []*node{root}
	for count := 0; ; count++ {
		t, err := d.RawToken()
		if err == io.EOF {
			return root, nil
		} else if err != nil {
			return nil, troubleOf(err)
		}
		if count > maxNodes {
			return nil, large
		}
		top := open[len(open)-1]
		switch t := t.(type) {
		case xml.StartElement:
			n := &node{name: t.Name.Local, attrs: t.Copy().Attr}
			top.children = append(top.children, n)
			if open = append(open, n); len(open) > maxDepth {
				return nil, broken
			}
		case xml.EndElement:
			if len(open) > 1 {
				open = open[:len(open)-1]
			}
		case xml.CharData:
			top.children = append(top.children, &node{text: string(t)})
		}
	}
}

func troubleOf(err error) error {
	if t, ok := err.(trouble); ok {
		return t
	}
	return broken
}

func (n *node) attr(name string) string { return attrOf(n.attrs, name) }

func attrOf(attrs []xml.Attr, name string) string {
	for _, a := range attrs {
		if a.Name.Local == name {
			return a.Value
		}
	}
	return ""
}

// attrIn is for names that are there twice: id and r:id.
func (n *node) attrIn(prefix, name string) string {
	for _, a := range n.attrs {
		if a.Name.Space == prefix && a.Name.Local == name {
			return a.Value
		}
	}
	return ""
}

// each finds elements by name, at any depth, but not inside of one found.
func (n *node) each(name string, do func(*node)) {
	for _, c := range n.children {
		if c.name == name {
			do(c)
		} else {
			c.each(name, do)
		}
	}
}

func (n *node) first(name string) *node {
	for _, c := range n.children {
		if c.name == name {
			return c
		}
		if f := c.first(name); f != nil {
			return f
		}
	}
	return nil
}

func oneLine(s string) string { return strings.Join(strings.Fields(s), " ") }
