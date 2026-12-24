package main

import (
	"archive/zip"
	"bytes"
	"image"
	"image/color"
	_ "image/gif"
	"image/jpeg"
	"image/png"
	"io"
	"path"
	"strings"
)

const (
	maxPicture = 30 << 20
	maxPixels  = 40_000_000
)

// pictures inside of a zip or document that can be shown, in the zip's order: number 1 is the first.
func (z *archive) pictures() []*zip.File {
	var all []*zip.File
	for _, f := range z.files {
		switch strings.ToLower(path.Ext(f.Name)) {
		case ".png", ".jpg", ".jpeg", ".gif":
			if !skipped(f) && f.Flags&1 == 0 && len(all) < maxParts {
				all = append(all, f)
			}
		}
	}
	return all
}

func (z *archive) pictureNumbers() map[string]int {
	m := map[string]int{}
	for i, f := range z.pictures() {
		m[strings.ToLower(f.Name)] = i + 1
	}
	return m
}

func (z *archive) view(numbers []int, a area) ([][]byte, error) {
	files := z.pictures()
	var all [][]byte
	for _, n := range numbers {
		if n > len(files) {
			return nil, missing
		}
		r, err := z.unpack(files[n-1], maxPicture)
		if err != nil {
			return nil, err
		}
		b, err := io.ReadAll(r)
		r.Close()
		if err != nil {
			return nil, unshown
		}
		p, err := redraw(b, a)
		if err != nil {
			return nil, unshown
		}
		all = append(all, p)
	}
	return all, nil
}

// redraw makes a new picture from the old one's pixels: the part that is wanted, not larger than the model sees.
func redraw(b []byte, a area) ([]byte, error) {
	c, _, err := image.DecodeConfig(bytes.NewReader(b))
	if err != nil || c.Width < 1 || c.Height < 1 || c.Width > maxPixels/c.Height {
		return nil, unshown
	}
	src, _, err := image.Decode(bytes.NewReader(b))
	if err != nil {
		return nil, err
	}
	box := src.Bounds()
	side := wholeSide
	if !a.whole() {
		side = partSide
		w, h := float64(box.Dx()), float64(box.Dy())
		x, y := box.Min.X+int(a.x*w), box.Min.Y+int(a.y*h)
		box = image.Rect(x, y, x+max(1, int(a.width*w)), y+max(1, int(a.height*h))).Intersect(box)
	}
	w, h := box.Dx(), box.Dy()
	if w < 1 || h < 1 {
		return nil, unshown
	}
	if long := max(w, h); long > side {
		w, h = max(1, w*side/long), max(1, h*side/long)
	}
	out := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := range h {
		y0, y1 := box.Min.Y+y*box.Dy()/h, box.Min.Y+max((y+1)*box.Dy()/h, y*box.Dy()/h+1)
		for x := range w {
			x0, x1 := box.Min.X+x*box.Dx()/w, box.Min.X+max((x+1)*box.Dx()/w, x*box.Dx()/w+1)
			// The mean of the pixels that fall together, on white.
			var r, g, bl, n uint64
			for sy := y0; sy < y1; sy++ {
				for sx := x0; sx < x1; sx++ {
					cr, cg, cb, ca := src.At(sx, sy).RGBA()
					r, g, bl, n = r+uint64(cr+0xffff-ca), g+uint64(cg+0xffff-ca), bl+uint64(cb+0xffff-ca), n+1
				}
			}
			out.SetRGBA(x, y, color.RGBA{uint8(r / n >> 8), uint8(g / n >> 8), uint8(bl / n >> 8), 255})
		}
	}
	var o bytes.Buffer
	if w*h <= 400_000 {
		err = png.Encode(&o, out)
	} else {
		err = jpeg.Encode(&o, out, &jpeg.Options{Quality: 88})
	}
	return o.Bytes(), err
}
