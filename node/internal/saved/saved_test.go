package saved

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
	"syscall"
	"testing"
)

const id = "0123456789abcdef0123456789abcdef"

// What each engine writes, by the names in its source.
var own = map[string][]string{
	"strata": {"v3-0123456789abcdef/n-" + id + ".kv", "v3-0123456789abcdef/n-" + id + ".st", "v3-0123456789abcdef/n-" + id + ".pn",
		"v3-0123456789abcdef/n-" + id + ".ow", "v3-0123456789abcdef/identity.txt", "v3-0123456789abcdef/.identity.txt.tmp",
		"v3-0123456789abcdef/.n-" + id + ".ow.tmp", "v3-0123456789abcdef/.n-" + id + ".kv.0123456789abcdef.tmp", "v12-fedcba9876543210/n-" + id + ".kv"},
	"pyroclast": {id + ".kv", id + ".st", "c-" + id, "key", "tmp-" + id + ".kv", "tmp-" + id + ".st", "tmp-c-" + id},
}

// Names that look alike but are nobody's or the other engine's.
var foreign = map[string][]string{
	"strata": {"notes.txt", "n-" + id + ".kv", id + ".kv", "key", "c-" + id, "v3-0123/n-" + id + ".kv", "v3-0123456789abcdef.bak/n-" + id + ".kv",
		"v3-0123456789abcdef/photo.jpg", "v3-0123456789abcdef/" + id + ".kv", "v3-0123456789abcdef/n-" + id + ".kv.old", "v3-0123456789abcdef/deeper/n-" + id + ".kv"},
	"pyroclast": {"notes.txt", "n-" + id + ".kv", strings.ToUpper(id) + ".kv", id + ".kv.old", id[1:] + ".kv", "c-" + id + "0", "key.pem", "tmp-notes",
		"deeper/" + id + ".kv", "v3-0123456789abcdef/n-" + id + ".kv"},
}

