// Package pyroclast adapts Pyroclast (pyroclast serve). It speaks the same HTTP as strata, so requests and replies go
// through that adapter; its settings and command line are its own.
package pyroclast

import (
	"context"
	"errors"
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
	CkptDir      string  // where conversations are saved; "" = not allowed
	MinDiskGiB   float64 // watchdog disk limit: the engine must stop saving before it
	DraftDir     string  // the draft head's folder; "" = guessing ahead isn't allowed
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
	{Name: "kv", Type: "string", Enum: []string{"f16", "int8", "k6v4", "q4_0"}, Default: "int8", Description: "KV cache format; with f16 and int8 several write in one pass, with the others they take turns (--kv)"},
	{Name: "chunk", Type: "integer", Min: 256, Max: 16384, Default: 16384, Description: "Prefill chunk, tokens (--chunk)"},
	{Name: "draft", Type: "boolean", Default: true, Description: "Guess ahead with the draft head (--draft, folder set in the config file)"},
	{Name: "guess", Type: "integer", Min: 0, Max: 3, Default: 3, Description: "Tokens guessed for each pass; 0 = off (--guess)"},
	{Name: "swaps", Type: "integer", Min: 0, Max: 256, Default: 16, Description: "Experts exchanged for each batch (--swaps)"},
	{Name: "cpu_threads", Type: "integer", Min: 0, Max: 16, Default: 8, Description: "CPU threads for cold experts; 0 = auto (--threads)"},
	{Name: "vram_reserve_gb", Type: "number", Min: 0, Max: 16, Default: 1.5, Description: "VRAM headroom, GiB (--reserve)"},
	{Name: "ram_gb", Type: "integer", Min: 0, Max: 1024, Default: 38, Description: "RAM it may use, GiB; 0 = what is free at the start (--ram)"},
	{Name: "park_gb", Type: "integer", Min: 0, Max: 1024, Default: 0, Description: "RAM for conversations that are set aside, GiB (--park)"},
	{Name: "ssd", Type: "string", Enum: []string{"auto", "on", "off"}, Default: "off", Description: "Whether the rarest experts may stay on the SSD (--ssd)"},
	{Name: "ckpt", Type: "boolean", Default: true, Description: "Save conversations to disk (--chats-dir, folder set in the config file); off also removes what was saved"},
	{Name: "ckpt_pool_gb", Type: "integer", Min: 1, Max: 4096, Default: 64, Description: "Disk used by conversations, GiB (--chats-gb)"},
	{Name: "ckpt_min_free_gb", Type: "integer", Min: 0, Max: 4096, Default: 20, Description: "Free disk that saving never goes below, GiB (--chats-free-gb)"},
	{Name: "ckpt_nobody", Type: "boolean", Default: true, Description: "Also save requests that name no conversation, until they are pushed out; they can't be deleted one by one (--chats-nobody)"},
}

func (a *Adapter) Schema() engine.Schema { return schema }

func (a *Adapter) Check(s map[string]any) []engine.FieldError {
	var errs []engine.FieldError
	if engine.Bool(s, "draft") && a.opt.DraftDir == "" {
		errs = append(errs, engine.FieldError{Field: "draft", Message: "no draft head in the config file (engine.draft_dir)"})
	}
	if engine.Bool(s, "ckpt") && a.opt.CkptDir == "" {
		errs = append(errs, engine.FieldError{Field: "ckpt", Message: "no folder for conversations in the config file (engine.ckpt_dir)"})
	}
	if engine.Bool(s, "ckpt") && float64(engine.Int(s, "ckpt_min_free_gb")) <= a.opt.MinDiskGiB {
		errs = append(errs, engine.FieldError{Field: "ckpt_min_free_gb",
			Message: fmt.Sprintf("must be above the watchdog disk limit (%g GiB), or the watchdog stops the engine first", a.opt.MinDiskGiB)})
	}
	return errs
}

// gb turns GiB into the engine's GB of 10^9 bytes.
func gb(gib int) string { return strconv.FormatFloat(float64(gib)*(1<<30)/1e9, 'f', -1, 64) }

func (a *Adapter) Capacity(s map[string]any) (int, int) {
	return engine.Int(s, "slots"), engine.Int(s, "ctx")
}

// NeedsRAM: what it may use, by the settings; 0 when it takes what is free.
func (a *Adapter) NeedsRAM(s map[string]any) float64 {
	if engine.Int(s, "ram_gb") == 0 {
		return 0
	}
	return float64(engine.Int(s, "ram_gb") + engine.Int(s, "park_gb"))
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
	if engine.Bool(s, "ckpt") {
		if a.opt.CkptDir == "" {
			return engine.Launch{}, errors.New("saving conversations is on but engine.ckpt_dir is not set")
		}
		nobody := "off"
		if engine.Bool(s, "ckpt_nobody") {
			nobody = "on"
		}
		args = append(args, "--chats-dir", a.opt.CkptDir, "--chats-gb", gb(engine.Int(s, "ckpt_pool_gb")),
			"--chats-free-gb", gb(engine.Int(s, "ckpt_min_free_gb")), "--chats-nobody", nobody)
	} else if a.opt.CkptDir != "" {
		// Without the folder the engine would say "deleted" and leave what was saved before. With no room it removes all of it.
		args = append(args, "--chats-dir", a.opt.CkptDir, "--chats-gb", "0")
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
