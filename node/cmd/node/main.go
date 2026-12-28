// Command node is the compute node: it runs one inference engine and serves the node API.
//
//	node serve [-config FILE]       run the node
//	node webfetch -config FILE      run the web fetcher (the optional web proxy's outgoing side; its own service)
//	node keygen [-role both|inference|admin|web]
//	                                make random keys; prints each key once, and the config entries (hashes only)
//	node hash-key -role ROLE -name NAME [-web]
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
	"runtime/debug"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/AlexZihaoXu/inference-v1/node/internal/auth"
	"github.com/AlexZihaoXu/inference-v1/node/internal/config"
	"github.com/AlexZihaoXu/inference-v1/node/internal/engine"
	"github.com/AlexZihaoXu/inference-v1/node/internal/engine/pyroclast"
	"github.com/AlexZihaoXu/inference-v1/node/internal/engine/strata"
	"github.com/AlexZihaoXu/inference-v1/node/internal/logbuf"
	"github.com/AlexZihaoXu/inference-v1/node/internal/models"
	"github.com/AlexZihaoXu/inference-v1/node/internal/saved"
	"github.com/AlexZihaoXu/inference-v1/node/internal/server"
	"github.com/AlexZihaoXu/inference-v1/node/internal/stats"
	"github.com/AlexZihaoXu/inference-v1/node/internal/threads"
	"github.com/AlexZihaoXu/inference-v1/node/internal/watchdog"
	"github.com/AlexZihaoXu/inference-v1/node/internal/webfetch"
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
	case "webfetch":
		err = webFetch(os.Args[2:])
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
	fmt.Fprintln(os.Stderr, "usage: node serve [-config FILE] | webfetch -config FILE | keygen [-role both|inference|admin|web] | hash-key -role ROLE -name NAME [-web] | version")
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
	Name        string   `json:"name"`
	Role        string   `json:"role"`
	SHA256      string   `json:"sha256"`
	Permissions []string `json:"permissions,omitempty"`
}

