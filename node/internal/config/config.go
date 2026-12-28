// Package config loads and checks the node's local configuration file (JSON).
//
// The file holds only key hashes, never keys. Admin changes made through the API are kept in a separate state
// file (see state.go); the configuration file is never written by the node.
package config

import (
	"bytes"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/netip"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"github.com/AlexZihaoXu/inference-v1/node/internal/saved"
)

// Config is the whole configuration file.
type Config struct {
	Node           NodeConfig     `json:"node"`
	Listen         ListenConfig   `json:"listen"`
	AllowedSources []string       `json:"allowed_sources"`
	Keys           []KeyConfig    `json:"keys"`
	Limits         LimitsConfig   `json:"limits"`
	Threads        ThreadsConfig  `json:"threads"`
	Engine         EngineConfig   `json:"engine"`
	Models         []ModelConfig  `json:"models"`
	Watchdog       WatchdogConfig `json:"watchdog"`
	Web            WebConfig      `json:"web"`
	StateDir       string         `json:"state_dir"`
	Log            LogConfig      `json:"log"`
	Prefixes       []netip.Prefix `json:"-"` // parsed AllowedSources
	Path           string         `json:"-"` // where the file was read from
}

type NodeConfig struct {
	Name string `json:"name"`
}

type ListenConfig struct {
	Address string `json:"address"`
	Port    int    `json:"port"`
	TLSCert string `json:"tls_cert"`
	TLSKey  string `json:"tls_key"`
}

// KeyConfig is one accepted key, stored as the SHA-256 of the full key text.
type KeyConfig struct {
	Name   string `json:"name"`
	Role   string `json:"role"` // "inference" or "admin"
	SHA256 string `json:"sha256"`
	// Permissions beyond the role. "web": may use the web proxy (POST /v1/web/fetch). Never implied by a role.
	Permissions []string `json:"permissions,omitempty"`
}

// HasPermission reports whether the key lists p.
func (k KeyConfig) HasPermission(p string) bool {
	for _, x := range k.Permissions {
		if x == p {
			return true
		}
	}
	return false
}

// WebConfig is the optional web proxy (off by default). The node only checks and forwards; the fetching runs in a
// separate service (inference-node webfetch) on localhost, so the engine, a child of the node, stays offline.
type WebConfig struct {
	Enabled bool `json:"enabled"`
	// FetcherURL is the fetcher service: http://<loopback address>:<port>, default http://127.0.0.2:8095. The node
	// connects from that same address, so the fetcher's firewall can keep 127.0.0.1 (the engine's port) closed.
	FetcherURL string `json:"fetcher_url"`
	// FetcherSecretFile holds the secret shared with the fetcher (mode 600, absolute path).
	FetcherSecretFile string `json:"fetcher_secret_file"`
	// MaxConcurrent web fetches at once; more get 429 web_busy.
	MaxConcurrent int `json:"max_concurrent"`
	// TimeoutS is the most one fetch may take (the fetcher has its own cap too).
	TimeoutS int `json:"timeout_s"`
}

// ProxyOnly reports whether the node runs without an engine (engine.adapter "none"), as a web proxy only.
func (c *Config) ProxyOnly() bool { return c.Engine.Adapter == "none" }

type LimitsConfig struct {
	MaxBodyMiB      int `json:"max_body_mib"`
	MaxQueue        int `json:"max_queue"`
	QueueTimeoutS   int `json:"queue_timeout_s"`
	RequestTimeoutS int `json:"request_timeout_s"`
	KeepAliveS      int `json:"keepalive_s"`
	DrainTimeoutS   int `json:"drain_timeout_s"`
}

// ThreadsConfig: how much of the conversations is remembered, in memory only, so that a request can bring just what's new.
type ThreadsConfig struct {
	MaxMiB int `json:"max_mib"` // over all of them; 0 = off
	TTLS   int `json:"ttl_s"`   // since the last use
}

