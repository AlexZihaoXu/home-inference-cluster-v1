package server

import (
	"encoding/base64"
	"testing"
)

func TestValidBase64(t *testing.T) {
	good := []string{"QQ==", "QUI=", "QUJD", "QQ", "QUI", "iVBORw0KGgo+/A=="}
	bad := []string{"", "=", "Q", "Q===", "QQ=", "QQ==QQ==", "QU JD", "QUJD\n", "QU-_", "QUJD=", "Q=Q="}
	for _, s := range good {
		if !validBase64(s) {
			t.Errorf("%q should be valid", s)
		}
	}
	for _, s := range bad {
		if validBase64(s) {
			t.Errorf("%q should be invalid", s)
		}
	}
}

func TestCheckDataURL(t *testing.T) {
	enc := base64.StdEncoding.EncodeToString
	raw := base64.RawStdEncoding.EncodeToString
	cases := map[string]string{ // url -> code ("" = accepted)
		"data:image/png;base64," + enc([]byte("\x89PNG\r\n\x1a\n")):                   "",
		"DATA:IMAGE/PNG;BASE64," + enc([]byte("\x89PNG\r\n\x1a\nmore bytes here!!!")): "",
		"data:image/gif;base64," + raw([]byte("GIF89a\x01")):                          "", // unpadded
		"data:image/bmp;base64," + enc([]byte("BM")):                                  "",
		"data:image/jpg;base64," + enc([]byte("\xff\xd8\xff")):                        "",
		"data:image/png;base64," + enc([]byte("\x89PNG\r\n\x1a")):                     "invalid_image", // cut signature
		"data:image/png;base64," + enc([]byte("II*\x00rest")):                         "unsupported_image_format",
		"data:image/png;base64," + enc([]byte("\x00\x00\x00\x1cftypavif")):            "unsupported_image_format",
		"data:image/png;name=x.png;base64," + enc([]byte("BM")):                       "invalid_image",
		"data:image/avif;base64,AAAA":                                                 "unsupported_image_format",
		"data:image/tiff;base64,AAAA":                                                 "unsupported_image_format",
		"data:;base64,AAAA":                                                           "unsupported_image_format",
		"data:image/png;base64":                                                       "remote_image_not_allowed", // no comma: not a data URL
		"//example.com/a.png":                                                         "remote_image_not_allowed",
		"":                                                                            "invalid_image",
	}
	for url, want := range cases {
		e := checkDataURL(url, "p")
		got := ""
		if e != nil {
			got = e.Code
		}
		if got != want {
			t.Errorf("%.60q: got %q, want %q (%v)", url, got, want, e)
		}
	}
}