func keygen(args []string, out io.Writer) error {
	fs := flag.NewFlagSet("keygen", flag.ContinueOnError)
	role := fs.String("role", "both", "both, inference, admin or web")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if *role == "web" {
		k, err := auth.GenerateWeb()
		if err != nil {
			return err
		}
		fmt.Fprintln(out, "Key (shown once; give it to the web server for the web proxy, store it nowhere else):")
		fmt.Fprintf(out, "  %-9s %s\n", "web", k)
		b, _ := json.MarshalIndent([]keyEntry{{Name: "webui-web", Role: "inference", SHA256: auth.Hash(k), Permissions: []string{"web"}}}, "", "  ")
		fmt.Fprintf(out, "\nConfig \"keys\" entry (hash only):\n%s\n", b)
		return nil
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
		return errors.New("-role must be both, inference, admin or web")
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
	web := fs.Bool("web", false, "give the key the web permission (web proxy)")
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
	e := keyEntry{Name: *name, Role: *role, SHA256: auth.Hash(key)}
	if *web {
		e.Permissions = []string{"web"}
	}
	b, _ := json.MarshalIndent(e, "", "  ")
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
	// The collector lets the process grow to twice what it needs. The engine has better use for that memory: from here on it
	// collects sooner.
	debug.SetMemoryLimit(int64(cfg.Threads.MaxMiB)<<20 + 128<<20)
	stop := make(chan struct{})
	go n.Stats.Run(stop)
	go n.Server.Threads.Run(stop)
	if cfg.ProxyOnly() {
		log.Info("proxy-only node: no engine, no models, no watchdog; web proxy only")
	} else {
		go n.Watchdog.Run(stop)
	}
	emptyUnused(cfg, log)
	if cfg.Engine.Autostart && !cfg.ProxyOnly() {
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

// emptyUnused removes the conversations that the engine that isn't in use has saved: a deletion doesn't reach them any
// more. The log has only counts and bytes. When it can't be done, the node says so and goes on.
func emptyUnused(cfg *config.Config, log *slog.Logger) {
	dir := cfg.OtherCkptPath()
	if dir == "" || cfg.ProxyOnly() {
		return
	}
	name := cfg.UnusedEngine()
	r, err := saved.Empty(name, dir, cfg.CkptPath())
	if err != nil {
		log.Error("conversations saved by the engine that is not in use could NOT all be removed; deleting a conversation does not reach them (engine.other_ckpt_dir)",
			"engine", name, "error", err.Error(), "files_removed", r.Files, "bytes_removed", r.Bytes, "other_files", r.Other)
	} else if r.Files > 0 || r.Other > 0 {
		log.Info("conversations saved by the engine that is not in use were removed", "engine", name, "files_removed", r.Files, "bytes_removed", r.Bytes, "other_files", r.Other)
	}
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
	var ad engine.Adapter
	var store *config.Store
	var ms []*models.Model
	weightFP := map[string]string{}
	if cfg.ProxyOnly() {
		ad, store = engine.None{}, config.MemoryStore(map[string]any{})
	} else {
		var err error
		ad, store, ms, weightFP, err = buildEngine(cfg, versionProbe)
		if err != nil {
			return nil, err
		}
	}
	return buildRest(cfg, logs, log, ad, store, ms, weightFP)
}

// buildEngine reads the models and the adapter's settings.
func buildEngine(cfg *config.Config, versionProbe bool) (engine.Adapter, *config.Store, []*models.Model, map[string]string, error) {
	fail := func(err error) (engine.Adapter, *config.Store, []*models.Model, map[string]string, error) {
		return nil, nil, nil, nil, err
	}
	var ms []*models.Model
	weightFP := map[string]string{}
	for _, mc := range cfg.Models {
		m, err := models.FromConfig(mc)
		if err != nil {
			return fail(err)
		}
		fp, err := m.WeightsFingerprint()
		if err != nil {
			return fail(fmt.Errorf("model %s: weights or mmproj: %w", m.ID, err))
		}
		ms = append(ms, m)
		weightFP[m.ID] = fp
	}
	if len(ms) != 1 {
		return fail(errors.New("the engine serves exactly one model; list one in models"))
	}
	var ad engine.Adapter
	if e := cfg.Engine; e.Adapter == "pyroclast" {
		ad = pyroclast.New(pyroclast.Options{
			Binary: e.Binary, Env: e.Env, WorkDir: e.WorkDir, Port: e.InternalPort, DraftDir: e.DraftDir,
			CkptDir: e.CkptDir, MinDiskGiB: cfg.Watchdog.MinDiskGiB,
			ModelID: ms[0].ID, Weights: ms[0].Weights, Mmproj: ms[0].Mmproj, VersionProbe: versionProbe,
		})
	} else {
		ad = strata.New(strata.Options{
			Binary: e.Binary, Env: e.Env, WorkDir: e.WorkDir, Port: e.InternalPort,
			CkptDir: e.CkptDir, MinDiskGiB: cfg.Watchdog.MinDiskGiB,
			ModelID: ms[0].ID, Weights: ms[0].Weights, Mmproj: ms[0].Mmproj, VersionProbe: versionProbe,
		})
	}
	initial, errs := ad.Schema().Validate(cfg.Engine.Settings, true)
	if len(errs) == 0 {
		errs = ad.Check(initial)
	}
	if len(errs) > 0 {
		return fail(fmt.Errorf("engine.settings: %v", errs))
	}
	store, err := config.OpenStore(cfg.StateDir, initial)
	if err != nil {
		return fail(err)
	}
	// Settings saved by an older node may lack new fields: fill them; anything invalid is an error to fix by hand.
	st := store.Get()
	for name, s := range map[string]map[string]any{"active": st.Active, "pending": st.Pending, "last_good": st.LastGood} {
		if s == nil {
			continue
		}
		if _, errs := ad.Schema().Validate(s, true); len(errs) > 0 {
			return fail(fmt.Errorf("settings.json %s: %v (fix it, or delete the file to start from the config)", name, errs))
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
		return fail(err)
	}
	return ad, store, ms, weightFP, nil
}

// buildRest wires keys, stats, the engine manager, the watchdog, the web proxy and the server.
func buildRest(cfg *config.Config, logs *logbuf.Buffer, log *slog.Logger, ad engine.Adapter, store *config.Store,
	ms []*models.Model, weightFP map[string]string) (*Node, error) {
	var names, hashes []string
	var roles []auth.Role
	var web []bool
	for _, k := range cfg.Keys {
		names, roles, hashes = append(names, k.Name), append(roles, auth.ParseRole(k.Role)), append(hashes, k.SHA256)
		web = append(web, k.HasPermission("web"))
	}
	au, err := auth.New(names, roles, hashes, web, cfg.Prefixes)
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
	live := stats.NewLive(col.FS, func() int { return mgr.Status().SlotsBusy })
	mgr.Preflight, mgr.OnLaunch, mgr.OnSlots = wd.Preflight, wd.ResetBaseline, live.Changed
	mgr.RestartLowRAM, mgr.FreeRAM, mgr.KeepFreeGiB = cfg.Watchdog.RestartOnLowRAM, wd.FreeRAM, wd.KeepFreeGiB()
	mgr.Init()
	srv := &server.Server{Cfg: cfg, Auth: au, Models: ms, WeightFP: weightFP, Engine: mgr, Stats: col, Live: live,
		Watchdog: wd, Logs: logs, Audit: audit, Log: log, Version: Version,
		Threads: &threads.Store{Max: int64(cfg.Threads.MaxMiB) << 20, TTL: time.Duration(cfg.Threads.TTLS) * time.Second, Short: wd.NearLimit}}
	if cfg.Web.Enabled {
		secret, err := webfetch.ReadSecret(cfg.Web.FetcherSecretFile)
		if err != nil {
			return nil, fmt.Errorf("web.fetcher_secret_file: %w", err)
		}
		srv.Web = server.NewWebProxy(webfetch.NewClient(cfg.Web.FetcherURL, secret), cfg.Web.MaxConcurrent)
	}
	return &Node{Server: srv, Engine: mgr, Watchdog: wd, Stats: col}, nil
}

// webFetch runs the fetcher service: the outgoing side of the web proxy, on localhost only, in its own sandbox.
func webFetch(args []string) error {
	fs := flag.NewFlagSet("webfetch", flag.ContinueOnError)
	cfgPath := fs.String("config", "", "fetcher configuration file (see docs/running-the-node.md)")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if *cfgPath == "" {
		return errors.New("-config is required")
	}
	cfg, err := webfetch.LoadConfig(*cfgPath)
	if err != nil {
		return err
	}
	level := map[string]slog.Level{"debug": slog.LevelDebug, "info": slog.LevelInfo, "warn": slog.LevelWarn, "error": slog.LevelError}[cfg.Log.Level]
	log := slog.New(slog.NewJSONHandler(os.Stderr, &slog.HandlerOptions{Level: level}))
	svc := webfetch.NewService(cfg, log)
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	log.Info("web fetcher starting", "version", Version, "post_allow", cfg.PostAllow, "max_body_mib", cfg.MaxBodyMiB, "timeout_s", cfg.TimeoutS)
	return svc.Serve(ctx, cfg.Listen, time.Duration(cfg.TimeoutS)*time.Second)
}
