// The converter (INF-19, docs/web-documents.md): turns documents into text and their pages into pictures for the web server, and
// knows nothing else: no names, no chats, no keys, no internet. Only the web server reaches it, over a network of their own.
//
//	POST /read                                       the text of a document, by pages, sheets, slides, chapters or files
//	POST /view?n=3&n=4[&area=0.5,0,0.5,0.25]         pages of a PDF, or the pictures inside of another document
//
// The body is the file. The answer is a line of JSON and then bytes, whose sizes the line gives, or {"error":"password"}.
// Each file is read in a process of its own, closed off (box.go), that ends at its limit; its folder goes with it.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"
)

const (
	address = ":8492"
	maxFile = 31 << 20
	atOnce  = 2
	// How long one waits for a free place. The web server has the real queue.
	patience = 5 * time.Second
)

// Wall clock for one job. The processor's time has limits of its own (box.go).
var limits = map[string]time.Duration{"read": 45 * time.Second, "view": 40 * time.Second, "probe": 10 * time.Second}

func main() {
	log.SetFlags(0)
	args := os.Args[1:]
	if len(args) == 0 {
		args = []string{"serve"}
	}
	switch args[0] {
	case "serve":
		log.Fatal(serve())
	case "health":
		c := http.Client{Timeout: 2 * time.Second}
		if r, err := c.Get("http://127.0.0.1" + address + "/healthz"); err != nil || r.StatusCode != 200 {
			os.Exit(1)
		}
	case "box": // box <job> <its arguments>: closes this process off, then does the job
		log.Fatal(box(args[1:]))
	case "limit": // limit <seconds> <MiB> <program> <its arguments>
		log.Fatal(limit(args[1:]))
	case "job":
		os.Exit(job(args[1:]))
	case "nothing": // for probe
	default:
		log.Fatal("convert serve | health")
	}
}

type server struct {
	places chan struct{}
}

func serve() error {
	s := &server{places: make(chan struct{}, atOnce)}
	// The box is tried before anyone's file goes in: a kernel without one of its parts must not go unnoticed.
	said, why := s.run(context.Background(), "probe", nil, nil)
	if why != "" {
		return fmt.Errorf("convert: the box doesn't work here: %s", why)
	}
	line, _ := io.ReadAll(said)
	said.Close()
	if string(line) != "closed" {
		return fmt.Errorf("convert: the box isn't closed, so no file will be read: %s", line)
	}
	l, err := net.Listen("tcp", address)
	if err != nil {
		return err
	}
	// From here on this program can only answer.
	if err := noNewConnections(); err != nil {
		return err
	}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) { io.WriteString(w, "ok") })
	for _, op := range []string{"read", "view"} {
		mux.HandleFunc("POST /"+op, func(w http.ResponseWriter, r *http.Request) { s.answer(w, r, op) })
	}
	h := &http.Server{Handler: mux, ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 60 * time.Second, WriteTimeout: 120 * time.Second, IdleTimeout: 60 * time.Second, MaxHeaderBytes: 16 << 10}
	stop, cancel := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT)
	defer cancel()
	go func() {
		<-stop.Done()
		h.Close()
	}()
	log.Print("convert: ready, the box is closed")
	if err := h.Serve(l); !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	os.Exit(0)
	return nil
}

var status = map[string]int{"busy": 429, "request": 400, "failed": 500}

func (s *server) answer(w http.ResponseWriter, r *http.Request, op string) {
	began := time.Now()
	w.Header().Set("Content-Type", "application/octet-stream")
	why := "request"
	var out *os.File
	if args, ok := arguments(op, r.URL.Query()); ok {
		select {
		case s.places <- struct{}{}:
			defer func() { <-s.places }()
			out, why = s.run(r.Context(), op, args, http.MaxBytesReader(w, r.Body, maxFile))
		case <-time.After(patience):
			why = "busy"
		case <-r.Context().Done():
			return
		}
	}
	if why != "" {
		code := status[why]
		if code == 0 {
			code = 422
		}
		w.WriteHeader(code)
		json.NewEncoder(w).Encode(map[string]string{"error": why})
	} else {
		defer out.Close()
		if st, err := out.Stat(); err == nil {
			w.Header().Set("Content-Length", strconv.FormatInt(st.Size(), 10))
		}
		io.Copy(w, out)
		why = "ok"
	}
	// Nothing about the file itself, only how it went.
	log.Printf("%s %s %d ms", op, why, time.Since(began).Milliseconds())
}

