// Command node is the compute node: it runs one inference engine and serves the node API.
//
//	node serve [-config FILE]       run the node
//	node keygen [-role both|inference|admin]
//	                                make random keys; prints each key once, and the config entries (hashes only)
//	node hash-key -role ROLE -name NAME
//	                                read a key you chose from stdin and print its config entry
//	node version
package main

import (
	"bufio"
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/AlexZihaoXu/inference-v1/node/internal/auth"
	"github.com/AlexZihaoXu/inference-v1/node/internal/config"
	"github.com/AlexZihaoXu/inference-v1/node/internal/engine"
	"github.com/AlexZihaoXu/inference-v1/node/internal/engine/strata"
	"github.com/AlexZihaoXu/inference-v1/node/internal/logbuf"
	"github.com/AlexZihaoXu/inference-v1/node/internal/models"
	"github.com/AlexZihaoXu/inference-v1/node/internal/server"
	"github.com/AlexZihaoXu/inference-v1/node/internal/stats"
	"github.com/AlexZihaoXu/inference-v1/node/internal/watchdog"
)

// Version of the node; set with -ldflags "-X main.Version=..." in releases.
var Version = "0.1.0"

func main() {
	if len(os.Args) < 2 {
		usage()
	}
	var err error
	switch os.Args[1] {
	case "serve":
		err = serve(os.Args[2:])
	case "keygen":
		err = keygen(os.Args[2:], os.Stdout)
	case "hash-key":
		err = hashKey(os.Args[2:], os.Stdin, os.Stdout)
	case "version":
		fmt.Println("inference-node", Version)
	default:
		usage()
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "error:", err)
		os.Exit(1)
	}
}

func usage() {
	fmt.Fprintln(os.Stderr, "usage: node serve [-config FILE] | keygen [-role both|inference|admin] | hash-key -role ROLE -name NAME | version")
	os.Exit(2)
}

func defaultConfigPath() string {
	dir, err := os.UserConfigDir()
	if err != nil {
		dir = "."
	}
	return filepath.Join(dir, "inference-node", "config.json")
}

type keyEntry struct {
	Name   string `json:"name"`
	Role   string `json:"role"`
	SHA256 string `json:"sha256"`
}

func keygen(args []string, out io.Writer) error {
	fs := flag.NewFlagSet("keygen", flag.ContinueOnError)
	role := fs.String("role", "both", "both, inference or admin")
	if err := fs.Parse(args); err != nil {
		return err
	}
	var roles []auth.Role
	switch *role {
	case "both":
		roles = []auth.Role{auth.RoleInference, auth.RoleAdmin}
	case "inference":
		roles = []auth.Role{auth.RoleInference}
	case "admin":
		roles = []auth.Role{auth.RoleAdmin}
	default:
		return errors.New("-role must be both, inference or admin")
	}
	var entries []keyEntry
	fmt.Fprintln(out, "Keys (shown once; give them to the web UI, store them nowhere else):")
	for _, r := range roles {
		k, err := auth.Generate(r)
		if err != nil {
			return err
		}
		fmt.Fprintf(out, "  %-9s %s\n", r, k)
		entries = append(entries, keyEntry{Name: "webui-" + r.String(), Role: r.String(), SHA256: auth.Hash(k)})
	}
	b, _ := json.MarshalIndent(entries, "", "  ")
	fmt.Fprintf(out, "\nConfig \"keys\" entries (hashes only):\n%s\n", b)
	return nil
}

func hashKey(args []string, in io.Reader, out io.Writer) error {
	fs := flag.NewFlagSet("hash-key", flag.ContinueOnError)
	role := fs.String("role", "", "inference or admin")
	name := fs.String("name", "", "name for the key in the config")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if auth.ParseRole(*role) == auth.RoleNone || *name == "" {
		return errors.New("-role (inference or admin) and -name are required")
	}
	line, err := bufio.NewReader(io.LimitReader(in, 4096)).ReadString('\n')
	if err != nil && err != io.EOF {
		return err
	}
	key := strings.TrimRight(line, "\r\n")
	if err := auth.CheckChosenKey(key); err != nil {
		return err
	}
	b, _ := json.MarshalIndent(keyEntry{Name: *name, Role: *role, SHA256: auth.Hash(key)}, "", "  ")
	fmt.Fprintln(out, string(b))
	return nil
}

func serve(args []string) error {
	fs := flag.NewFlagSet("serve", flag.ContinueOnError)
	cfgPath := fs.String("config", defaultConfigPath(), "configuration file")
	if err := fs.Parse(args); err != nil {
		return err
	}
	cfg, err := config.Load(*cfgPath)
	if err != nil {
		return err
	}
	logs := logbuf.New(2000)
	level := map[string]slog.Level{"debug": slog.LevelDebug, "info": slog.LevelInfo, "warn": slog.LevelWarn, "error": slog.LevelError}[cfg.Log.Level]
	log := slog.New(slog.NewJSONHandler(io.MultiWriter(os.Stderr, logs.Writer("node")), &slog.HandlerOptions{Level: level}))
	slog.SetDefault(log)

	n, err := Build(cfg, logs, log, true)
	if err != nil {
		return err
	}
	stop := make(chan struct{})
	go n.Stats.Run(stop)
	go n.Watchdog.Run(stop)
	if cfg.Engine.Autostart {
		if err := n.Engine.Start(); err != nil {
			log.Error("autostart failed", "error", err.Error())
		}
	}

	srv := &http.Server{
		Handler:           n.Server.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       120 * time.Second,
		MaxHeaderBytes:    64 << 10,
		ErrorLog:          slog.NewLogLogger(log.Handler(), slog.LevelWarn),
	}
	addr := net.JoinHostPort(cfg.Listen.Address, strconv.Itoa(cfg.Listen.Port))
	ln, err := net.Listen("tcp", addr)
	if err != nil {
		return err
	}
	if cfg.Listen.TLSCert != "" {
		cert, err := tls.LoadX509KeyPair(cfg.Listen.TLSCert, cfg.Listen.TLSKey)
		if err != nil {
			return err
		}
		ln = tls.NewListener(ln, &tls.Config{Certificates: []tls.Certificate{cert}, MinVersion: tls.VersionTLS12})
	}
	log.Info("node listening", "address", addr, "tls", cfg.Listen.TLSCert != "", "version", Version)
	errc := make(chan error, 1)
	go func() { errc <- srv.Serve(ln) }()

	sig := make(chan os.Signal, 1)
	signal.Notify(sig, syscall.SIGINT, syscall.SIGTERM)
	select {
	case s := <-sig:
		log.Info("shutting down", "signal", s.String())
	case err := <-errc:
		log.Error("server stopped", "error", err.Error())
	}
	n.Engine.Shutdown(30 * time.Second)
	close(stop)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_ = srv.Shutdown(ctx)
	return nil
}