func put(t *testing.T, dir string, names ...string) {
	t.Helper()
	for _, n := range names {
		p := filepath.Join(dir, n)
		if err := os.MkdirAll(filepath.Dir(p), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte("12345"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
}

// folder makes a folder of its own, by its real name.
func folder(t *testing.T) string {
	t.Helper()
	d, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	d = filepath.Join(d, "chats")
	if err := os.Mkdir(d, 0o700); err != nil {
		t.Fatal(err)
	}
	return d
}

func files(t *testing.T, dir string) []string {
	t.Helper()
	var out []string
	err := filepath.WalkDir(dir, func(p string, d os.DirEntry, err error) error {
		if err == nil && !d.IsDir() {
			r, _ := filepath.Rel(dir, p)
			out = append(out, r)
		}
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	slices.Sort(out)
	return out
}

func sorted(s []string) []string { s = slices.Clone(s); slices.Sort(s); return s }

func TestOnlyTheEnginesOwnFilesGo(t *testing.T) {
	for engine, names := range own {
		d := folder(t)
		put(t, d, kinds[engine].lock)
		put(t, d, names...)
		r, err := Empty(engine, d, "")
		if err != nil || r != (Result{Files: len(names), Bytes: int64(5 * len(names))}) {
			t.Errorf("%s: %+v %v", engine, r, err)
		}
		if left, _ := os.ReadDir(d); len(left) != 1 || left[0].Name() != kinds[engine].lock {
			t.Errorf("%s: %v is left", engine, left)
		}
		// nothing to do, and once more with what isn't the engine's
		if r, err := Empty(engine, d, ""); err != nil || r != (Result{}) {
			t.Errorf("%s, again: %+v %v", engine, r, err)
		}
		os.Remove(filepath.Join(d, kinds[engine].lock))
		put(t, d, foreign[engine]...)
		put(t, d, names...)
		r, err = Empty(engine, d, "")
		if err != nil || r.Files != len(names) || r.Other == 0 {
			t.Errorf("%s, with others' files: %+v %v", engine, r, err)
		}
		if got := files(t, d); !slices.Equal(got, sorted(foreign[engine])) {
			t.Errorf("%s: left\n%q\nwant\n%q", engine, got, sorted(foreign[engine]))
		}
	}
}

func TestLinksAreNotFollowed(t *testing.T) {
	for engine, names := range own {
		d, out := folder(t), folder(t)
		put(t, out, names...)
		want := files(t, out)
		link := func(to, from string) {
			t.Helper()
			if err := os.Symlink(to, from); err != nil {
				t.Fatal(err)
			}
		}
		// links with the engine's own names, to a file and to a folder
		if engine == "strata" {
			link(filepath.Join(out, "v3-0123456789abcdef"), filepath.Join(d, "v3-0123456789abcdef"))
			put(t, d, "v4-0123456789abcdef/identity.txt")
			link(filepath.Join(out, names[0]), filepath.Join(d, "v4-0123456789abcdef", "n-"+id+".kv"))
		} else {
			link(out, filepath.Join(d, id+".kv"))
			link(filepath.Join(out, names[0]), filepath.Join(d, "c-"+id))
		}
		if r, err := Empty(engine, d, ""); err != nil || r.Other != 2 {
			t.Errorf("%s: %+v %v", engine, r, err)
		}
		// the folder itself is a link, or one above it, or one that leads nowhere
		up := folder(t)
		link(out, filepath.Join(up, "a"))
		link(filepath.Dir(out), filepath.Join(up, "b"))
		link(filepath.Join(up, "none"), filepath.Join(up, "c"))
		for _, p := range []string{"a", "b/chats", "c"} {
			if r, err := Empty(engine, filepath.Join(up, p), ""); err == nil || !strings.Contains(err.Error(), "link") || r.Files != 0 {
				t.Errorf("%s, folder %s: %+v %v", engine, p, r, err)
			}
		}
		// a lock that is a link
		put(t, d, names[len(names)-1])
		link(filepath.Join(out, names[0]), filepath.Join(d, kinds[engine].lock))
		if r, err := Empty(engine, d, ""); err == nil || r.Files != 0 {
			t.Errorf("%s, lock: %+v %v", engine, r, err)
		}
		if got := files(t, out); !slices.Equal(got, want) {
			t.Errorf("%s: files behind a link are gone: %q", engine, got)
		}
	}
}

func TestWrongFolders(t *testing.T) {
	home := folder(t)
	t.Setenv("HOME", home)
	put(t, home, own["pyroclast"]...)
	want := files(t, home)
	for _, p := range []string{"", "/", "//", "/.", "/home", "/var", "/tmp/..", "chats", "./chats", "/root", home, home + "/", home + "/x/..", filepath.Dir(home)} {
		if CheckPath(p) == nil {
			t.Errorf("%q passed", p)
		}
		for engine := range kinds {
			if r, err := Empty(engine, p, ""); err == nil || r != (Result{}) {
				t.Errorf("%s in %q: %+v %v", engine, p, r, err)
			}
		}
	}
	if err := CheckPath("/var/lib/inference-node/chats"); err != nil {
		t.Error(err)
	}
	if err := CheckPath(filepath.Join(home, ".cache", "chats")); err != nil {
		t.Error(err)
	}
	if got := files(t, home); !slices.Equal(got, want) {
		t.Fatalf("a home folder lost files: %q", got)
	}
	if _, err := Empty("other", filepath.Join(home, "chats"), ""); err == nil {
		t.Error("an engine that doesn't exist")
	}
	if r, err := Empty("strata", filepath.Join(home, "none", "chats"), ""); err != nil || r != (Result{}) {
		t.Errorf("a folder that isn't there: %+v %v", r, err)
	}
}

func TestNotTheFolderInUse(t *testing.T) {
	d := folder(t)
	put(t, d, own["pyroclast"]...)
	put(t, d, "in/"+id+".kv")
	link := filepath.Join(filepath.Dir(d), "link")
	if err := os.Symlink(d, link); err != nil {
		t.Fatal(err)
	}
	n := len(files(t, d))
	for _, used := range []string{d, d + "/", d + "/in", filepath.Dir(d), link, d + "/not-there-yet"} {
		if r, err := Empty("pyroclast", d, used); err == nil || r.Files != 0 {
			t.Errorf("in use %q: %+v %v", used, r, err)
		}
	}
	if len(files(t, d)) != n {
		t.Fatal("files are gone")
	}
	if r, err := Empty("pyroclast", d, d+"-2"); err != nil || r.Files != len(own["pyroclast"]) {
		t.Fatalf("a folder beside it: %+v %v", r, err)
	}
}

func TestNotUnderAnEngineThatRuns(t *testing.T) {
	for engine, names := range own {
		d := folder(t)
		put(t, d, names...)
		f, err := os.OpenFile(filepath.Join(d, kinds[engine].lock), os.O_RDWR|os.O_CREATE, 0o600)
		if err != nil {
			t.Fatal(err)
		}
		if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX); err != nil {
			t.Fatal(err)
		}
		if r, err := Empty(engine, d, ""); err == nil || !strings.Contains(err.Error(), "still uses") || r.Files != 0 {
			t.Errorf("%s: %+v %v", engine, r, err)
		}
		f.Close()
		if r, err := Empty(engine, d, ""); err != nil || r.Files != len(names) {
			t.Errorf("%s, after it ended: %+v %v", engine, r, err)
		}
	}
}

func TestWhatCannotBeRemovedIsSaid(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Skip("root may do everything")
	}
	d := folder(t)
	put(t, d, "v1-0123456789abcdef/n-"+id+".kv", "v2-0123456789abcdef/n-"+id+".kv")
	locked := filepath.Join(d, "v1-0123456789abcdef")
	os.Chmod(locked, 0o500)
	t.Cleanup(func() { os.Chmod(locked, 0o700) })
	r, err := Empty("strata", d, "")
	if err == nil || r.Files != 1 || strings.Contains(err.Error(), id) || strings.Contains(err.Error(), "0123456789abcdef") {
		t.Fatalf("the rest goes, and the error names no file: %+v %v", r, err)
	}
	// a folder that others can write to
	os.Chmod(locked, 0o700)
	os.Chmod(d, 0o777)
	if r, err := Empty("strata", d, ""); err == nil || r.Files != 0 {
		t.Fatalf("%+v %v", r, err)
	}
}
