package server

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"strings"
)

// Image parts: the node takes OpenAI Chat Completions image parts whose URL is a base64 data URL, in user messages
// only, and passes them to the engine unchanged. It refuses here what the engine would refuse or could not read, so
// the client gets a clear error before the request waits for a slot. There are no image count or size limits; only
// the body cap applies.

// Image formats the engine decodes (stb_image). The declared media type must be one of these.
var imageTypes = map[string]bool{
	"png": true, "jpeg": true, "jpg": true, "pjpeg": true, "gif": true, "bmp": true, "x-bmp": true, "x-ms-bmp": true,
}

const imageFormats = "PNG, JPEG, GIF (first frame) or BMP"

func imageErr(status int, code, param, msg string) *APIError {
	e := apiErr(status, code, msg)
	e.Param = param
	return e
}

// imagePart is the image of one content part, as sent.
type imagePart struct {
	Type     string          `json:"type"`
	ImageURL json.RawMessage `json:"image_url"`
}

// checkImagePart checks one image part of message role at param.
func checkImagePart(p imagePart, role, param string) *APIError {
	if p.Type != "image_url" {
		return imageErr(400, "invalid_request", param, fmt.Sprintf(
			`content part type %q is not supported; send {"type":"image_url","image_url":{"url":"data:image/png;base64,..."}}`, p.Type))
	}
	if role != "user" {
		return imageErr(400, "image_role_not_allowed", param, fmt.Sprintf("images are accepted in user messages only, not in %s messages", role))
	}
	var url string
	if len(p.ImageURL) > 0 && p.ImageURL[0] == '"' {
		_ = json.Unmarshal(p.ImageURL, &url)
	} else {
		var obj struct {
			URL string `json:"url"`
		}
		if json.Unmarshal(p.ImageURL, &obj) != nil {
			return imageErr(400, "invalid_image", param, `image_url must be {"url": "data:image/...;base64,..."} or that URL as a string`)
		}
		url = obj.URL
	}
	return checkDataURL(url, param)
}

// checkDataURL accepts only "data:image/<type>;base64,<data>" with a format the engine reads. It checks the base64
// alphabet over the whole string (one pass, no copy) and decodes only the first bytes, to read the format from the
// file's magic number.
func checkDataURL(url, param string) *APIError {
	if url == "" {
		return imageErr(400, "invalid_image", param, "image_url has no url")
	}
	head, data, found := strings.Cut(url, ",")
	scheme, mediaType, _ := strings.Cut(head, ":")
	if !strings.EqualFold(scheme, "data") || !found {
		return imageErr(400, "remote_image_not_allowed", param,
			"only uploaded images are accepted: send the image as a data URL (data:image/png;base64,...), not a link")
	}
	mediaType = strings.ToLower(mediaType)
	mt, enc, _ := strings.Cut(mediaType, ";")
	sub, isImage := strings.CutPrefix(mt, "image/")
	if !isImage {
		return imageErr(400, "unsupported_image_format", param, fmt.Sprintf("media type %q is not an image; send %s", mt, imageFormats))
	}
	if !imageTypes[sub] {
		return imageErr(400, "unsupported_image_format", param, fmt.Sprintf("%s images are not supported; send %s", mt, imageFormats))
	}
	if enc != "base64" {
		return imageErr(400, "invalid_image", param, "the data URL must be base64: data:"+mt+";base64,...")
	}
	if data == "" {
		return imageErr(400, "invalid_image", param, "the image data is empty")
	}
	if !validBase64(data) {
		return imageErr(400, "invalid_image", param, "the image data is not valid base64")
	}
	// The first 24 characters (18 bytes) hold every magic number below. Padding can only be in the last 4
	// characters, so a longer string's first 24 have none.
	first, err := base64.RawStdEncoding.DecodeString(strings.TrimRight(data[:min(len(data), 24)], "="))
	if err != nil {
		return imageErr(400, "invalid_image", param, "the image data is not valid base64")
	}
	switch format, ok := sniffImage(first); {
	case ok:
		return nil // the engine reads the bytes, so a PNG labelled image/jpeg is fine
	case format != "":
		return imageErr(400, "unsupported_image_format", param, fmt.Sprintf("the data is a %s image; send %s", format, imageFormats))
	}
	return imageErr(400, "invalid_image", param, "the data is not a "+imageFormats+" image")
}

// validBase64 reports whether s is standard base64 (A-Z a-z 0-9 + /), with up to two '=' only at the end, and a
// length a real encoding can have. No whitespace, no URL-safe alphabet.
func validBase64(s string) bool {
	body := strings.TrimRight(s, "=")
	pad := len(s) - len(body)
	if len(body) == 0 || pad > 2 || len(body)%4 == 1 || (pad > 0 && len(s)%4 != 0) {
		return false
	}
	for i := 0; i < len(body); i++ {
		if !b64[body[i]] {
			return false
		}
	}
	return true
}

var b64 = func() (t [256]bool) {
	for _, c := range "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/" {
		t[c] = true
	}
	return
}()

// sniffImage names the format from the first bytes; ok is true when the engine decodes it.
func sniffImage(b []byte) (format string, ok bool) {
	has := func(off int, sig string) bool { return len(b) >= off+len(sig) && string(b[off:off+len(sig)]) == sig }
	switch {
	case has(0, "\x89PNG\r\n\x1a\n"):
		return "PNG", true
	case has(0, "\xff\xd8\xff"):
		return "JPEG", true
	case has(0, "GIF87a"), has(0, "GIF89a"):
		return "GIF", true
	case has(0, "BM"):
		return "BMP", true
	case has(0, "RIFF") && has(8, "WEBP"):
		return "WebP", false
	case has(4, "ftypavif"), has(4, "ftypavis"):
		return "AVIF", false
	case has(4, "ftyp"):
		return "HEIC/HEIF", false
	case has(0, "II*\x00"), has(0, "MM\x00*"):
		return "TIFF", false
	case has(0, "\x00\x00\x01\x00"):
		return "ICO", false
	case has(0, "<svg"), has(0, "<?xml"):
		return "SVG", false
	}
	return "", false
}