// EngineConfig selects the adapter. Paths live here, not in the admin settings, so the API can never point the
// engine at another program or folder.
type EngineConfig struct {
	Adapter      string            `json:"adapter"`
	Binary       string            `json:"binary"`
	Env          map[string]string `json:"env"` // fixed environment for the engine, e.g. LD_LIBRARY_PATH
	InternalPort int               `json:"internal_port"`
	CkptDir      string            `json:"ckpt_dir"` // where the engine keeps conversations; each engine needs a folder of its own
	// OtherCkptDir is the folder of the engine that isn't in use: what that one saved there is removed at every start.
	OtherCkptDir  string         `json:"other_ckpt_dir"`
	DraftDir      string         `json:"draft_dir"` // pyroclast only: the folder of the draft head
	WorkDir       string         `json:"work_dir"`
	Autostart     bool           `json:"autostart"`
	StartTimeoutS int            `json:"start_timeout_s"`
	StopTimeoutS  int            `json:"stop_timeout_s"` // not given: 15, for pyroclast 30
	Settings      map[string]any `json:"settings"`
}

type ModelConfig struct {
	ID             string            `json:"id"`
	Weights        string            `json:"weights"`
	Mmproj         string            `json:"mmproj"` // vision projector GGUF; set = the engine runs with it and the model takes images
	Capabilities   Capabilities      `json:"capabilities"`
	Defaults       ModelDefaults     `json:"defaults"`
	ThinkingLevels map[string]string `json:"thinking_levels"`
	// ThinkingBudgets: for levels of ThinkingLevels, how much the model may think in one request. Checked in models.FromConfig.
	ThinkingBudgets map[string]ThinkingBudget `json:"thinking_budgets"`
}

type ThinkingBudget struct {
	Tokens int            `json:"tokens"`
	Notes  []ThinkingNote `json:"notes"`
}

// ThinkingNote is written into the thinking by the engine. Its place is a share of the budget, so another budget needs no
// other places.
type ThinkingNote struct {
	AtPercent int    `json:"at_percent"` // 0: the first thing; 100: the last, when the budget is used
	Text      string `json:"text"`
}

type Capabilities struct {
	Tools bool `json:"tools"`
	// Images is derived from Mmproj: a model takes images exactly when the engine runs with a projector. The field
	// is still accepted so older files load, but when present it must agree with mmproj.
	Images *bool `json:"images,omitempty"`
}

type ModelDefaults struct {
	Temperature     *float64 `json:"temperature"`
	TopP            *float64 `json:"top_p"`
	MinP            *float64 `json:"min_p"`
	TopK            *int     `json:"top_k"`
	MaxTokens       int      `json:"max_tokens"`
	ReasoningEffort string   `json:"reasoning_effort"`
}

// WatchdogConfig: limits are read-only from the API. Two readings in a row past a limit stop the engine, except
// the RAM floor, which stops it at once.
type WatchdogConfig struct {
	Enabled          bool    `json:"enabled"`
	IntervalMs       int     `json:"interval_ms"`
	MinRAMGiB        float64 `json:"min_ram_gib"`
	FloorRAMGiB      float64 `json:"floor_ram_gib"`
	MaxSwapGrowthGiB float64 `json:"max_swap_growth_gib"`
	MaxEdgeC         float64 `json:"max_edge_c"`
	MaxHotspotC      float64 `json:"max_hotspot_c"`
	WarnVRAMC        float64 `json:"warn_vram_c"`
	MaxVRAMC         float64 `json:"max_vram_c"`
	MinDiskGiB       float64 `json:"min_disk_gib"`
	GPUPCI           string  `json:"gpu_pci"` // empty: the AMD GPU with the most VRAM
	// After a stop for low RAM, and only then, start the engine again by itself (docs/node-api.md §9).
	RestartOnLowRAM bool `json:"restart_on_low_ram"`
}

type LogConfig struct {
	Level string `json:"level"`
}

// unset stands for a stop_timeout_s that the file doesn't give.
const unset = -1

var envName = regexp.MustCompile(`^[A-Z_][A-Z0-9_]{0,63}$`)

// Defaults returns a configuration with every optional field filled.
func Defaults() Config {
	return Config{
		Listen:  ListenConfig{Address: "127.0.0.1", Port: 8090},
		Limits:  LimitsConfig{MaxBodyMiB: 32, MaxQueue: 16, QueueTimeoutS: 300, RequestTimeoutS: 3600, KeepAliveS: 5, DrainTimeoutS: 120},
		Threads: ThreadsConfig{MaxMiB: 256, TTLS: 600},
		Engine:  EngineConfig{Adapter: "strata", InternalPort: 18080, CkptDir: "", Autostart: true, StartTimeoutS: 600, StopTimeoutS: 15},
		Watchdog: WatchdogConfig{
			Enabled: true, IntervalMs: 500,
			MinRAMGiB: 2.5, FloorRAMGiB: 1.2, MaxSwapGrowthGiB: 2,
			MaxEdgeC: 95, MaxHotspotC: 108, WarnVRAMC: 94, MaxVRAMC: 99, MinDiskGiB: 15, RestartOnLowRAM: true,
		},
		Web: WebConfig{FetcherURL: "http://127.0.0.2:8095", MaxConcurrent: 4, TimeoutS: 30},
		Log: LogConfig{Level: "info"},
	}
}