// run does one job in a folder and a process of its own, and leaves neither behind.
func (s *server) run(ctx context.Context, op string, args []string, body io.Reader) (*os.File, string) {
	dir, err := os.MkdirTemp("", "job-")
	if err != nil {
		return nil, "failed"
	}
	defer func() {
		os.Chmod(dir, 0o700) // the job owns it and may have locked it
		if err := os.RemoveAll(dir); err != nil {
			log.Print("convert: a job's folder could not be removed")
		}
	}()
	if body != nil {
		in, err := os.OpenFile(filepath.Join(dir, "in"), os.O_CREATE|os.O_WRONLY, 0o600)
		if err != nil {
			return nil, "failed"
		}
		_, err = io.Copy(in, body)
		in.Close()
		var over *http.MaxBytesError
		if errors.As(err, &over) {
			return nil, "large"
		} else if err != nil {
			return nil, "request"
		}
	}
	out, err := os.OpenFile(filepath.Join(dir, "out"), os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return nil, "failed"
	}
	ctx, cancel := context.WithTimeout(ctx, limits[op])
	defer cancel()
	cmd := exec.Command(self(), append([]string{"box", op}, args...)...)
	cmd.Dir, cmd.Stdout, cmd.Env = dir, out, []string{}
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	if err := cmd.Start(); err != nil {
		out.Close()
		return nil, "failed"
	}
	ended, killed := make(chan struct{}), make(chan bool)
	go func() {
		late := false
		select {
		case <-ctx.Done():
			late = true
		case <-ended:
		}
		// The whole group, also what a program of the job left running. (In the box nothing can leave the group.)
		syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
		killed <- late
	}()
	waitFor(cmd.Process.Pid) // its number stays taken until Wait, so the group killed is the right one
	close(ended)
	late := <-killed
	err = cmd.Wait()
	if err == nil && !late {
		if _, err = out.Seek(0, io.SeekStart); err == nil {
			return out, ""
		}
	}
	defer out.Close()
	if late {
		return nil, "late"
	}
	return nil, reason(cmd.ProcessState, out)
}

// reason says why a job ended badly: in its own words if it had some, or else by how it ended.
func reason(p *os.ProcessState, out *os.File) string {
	ws, _ := p.Sys().(syscall.WaitStatus)
	if ws.Exited() && ws.ExitStatus() == endedWithWord {
		word := make([]byte, 32)
		n, _ := out.ReadAt(word, 0)
		if words[trouble(word[:n])] {
			return string(word[:n])
		}
	}
	if ws.Signaled() && ws.Signal() == syscall.SIGXCPU {
		return "late"
	}
	return "large" // killed for its memory, or Go gave up because there was no more
}

// arguments takes the few things that can be asked for, as numbers, never as text that goes on to a program.
func arguments(op string, q url.Values) ([]string, bool) {
	if op == "read" {
		return nil, true
	}
	area := []string{"0", "0", "1", "1"}
	if q.Get("area") != "" {
		area = strings.Split(q.Get("area"), ",")
	}
	if _, ok := parseArea(area); !ok || len(q["n"]) == 0 || len(q["n"]) > maxView {
		return nil, false
	}
	for _, n := range q["n"] {
		if v, err := strconv.Atoi(n); err != nil || v < 1 || v > 1_000_000 || strconv.Itoa(v) != n {
			return nil, false
		}
	}
	return append(area, q["n"]...), true
}
