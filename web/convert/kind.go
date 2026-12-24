package main

import (
	"archive/zip"
	"bytes"
	"io"
	"os"
	"path"
	"strings"
)

const (
	maxEntries  = 20_000
	maxInflated = 300 << 20 // of a whole archive, really unpacked and not as it claims
	maxXML      = 200 << 20 // of one part
)

// archive is a zip, with its size counted as it's unpacked: what a zip says about itself can be a lie.
type archive struct {
	file  *os.File
	files []*zip.File
	named map[string]*zip.File
	left  int64
}

func (z *archive) close() { z.file.Close() }

func (z *archive) has(name string) bool { return z.named[strings.ToLower(name)] != nil }

func (z *archive) open(name string) (io.ReadCloser, error) {
	f := z.named[strings.ToLower(strings.TrimPrefix(name, "/"))]
	if f == nil {
		return nil, broken
	}
	return z.unpack(f, maxXML)
}

type counted struct {
	io.ReadCloser
	z    *archive
	left int64
}

func (c *counted) Read(p []byte) (int, error) {
	n, err := c.ReadCloser.Read(p)
	c.left -= int64(n)
	c.z.left -= int64(n)
	if c.left < 0 || c.z.left < 0 {
		return 0, large
	}
	return n, err
}

func (z *archive) unpack(f *zip.File, most int64) (io.ReadCloser, error) {
	if f.Flags&1 != 0 {
		return nil, password
	}
	r, err := f.Open()
	if err != nil {
		return nil, broken
	}
	return &counted{r, z, most}, nil
}

func (z *archive) all(name string, most int64) ([]byte, error) {
	r, err := z.open(name)
	if err != nil {
		return nil, err
	}
	defer r.Close()
	b, err := io.ReadAll(io.LimitReader(r, most+1))
	if err == nil && int64(len(b)) > most {
		return nil, large
	}
	return b, err
}

// kindOf looks at the content, never at a name. The archive is open when it is one.
func kindOf(p string) (string, *archive, error) {
	f, err := os.Open(p)
	if err != nil {
		return "", nil, broken
	}
	head := make([]byte, 16<<10)
	n, _ := io.ReadFull(f, head)
	head = head[:n]
	switch {
	case bytes.Contains(head[:min(n, 1024)], []byte("%PDF-")):
		f.Close()
		return "pdf", nil, nil
	case bytes.HasPrefix(head, []byte(`{\rtf`)):
		f.Close()
		return "rtf", nil, nil
	case bytes.HasPrefix(head, []byte{0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1}):
		defer f.Close()
		// A new Office file with a password is wrapped in the old format.
		f.Seek(0, io.SeekStart)
		b, _ := io.ReadAll(io.LimitReader(f, maxFile))
		if bytes.Contains(b, []byte("E\x00n\x00c\x00r\x00y\x00p\x00t\x00e\x00d\x00P\x00a\x00c\x00k\x00a\x00g\x00e\x00")) {
			return "", nil, password
		}
		return "", nil, old
	case bytes.HasPrefix(head, []byte("\x89PNG")), bytes.HasPrefix(head, []byte{0xff, 0xd8, 0xff}):
		f.Close()
		return "picture", nil, nil
	case bytes.HasPrefix(bytes.TrimLeft(head, " \r\n\t"), []byte("{")):
		f.Close()
		return "notebook", nil, nil
	case looksLikeMail(head):
		f.Close()
		return "mail", nil, nil
	case bytes.HasPrefix(head, []byte("PK\x03\x04")), bytes.HasPrefix(head, []byte("PK\x05\x06")):
	default:
		f.Close()
		return "", nil, unknown
	}
	st, err := f.Stat()
	if err != nil {
		f.Close()
		return "", nil, broken
	}
	r, err := zip.NewReader(f, st.Size())
	if err != nil && r == nil {
		f.Close()
		return "", nil, broken
	}
	z := &archive{file: f, files: r.File, named: map[string]*zip.File{}, left: maxInflated}
	for _, e := range r.File {
		name := strings.ToLower(strings.TrimPrefix(strings.ReplaceAll(e.Name, `\`, "/"), "/"))
		if z.named[name] == nil {
			z.named[name] = e
		}
	}
	k, err := z.kind()
	if err != nil {
		z.close()
		return "", nil, err
	}
	return k, z, nil
}

func (z *archive) kind() (string, error) {
	if z.has("mimetype") {
		b, _ := z.all("mimetype", 1000)
		kinds := map[string]string{"text": "text", "text-template": "text", "spreadsheet": "sheet", "spreadsheet-template": "sheet", "presentation": "slides", "presentation-template": "slides"}
		mime := strings.TrimSpace(string(b))
		if k := kinds[strings.TrimPrefix(mime, "application/vnd.oasis.opendocument.")]; k != "" {
			if m, _ := z.all("META-INF/manifest.xml", 4<<20); bytes.Contains(m, []byte("encryption-data")) {
				return "", password
			}
			return k, nil
		}
		if mime == "application/epub+zip" {
			return z.book()
		}
	}
	if z.has("META-INF/container.xml") && !z.has("META-INF/MANIFEST.MF") {
		return z.book()
	}
	if z.has("[Content_Types].xml") {
		switch main := z.mainPart(); {
		case strings.HasSuffix(main, ".bin"):
			return "", old // xlsb
		case strings.HasPrefix(main, "word/"):
			return "word", nil
		case strings.HasPrefix(main, "xl/"):
			return "excel", nil
		case strings.HasPrefix(main, "ppt/"):
			return "powerpoint", nil
		}
	}
	return "zip", nil
}

func (z *archive) book() (string, error) {
	if z.has("META-INF/rights.xml") {
		return "", drm
	}
	if b, _ := z.all("META-INF/encryption.xml", 4<<20); bytes.Contains(b, []byte("EncryptedKey")) {
		return "", drm
	}
	return "book", nil
}

// mainPart is where an Office file begins.
func (z *archive) mainPart() string {
	for _, r := range z.relations("") {
		if strings.HasSuffix(r.kind, "/officeDocument") {
			return r.target
		}
	}
	return ""
}

type relation struct{ id, kind, target string }

// relations of a part: what its ids stand for, as places in the zip. Links to the outside are left out.
func (z *archive) relations(of string) []relation {
	dir, base := path.Split(of)
	n, err := z.tree(dir+"_rels/"+base+".rels", 20<<20)
	if err != nil {
		return nil
	}
	var all []relation
	n.each("Relationship", func(r *node) {
		if strings.EqualFold(r.attr("TargetMode"), "External") {
			return
		}
		t := r.attr("Target")
		if !strings.HasPrefix(t, "/") {
			t = dir + t
		}
		all = append(all, relation{r.attr("Id"), r.attr("Type"), strings.TrimPrefix(path.Clean("/"+t), "/")})
	})
	return all
}