// Load reads, fills and checks the configuration file. Unknown fields are an error, so typos are caught.
func Load(path string) (*Config, error) {
	st, err := os.Stat(path)
	if err != nil {
		return nil, err
	}
	if st.Mode().Perm()&0o022 != 0 {
		return nil, fmt.Errorf("%s is writable by group or others (mode %o); chmod 600 it", path, st.Mode().Perm())
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	c := Defaults()
	c.Engine.StopTimeoutS = unset
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&c); err != nil {
		return nil, fmt.Errorf("%s: %w", path, err)
	}
	if c.Engine.StopTimeoutS == unset {
		c.Engine.StopTimeoutS = Defaults().Engine.StopTimeoutS
		if c.Engine.Adapter == "pyroclast" {
			c.Engine.StopTimeoutS = 30 // it saves for up to 10 s, after the part of a prompt that it is reading
		}
	}
	abs, _ := filepath.Abs(path)
	c.Path = abs
	if c.StateDir == "" {
		c.StateDir = filepath.Dir(abs)
	}
	if err := c.Check(); err != nil {
		return nil, fmt.Errorf("%s: %w", path, err)
	}
	return &c, nil
}

// Check validates the configuration and fills derived fields.
func (c *Config) Check() error {
	var errs []error
	bad := func(f string, a ...any) { errs = append(errs, fmt.Errorf(f, a...)) }

	if c.Node.Name == "" {
		c.Node.Name = "node"
	}
	if _, err := netip.ParseAddr(c.Listen.Address); err != nil {
		bad("listen.address: %q is not an IP address", c.Listen.Address)
	}
	if c.Listen.Port < 1 || c.Listen.Port > 65535 {
		bad("listen.port: %d out of range", c.Listen.Port)
	}
	if (c.Listen.TLSCert == "") != (c.Listen.TLSKey == "") {
		bad("listen: tls_cert and tls_key go together")
	}
	c.Prefixes = nil
	for _, s := range c.AllowedSources {
		p, err := netip.ParsePrefix(s)
		if err != nil {
			a, err2 := netip.ParseAddr(s)
			if err2 != nil {
				bad("allowed_sources: %q is not an address or CIDR", s)
				continue
			}
			p = netip.PrefixFrom(a, a.BitLen())
		}
		c.Prefixes = append(c.Prefixes, p.Masked())
	}
	names := map[string]bool{}
	for i, k := range c.Keys {
		if k.Role != "inference" && k.Role != "admin" {
			bad("keys[%d].role: must be inference or admin", i)
		}
		if b, err := hex.DecodeString(k.SHA256); err != nil || len(b) != 32 {
			bad("keys[%d].sha256: must be 64 hex characters (run: node keygen)", i)
		}
		for _, p := range k.Permissions {
			if p != "web" {
				bad("keys[%d].permissions: %q is unknown (known: web)", i, p)
			}
		}
		if k.Name == "" || names[k.Name] {
			bad("keys[%d].name: must be set and unique", i)
		}
		names[k.Name] = true
		c.Keys[i].SHA256 = strings.ToLower(k.SHA256)
	}
	if len(c.Keys) == 0 {
		bad("keys: at least one key is needed (run: node keygen)")
	}
	l := c.Limits
	inRange := func(name string, v, lo, hi int) {
		if v < lo || v > hi {
			bad("%s: %d not in %d..%d", name, v, lo, hi)
		}
	}
	inRange("limits.max_body_mib", l.MaxBodyMiB, 1, 256)
	inRange("limits.max_queue", l.MaxQueue, 0, 1024)
	inRange("limits.queue_timeout_s", l.QueueTimeoutS, 1, 86400)
	inRange("limits.request_timeout_s", l.RequestTimeoutS, 10, 86400)
	inRange("limits.keepalive_s", l.KeepAliveS, 1, 60)
	inRange("limits.drain_timeout_s", l.DrainTimeoutS, 0, 3600)
	inRange("threads.max_mib", c.Threads.MaxMiB, 0, 65536)
	inRange("threads.ttl_s", c.Threads.TTLS, 10, 86400)

	c.checkWeb(bad)
	if c.ProxyOnly() {
		// No engine: no models, no engine settings to check; the web proxy is all this node does.
		if len(c.Models) > 0 {
			bad("models: must be empty when engine.adapter is none (a proxy-only node)")
		}
		if !c.Web.Enabled {
			bad("engine.adapter none needs web.enabled: a node without an engine and without the web proxy has nothing to serve")
		}
		c.checkCommon(bad)
		return errors.Join(errs...)
	}
	e := c.Engine
	switch e.Adapter {
	case "strata":
		if e.DraftDir != "" {
			bad("engine.draft_dir: only for the pyroclast adapter")
		}
	case "pyroclast":
		if e.CkptDir == "auto" {
			bad("engine.ckpt_dir: pyroclast has no folder of its own accord; give an absolute path, or leave it out")
		} else if e.CkptDir != "" {
			if err := saved.CheckPath(e.CkptDir); err != nil { // the engine makes it private
				bad("engine.ckpt_dir: %v", err)
			}
		}
	default:
		bad("engine.adapter: %q is not supported (supported: strata, pyroclast, or none for a proxy-only node)", e.Adapter)
	}
	if e.DraftDir != "" && !filepath.IsAbs(e.DraftDir) {
		bad("engine.draft_dir: must be an absolute path")
	}
	if e.Binary == "" || !filepath.IsAbs(e.Binary) {
		bad("engine.binary: must be an absolute path")
	}
	inRange("engine.internal_port", e.InternalPort, 1024, 65535)
	if e.InternalPort == c.Listen.Port {
		bad("engine.internal_port: must differ from listen.port")
	}
	inRange("engine.start_timeout_s", e.StartTimeoutS, 5, 7200)
	inRange("engine.stop_timeout_s", e.StopTimeoutS, 1, 600)
	if e.CkptDir != "" && e.CkptDir != "auto" && !filepath.IsAbs(e.CkptDir) {
		bad("engine.ckpt_dir: empty, auto, or an absolute path")
	}
	c.checkOther(bad)
	for k, v := range e.Env {
		if !envName.MatchString(k) || strings.HasPrefix(k, "STRATA_") || strings.ContainsRune(v, 0) {
			bad("engine.env: %q is not allowed (STRATA_* switches are settings)", k)
		}
	}
	if e.WorkDir != "" && !filepath.IsAbs(e.WorkDir) {
		bad("engine.work_dir: must be an absolute path")
	}

	if len(c.Models) == 0 {
		bad("models: at least one model is needed")
	}
	ids := map[string]bool{}
	for i, m := range c.Models {
		if ids[m.ID] {
			bad("models[%d].id: %q is listed twice", i, m.ID)
		}
		ids[m.ID] = true
		if m.Weights == "" || !filepath.IsAbs(m.Weights) {
			bad("models[%d].weights: must be an absolute path", i)
		}
		if len(m.ThinkingBudgets) > 0 && e.Adapter == "strata" {
			bad("models[%d].thinking_budgets: the strata engine has no budget for thinking and would ignore it; remove it, and the levels that need it from thinking_levels", i)
		}
		if m.Mmproj != "" && !filepath.IsAbs(m.Mmproj) {
			bad("models[%d].mmproj: must be an absolute path, or empty for a model without images", i)
		}
		if im := m.Capabilities.Images; im != nil && *im != (m.Mmproj != "") {
			if *im {
				bad("models[%d].capabilities.images: true needs mmproj (the vision projector); images are on exactly when mmproj is set", i)
			} else {
				bad("models[%d].capabilities.images: false, but mmproj is set; remove capabilities.images (images are on exactly when mmproj is set)", i)
			}
		}
	}
	c.checkCommon(bad)
	return errors.Join(errs...)
}

