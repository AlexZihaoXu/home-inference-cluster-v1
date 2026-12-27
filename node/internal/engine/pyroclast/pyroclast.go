// Package pyroclast adapts Pyroclast (pyroclast serve). It speaks the same HTTP as strata, so requests and replies go
// through that adapter; its settings and command line are its own.
package pyroclast

import (
	"context"
	"fmt"
	"os"
	"strconv"

	"github.com/AlexZihaoXu/inference-v1/node/internal/engine"
	"github.com/AlexZihaoXu/inference-v1/node/internal/engine/strata"
	"github.com/AlexZihaoXu/inference-v1/node/internal/models"
)

// Options are the fixed parts from the configuration file (never from the API).
type Options struct {
	Binary       string
	Env          map[string]string
	WorkDir      string
	Port         int
	DraftDir     string // the draft head's folder; "" = guessing ahead isn't allowed
	ModelID      string
	Weights      string
	Mmproj       string // vision projector GGUF; "" = no images
	VersionProbe bool   // run "binary --version" for Info
}

// Adapter is the pyroclast adapter.
type Adapter struct {
	*strata.Adapter // health, slots, chat, forgetting
	opt             Options
	binFP           string
}

// New makes the adapter.
func New(opt Options) *Adapter {
	a := &Adapter{opt: opt, Adapter: strata.New(strata.Options{
		Binary: opt.Binary, Env: opt.Env, WorkDir: opt.WorkDir, Port: opt.Port, ModelID: opt.ModelID, Weights: opt.Weights,
		Mmproj: opt.Mmproj, VersionProbe: opt.VersionProbe,
		// its slots share the memory for contexts, so a request can wait although one is free
		SayWaiting: true,
	})}
	a.binFP, _ = models.FileFingerprint([]string{opt.Binary})
	return a
}

func (a *Adapter) Name() string { return "pyroclast" }

var schema = engine.Schema{
	{Name: "ctx", Type: "integer", Min: 4096, Max: 1048576, Default: 131072, Description: "The longest conversation, tokens; the slots share the memory (--ctx)"},
	{Name: "slots", Type: "integer", Min: 1, Max: 8, Default: 4, Description: "Requests served at once (--slots)"},
	{Name: "kv", Type: "string", Enum: []string{"f16", "int8", "k6v4", "q4_0"}, Default: "f16", Description: "KV cache format; only f16 lets several write in one pass (--kv)"},
	{Name: "chunk", Type: "integer", Min: 256, Max: 16384, Default: 16384, Description: "Prefill chunk, tokens (--chunk)"},
	{Name: "draft", Type: "boolean", Default: true, Description: "Guess ahead with the draft head (--draft, folder set in the config file)"},
	{Name: "guess", Type: "integer", Min: 0, Max: 3, Default: 3, Description: "Tokens guessed for each pass; 0 = off (--guess)"},
	{Name: "swaps", Type: "integer", Min: 0, Max: 256, Default: 16, Description: "Experts exchanged for each batch (--swaps)"},
	{Name: "cpu_threads", Type: "integer", Min: 0, Max: 16, Default: 8, Description: "CPU threads for cold experts; 0 = auto (--threads)"},
	{Name: "vram_reserve_gb", Type: "number", Min: 0, Max: 16, Default: 1.5, Description: "VRAM headroom, GiB (--reserve)"},
	{Name: "ram_gb", Type: "integer", Min: 0, Max: 1024, Default: 38, Description: "RAM it may use, GiB; 0 = what is free at the start (--ram)"},
	{Name: "park_gb", Type: "integer", Min: 0, Max: 1024, Default: 0, Description: "RAM for conversations that are set aside, GiB (--park)"},
	{Name: "ssd", Type: "string", Enum: []string{"auto", "on", "off"}, Default: "off", Description: "Whether the rarest experts may stay on the SSD (--ssd)"},
}

func (a *Adapter) Schema() engine.Schema { return schema }

func (a *Adapter) Check(s map[string]any) []engine.FieldError {
	if engine.Bool(s, "draft") && a.opt.DraftDir == "" {
		return []engine.FieldError{{Field: "draft", Message: "no draft head in the config file (engine.draft_dir)"}}
	}
	return nil
}

func (a *Adapter) Capacity(s map[string]any) (int, int) {
	return engine.Int(s, "slots"), engine.Int(s, "ctx")
}

func (a *Adapter) Numerics(s map[string]any) string {
	return fmt.Sprintf("kv=%s;engine=%s", engine.Str(s, "kv"), a.binFP)
}

// Launch builds argv and env. The engine listens on 127.0.0.1 only.
func (a *Adapter) Launch(s map[string]any) (engine.Launch, error) {
	num := func(name string) string { return strconv.Itoa(engine.Int(s, name)) }
	or := func(v, none string) string {
		if v == "" {
			return none
		}
		return v
	}
	draft := ""
	if engine.Bool(s, "draft") {
		draft = a.opt.DraftDir
	}
	args := []string{"serve", "--model", a.opt.Weights,
		"--draft", or(draft, "off"), // both would be looked for beside the model otherwise
		"--eyes", or(a.opt.Mmproj, "off"),
		"--bind", "127.0.0.1", "--port", strconv.Itoa(a.opt.Port),
		"--ctx", num("ctx"), "--slots", num("slots"), "--kv", engine.Str(s, "kv"), "--chunk", num("chunk"),
		"--guess", num("guess"), "--swaps", num("swaps"),
		"--reserve", strconv.FormatFloat(engine.Float(s, "vram_reserve_gb"), 'f', -1, 64),
		"--park", num("park_gb"), "--ssd", engine.Str(s, "ssd"),
	}
	if engine.Int(s, "cpu_threads") > 0 {
		args = append(args, "--threads", num("cpu_threads"))
	}
	if engine.Int(s, "ram_gb") > 0 {
		args = append(args, "--ram", num("ram_gb"))
	}
	env := []string{"PATH=/usr/local/bin:/usr/bin:/bin", "PYTHONSAFEPATH=1"} // it opens pictures with Python
	if home, err := os.UserHomeDir(); err == nil {
		env = append(env, "HOME="+home)
	}
	for k, v := range a.opt.Env {
		env = append(env, k+"="+v)
	}
	return engine.Launch{Path: a.opt.Binary, Args: args, Env: env, Dir: a.opt.WorkDir, Port: a.opt.Port}, nil
}

// Info runs "binary --version" once.
func (a *Adapter) Info(ctx context.Context) engine.Info {
	i := a.Adapter.Info(ctx)
	i.Name = "pyroclast"
	return i
}
