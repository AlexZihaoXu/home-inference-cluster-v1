// Package saved empties the folder in which an engine that is no longer used kept conversations.
//
// Each engine only knows its own folder. After a change of engines a deletion therefore no longer reaches what the other
// one saved, so all of that has to go. Only files are removed whose names are the engine's own, only in the folder that
// the configuration names, and no link is followed. Errors never name a file.
package saved

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"os/user"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"syscall"
)

// kind says what an engine writes into its folder.
type kind struct {
	lock  string         // the engine holds a lock on this file while it runs; it's empty and stays
	files *regexp.Regexp // in the folder itself
	dirs  *regexp.Regexp // folders in it, or nil
	in    *regexp.Regexp // files in those
}

var kinds = map[string]kind{
	"strata": {
		lock: ".lock",
		dirs: regexp.MustCompile(`^v[0-9]+-[0-9a-f]{16}$`),
		in:   regexp.MustCompile(`^(n-[0-9a-f]{32}\.(kv|st|pn|ow)|identity\.txt|\.(n-[0-9a-f]{32}\.(kv|st|pn|ow)(\.[0-9a-f]{16})?|identity\.txt)\.tmp)$`),
	},
	"pyroclast": {
		lock:  "lock",
		files: regexp.MustCompile(`^(key|(tmp-)?([0-9a-f]{32}\.(kv|st)|c-[0-9a-f]{32}))$`),
	},
}

// Result counts what was done.
type Result struct {
	Files int   // removed
	Bytes int64 // that they had
	Other int   // names that aren't the engine's, or aren't plain files: left alone
}

// CheckPath refuses folders that can't be an engine's own: whatever isn't absolute, the root and what lies directly in
// it, and a home folder or one that contains it.
func CheckPath(dir string) error {
	if !filepath.IsAbs(dir) {
		return errors.New("must be an absolute path")
	}
	dir = filepath.Clean(dir)
	if strings.Count(dir, "/") < 2 {
		return errors.New("must be a folder of its own, not the root or a folder directly in it")
	}
	homes := []string{"/root"}
	if h, err := os.UserHomeDir(); err == nil {
		homes = append(homes, h)
	}
	if u, err := user.LookupId(strconv.Itoa(os.Getuid())); err == nil {
		homes = append(homes, u.HomeDir)
	}
	for _, h := range homes {
		if filepath.IsAbs(h) && filepath.Clean(h) != "/" && Within(h, dir) {
			return errors.New("must be a folder of its own, not a home folder or one that contains it")
		}
	}
	return nil
}

// Within says whether path is dir or lies in it, by their names.
func Within(path, dir string) bool {
	r, err := filepath.Rel(dir, path)
	return err == nil && r != ".." && !strings.HasPrefix(r, "../")
}

// Empty removes what the engine of this name saved in dir. inUse is the folder of the engine that runs now, or "". A
// folder that isn't there is empty. After an error the rest has been tried as well, and the Result counts what is gone.
func Empty(engine, dir, inUse string) (Result, error) {
	var res Result
	k, ok := kinds[engine]
	if !ok {
		return res, fmt.Errorf("no engine %q", engine)
	}
	if err := CheckPath(dir); err != nil {
		return res, err
	}
	dir = filepath.Clean(dir)
	real, err := filepath.EvalSymlinks(dir)
	if errors.Is(err, fs.ErrNotExist) {
		if _, err := os.Lstat(dir); err == nil {
			return res, errors.New("the folder is a link, or lies behind one")
		}
		return res, nil
	}
	if err != nil {
		return res, plain(err)
	}
	if real != dir {
		return res, errors.New("the folder is a link, or lies behind one")
	}
	if inUse != "" {
		used, err := filepath.EvalSymlinks(inUse)
		if err != nil {
			used = filepath.Clean(inUse) // not there yet
		}
		if Within(used, dir) || Within(dir, used) {
			return res, errors.New("the folder is the one in use, or one lies in the other")
		}
	}
	root, err := openOwn(func() (fs.FileInfo, error) { return os.Lstat(dir) }, func() (*os.Root, error) { return os.OpenRoot(dir) })
	if err != nil {
		return res, err
	}
	defer root.Close()
	unlock, err := lock(root, k.lock)
	if err != nil {
		return res, err
	}
	defer unlock()

	var errs []error
	names, err := list(root)
	if err != nil {
		return res, err
	}
	for _, n := range names {
		switch {
		case n == k.lock:
		case k.files != nil && k.files.MatchString(n):
			errs = append(errs, remove(root, n, &res))
		case k.dirs != nil && k.dirs.MatchString(n):
			errs = append(errs, emptyDir(root, n, k.in, &res))
		default:
			res.Other++
		}
	}
	errs = append(errs, flush(root))
	n, first := 0, error(nil)
	for _, e := range errs {
		if e != nil {
			if n++; first == nil {
				first = e
			}
		}
	}
	if n > 0 {
		return res, fmt.Errorf("%d steps failed, the first with: %w", n, first)
	}
	return res, nil
}