// checkCommon checks the watchdog and log sections.
func (c *Config) checkCommon(bad func(string, ...any)) {
	w := c.Watchdog
	pos := func(name string, v, hi float64) {
		if !(v > 0 && v <= hi) {
			bad("watchdog.%s: %g not in (0, %g]", name, v, hi)
		}
	}
	if w.IntervalMs < 100 || w.IntervalMs > 10000 {
		bad("watchdog.interval_ms: %d not in 100..10000", w.IntervalMs)
	}
	pos("min_ram_gib", w.MinRAMGiB, 1024)
	pos("floor_ram_gib", w.FloorRAMGiB, w.MinRAMGiB)
	pos("max_swap_growth_gib", w.MaxSwapGrowthGiB, 1024)
	pos("max_edge_c", w.MaxEdgeC, 110)
	pos("max_hotspot_c", w.MaxHotspotC, 115)
	pos("warn_vram_c", w.WarnVRAMC, w.MaxVRAMC)
	pos("max_vram_c", w.MaxVRAMC, 110)
	pos("min_disk_gib", w.MinDiskGiB, 1<<20)
	switch c.Log.Level {
	case "debug", "info", "warn", "error":
	default:
		bad("log.level: debug, info, warn or error")
	}
}

// checkWeb checks the web section (only when enabled).
func (c *Config) checkWeb(bad func(string, ...any)) {
	wc := c.Web
	if !wc.Enabled {
		return
	}
	u, err := url.Parse(wc.FetcherURL)
	ok := err == nil && u.Scheme == "http" && u.User == nil && (u.Path == "" || u.Path == "/") && u.RawQuery == "" && u.Port() != ""
	if ok {
		a, err := netip.ParseAddr(u.Hostname())
		ok = err == nil && a.IsLoopback()
	}
	if !ok {
		bad("web.fetcher_url: %q must be http://<loopback address>:<port>, such as http://127.0.0.2:8095", wc.FetcherURL)
	}
	c.Web.FetcherURL = strings.TrimSuffix(wc.FetcherURL, "/")
	if wc.FetcherSecretFile == "" || !filepath.IsAbs(wc.FetcherSecretFile) {
		bad("web.fetcher_secret_file: must be an absolute path")
	}
	if wc.MaxConcurrent < 1 || wc.MaxConcurrent > 64 {
		bad("web.max_concurrent: %d not in 1..64", wc.MaxConcurrent)
	}
	if wc.TimeoutS < 1 || wc.TimeoutS > 120 {
		bad("web.timeout_s: %d not in 1..120", wc.TimeoutS)
	}
}