// Node is the wired-up node, also used by tests.
type Node struct {
	Server   *server.Server
	Engine   *engine.Manager
	Watchdog *watchdog.Watchdog
	Stats    *stats.Collector
}

// Build wires the parts together from a checked configuration.
func Build(cfg *config.Config, logs *logbuf.Buffer, log *slog.Logger, versionProbe bool) (*Node, error) {
	var ms []*models.Model
	weightFP := map[string]string{}
	for _, mc := range cfg.Models {
		m, err := models.FromConfig(mc)
		if err != nil {
			return nil, err
		}
		fp, err := m.WeightsFingerprint()
		if err != nil {
			return nil, fmt.Errorf("model %s: weights or mmproj: %w", m.ID, err)
		}
		ms = append(ms, m)
		weightFP[m.ID] = fp
	}
	if len(ms) != 1 {
		return nil, errors.New("the strata adapter serves exactly one model; list one in models")
	}
	ad := strata.New(strata.Options{
		Binary: cfg.Engine.Binary, Env: cfg.Engine.Env, WorkDir: cfg.Engine.WorkDir, Port: cfg.Engine.InternalPort,
		CkptDir: cfg.Engine.CkptDir, MinDiskGiB: cfg.Watchdog.MinDiskGiB,
		ModelID: ms[0].ID, Weights: ms[0].Weights, Mmproj: ms[0].Mmproj, VersionProbe: versionProbe,
	})
	initial, errs := ad.Schema().Validate(cfg.Engine.Settings, true)
	if len(errs) == 0 {
		errs = ad.Check(initial)
	}
	if len(errs) > 0 {
		return nil, fmt.Errorf("engine.settings: %v", errs)
	}
	store, err := config.OpenStore(cfg.StateDir, initial)
	if err != nil {
		return nil, err
	}
	// Settings saved by an older node may lack new fields: fill them; anything invalid is an error to fix by hand.
	st := store.Get()
	for name, s := range map[string]map[string]any{"active": st.Active, "pending": st.Pending, "last_good": st.LastGood} {
		if s == nil {
			continue
		}
		if _, errs := ad.Schema().Validate(s, true); len(errs) > 0 {
			return nil, fmt.Errorf("settings.json %s: %v (fix it, or delete the file to start from the config)", name, errs)
		}
	}
	if _, err := store.Update(func(s *config.SettingsState) error {
		s.Active, _ = ad.Schema().Validate(s.Active, true)
		if s.Pending != nil {
			s.Pending, _ = ad.Schema().Validate(s.Pending, true)
		}
		if s.LastGood != nil {
			s.LastGood, _ = ad.Schema().Validate(s.LastGood, true)
		}
		return nil
	}); err != nil {
		return nil, err
	}

	var names, hashes []string
	var roles []auth.Role
	for _, k := range cfg.Keys {
		names, roles, hashes = append(names, k.Name), append(roles, auth.ParseRole(k.Role)), append(hashes, k.SHA256)
	}
	au, err := auth.New(names, roles, hashes, cfg.Prefixes)
	if err != nil {
		return nil, err
	}
	audit, err := server.OpenAudit(cfg.StateDir)
	if err != nil {
		return nil, err
	}
	dirs := map[string]string{"root": "/", "state": cfg.StateDir}
	ckpt := cfg.CkptPath()
	if ckpt != "" {
		if _, err := os.Stat(ckpt); err == nil {
			dirs["checkpoints"] = ckpt
		} else {
			dirs["checkpoints"] = filepath.Dir(ckpt)
		}
	}
	col := stats.NewCollector(dirs, ckpt)
	mgr := &engine.Manager{
		Adapter: ad, Store: store, Logs: logs, Log: log,
		StartTimeout: time.Duration(cfg.Engine.StartTimeoutS) * time.Second,
		StopTimeout:  time.Duration(cfg.Engine.StopTimeoutS) * time.Second,
		MaxQueue:     cfg.Limits.MaxQueue, QueueTimeout: time.Duration(cfg.Limits.QueueTimeoutS) * time.Second,
	}
	wd := &watchdog.Watchdog{Limits: cfg.Watchdog, FS: col.FS, Disks: col.Disks, Engine: mgr, Log: log}
	mgr.Preflight, mgr.OnLaunch = wd.Preflight, wd.ResetBaseline
	mgr.Init()
	srv := &server.Server{Cfg: cfg, Auth: au, Models: ms, WeightFP: weightFP, Engine: mgr, Stats: col,
		Watchdog: wd, Logs: logs, Audit: audit, Log: log, Version: Version}
	return &Node{Server: srv, Engine: mgr, Watchdog: wd, Stats: col}, nil
}