// emptyDir removes the files of one folder within the engine's, and the folder when nothing is left.
func emptyDir(root *os.Root, name string, own *regexp.Regexp, res *Result) error {
	if st, err := root.Lstat(name); err == nil && !st.IsDir() {
		res.Other++
		return nil
	}
	sub, err := openOwn(func() (fs.FileInfo, error) { return root.Lstat(name) }, func() (*os.Root, error) { return root.OpenRoot(name) })
	if err != nil {
		return err
	}
	defer sub.Close()
	names, err := list(sub)
	if err != nil {
		return err
	}
	var first error
	other := res.Other
	for _, n := range names {
		if !own.MatchString(n) {
			res.Other++
			continue
		}
		if err := remove(sub, n, res); err != nil && first == nil {
			first = err
		}
	}
	if err := flush(sub); err != nil && first == nil {
		first = err
	}
	if first == nil && res.Other == other {
		first = plain(root.Remove(name))
	}
	return first
}

// openOwn opens a folder and makes sure that it is the one that look saw, a real folder of this account that nobody else
// can write to.
func openOwn(look func() (fs.FileInfo, error), open func() (*os.Root, error)) (*os.Root, error) {
	st, err := look()
	if err != nil {
		return nil, plain(err)
	}
	if !st.IsDir() {
		return nil, errors.New("it is not a folder")
	}
	if s, ok := st.Sys().(*syscall.Stat_t); !ok || int(s.Uid) != os.Geteuid() {
		return nil, errors.New("the folder belongs to another account")
	}
	if st.Mode().Perm()&0o022 != 0 {
		return nil, errors.New("others can write to the folder")
	}
	r, err := open()
	if err != nil {
		return nil, plain(err)
	}
	if now, err := r.Stat("."); err != nil || !os.SameFile(st, now) {
		r.Close()
		return nil, errors.New("the folder changed meanwhile")
	}
	return r, nil
}

// lock takes the engine's own lock, so that nothing is removed under an engine that still runs.
func lock(root *os.Root, name string) (func(), error) {
	st, err := root.Lstat(name)
	if errors.Is(err, fs.ErrNotExist) {
		return func() {}, nil
	}
	if err != nil {
		return nil, plain(err)
	}
	if !st.Mode().IsRegular() {
		return nil, errors.New("its lock is not a plain file")
	}
	f, err := root.OpenFile(name, os.O_RDWR|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return nil, plain(err)
	}
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		f.Close()
		return nil, errors.New("an engine still uses the folder")
	}
	return func() { f.Close() }, nil
}

func list(root *os.Root) ([]string, error) {
	d, err := root.Open(".")
	if err != nil {
		return nil, plain(err)
	}
	defer d.Close()
	names, err := d.Readdirnames(-1)
	return names, plain(err)
}

func remove(root *os.Root, name string, res *Result) error {
	st, err := root.Lstat(name)
	if err != nil {
		return plain(err)
	}
	if !st.Mode().IsRegular() {
		res.Other++
		return nil
	}
	if err := root.Remove(name); err != nil {
		return plain(err)
	}
	res.Files++
	res.Bytes += st.Size()
	return nil
}

// flush makes sure that what was removed stays so after a power cut.
func flush(root *os.Root) error {
	d, err := root.Open(".")
	if err != nil {
		return plain(err)
	}
	defer d.Close()
	return plain(d.Sync())
}

// plain takes the file's name out of an error.
func plain(err error) error {
	var p *fs.PathError
	if errors.As(err, &p) {
		return p.Err
	}
	return err
}