// checkOther checks the folder that is emptied at every start.
func (c *Config) checkOther(bad func(string, ...any)) {
	e, dir := c.Engine, c.OtherCkptPath()
	if dir == "" {
		return
	}
	if e.OtherCkptDir == "auto" && e.Adapter != "pyroclast" {
		bad("engine.other_ckpt_dir: auto is strata's own folder; pyroclast's needs an absolute path")
		return
	}
	if err := saved.CheckPath(dir); err != nil {
		bad("engine.other_ckpt_dir: %v", err)
		return
	}
	if used := c.CkptPath(); used != "" && (saved.Within(used, dir) || saved.Within(dir, used)) {
		bad("engine.other_ckpt_dir: each engine needs a folder of its own; this one and engine.ckpt_dir are the same, or one lies in the other")
	}
	files := []string{c.StateDir, c.Path, e.Binary, e.DraftDir}
	for _, m := range c.Models {
		files = append(files, m.Weights, m.Mmproj)
	}
	for _, f := range files {
		if f != "" && saved.Within(f, dir) {
			bad("engine.other_ckpt_dir: it contains something that the node or the engine needs")
			return
		}
	}
}

// UnusedEngine is the engine that OtherCkptDir belongs to.
func (c *Config) UnusedEngine() string {
	if c.Engine.Adapter == "pyroclast" {
		return "strata"
	}
	return "pyroclast"
}

// CkptPath resolves the engine's checkpoint folder ("auto" is strata's own default under $HOME).
func (c *Config) CkptPath() string { return resolve(c.Engine.CkptDir) }

// OtherCkptPath does the same for the folder of the engine that isn't in use.
func (c *Config) OtherCkptPath() string { return resolve(c.Engine.OtherCkptDir) }

func resolve(dir string) string {
	switch dir {
	case "":
		return ""
	case "auto":
		home, _ := os.UserHomeDir()
		return filepath.Join(home, ".cache", "nemochonk-ckpt")
	}
	return dir
}
