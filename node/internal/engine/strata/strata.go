// Package strata adapts the Strata NemoChonk engine (strata-nemochonk --port), an OpenAI-compatible server.
//
// The node always asks the engine to stream, also for non-streaming clients: the engine only notices a client is
// gone when a write fails, so streaming is what lets a cancelled request free its slot.
package strata

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/AlexZihaoXu/inference-v1/node/internal/engine"
	"github.com/AlexZihaoXu/inference-v1/node/internal/models"
	"github.com/AlexZihaoXu/inference-v1/node/internal/thinking"
)

// Options are the fixed parts from the configuration file (never from the API).
type Options struct {
	Binary       string
	Env          map[string]string
	WorkDir      string
	Port         int
	CkptDir      string  // "" = checkpoints not allowed; "auto" or an absolute path
	MinDiskGiB   float64 // watchdog disk limit: the engine must stop writing checkpoints before it
	ModelID      string
	Weights      string
	Mmproj       string // vision projector GGUF; "" = no images (--mmproj)
	VersionProbe bool   // run "binary --version" for Info
	SayWaiting   bool   // always ask to be told of waiting, not only with slots of different sizes
}

// Adapter is the strata adapter.
type Adapter struct {
	opt    Options
	client *http.Client
	binFP  string

	sized   atomic.Bool // the engine was started with slots of different sizes (or see SayWaiting)
	forgets atomic.Bool // it can forget a conversation
	verOnce sync.Once
	version string
}

// New makes the adapter.
func New(opt Options) *Adapter {
	tr := &http.Transport{
		Proxy:              nil,
		DialContext:        (&net.Dialer{Timeout: 5 * time.Second}).DialContext,
		DisableCompression: true,
		MaxIdleConns:       4,
		IdleConnTimeout:    30 * time.Second,
	}
	a := &Adapter{opt: opt, client: &http.Client{Transport: tr}}
	a.sized.Store(opt.SayWaiting)
	a.binFP, _ = models.FileFingerprint([]string{opt.Binary})
	return a
}

func (a *Adapter) Name() string { return "strata" }

func (a *Adapter) base() string { return "http://127.0.0.1:" + strconv.Itoa(a.opt.Port) }

var schema = engine.Schema{
	{Name: "ctx", Type: "integer", Min: minCtx, Max: maxCtx, Default: 307200, Description: "Context length per slot, tokens (--ctx)"},
	{Name: "slots", Type: "integer", Min: 1, Max: 8, Default: 2, Description: "Requests served at once (--slots)"},
	{Name: "slot_ctx", Type: "string", Pattern: `^$|^[0-9]{4,7}(,[0-9]{4,7}){0,7}$`, MaxLen: 64, Default: "",
		Description: "Slots of different sizes: the tokens of each, e.g. 196608,196608,393216, used instead of ctx and slots (--slot-ctx); empty = off"},
	{Name: "pass_convs", Type: "integer", Min: 2, Max: 4, Default: 4, Description: "Conversations that write in one pass over the model at most (STRATA_PASS_CONVS)"},
	{Name: "kv", Type: "string", Enum: []string{"bf16", "q8_0", "q4_0"}, Default: "q8_0", Description: "KV cache format (--kv)"},
	{Name: "chunk", Type: "integer", Min: 0, Max: 65536, Default: 12288, Description: "Prefill chunk, tokens; 0 = auto (--chunk)"},
	{Name: "cpu_threads", Type: "integer", Min: 0, Max: 256, Default: 8, Description: "CPU threads for cold experts; 0 = auto (--cpu-threads)"},
	{Name: "lookup", Type: "integer", Min: 0, Max: 16, Default: 6, Description: "N-gram lookup minimum match; 0 = off (--lookup)"},
	{Name: "vram_reserve_gb", Type: "number", Min: 0, Max: 16, Default: 1.0, Description: "VRAM headroom, GiB (--vram-reserve-gb)"},
	{Name: "promote", Type: "integer", Min: 0, Max: 64, Default: 0, Description: "Expert promotion threshold; 0 = off (--promote)"},
	{Name: "expert_profile", Type: "string", Enum: []string{"auto", "off"}, Default: "off", Description: "Hot-expert preload profile (--expert-profile)"},
	{Name: "ckpt", Type: "boolean", Default: true, Description: "Save conversation checkpoints to disk (--ckpt-dir, folder set in the config file)"},
	{Name: "ckpt_pool_gb", Type: "integer", Min: 1, Max: 4096, Default: 64, Description: "Disk used by checkpoints, GiB (--ckpt-pool-gb)"},
	{Name: "ckpt_min_free_gb", Type: "integer", Min: 0, Max: 4096, Default: 20, Description: "Free disk the checkpoints never go below, GiB (--ckpt-min-free-gb)"},
	{Name: "ckpt_chunk", Type: "integer", Min: 256, Max: 65536, Default: 2048, Description: "Checkpoint every N tokens of long prompts and answers (--ckpt-chunk)"},
	{Name: "layer_bits", Type: "integer", IntEnum: []int{6, 8}, Default: 6, Description: "Bits of the always-used Q8_0 layers (STRATA_LAYER_BITS=all:N)"},
	{Name: "pcie_cold_prefill", Type: "string", Enum: []string{"auto", "off", "on"}, Default: "on", Description: "Stream cold experts over PCIe during prefill (STRATA_PCIE_COLD_PREFILL)"},
	{Name: "mxfp4_only", Type: "boolean", Default: true, Description: "MXFP4-only expert path (STRATA_MXFP4_ONLY)"},
	{Name: "adapt", Type: "boolean", Default: true, Description: "Adaptive expert placement (STRATA_ADAPT)"},
	{Name: "slot_plan", Type: "string", Pattern: `^$|^[0-9]{1,2}:[0-9]{1,3}(,[0-9]{1,2}:[0-9]{1,3}){0,63}$`, MaxLen: 512,
		Default: "4:45,5:60,7:95,8:60,9:70,10:30", Description: "Extra GPU experts per block, block:count,... (STRATA_SLOT_PLAN); empty = off"},
}

func (a *Adapter) Schema() engine.Schema { return schema }

func (a *Adapter) Check(s map[string]any) []engine.FieldError {
	var errs []engine.FieldError
	if engine.Bool(s, "ckpt") && a.opt.CkptDir == "" {
		errs = append(errs, engine.FieldError{Field: "ckpt", Message: "no checkpoint folder in the config file (engine.ckpt_dir)"})
	}
	if engine.Bool(s, "ckpt") && float64(engine.Int(s, "ckpt_min_free_gb")) <= a.opt.MinDiskGiB {
		errs = append(errs, engine.FieldError{Field: "ckpt_min_free_gb",
			Message: fmt.Sprintf("must be above the watchdog disk limit (%g GiB), or the watchdog stops the engine first", a.opt.MinDiskGiB)})
	}
	for _, n := range slotSizes(s) {
		if n < minCtx || n > maxCtx {
			errs = append(errs, engine.FieldError{Field: "slot_ctx", Message: fmt.Sprintf("each size must be in %d..%d", minCtx, maxCtx)})
			break
		}
	}
	return errs
}

const minCtx, maxCtx = 4096, 1048576 // tokens of a slot

// slotSizes are the sizes of slots that differ, or nil: then there are slots times ctx.
func slotSizes(s map[string]any) []int {
	v := engine.Str(s, "slot_ctx")
	if v == "" {
		return nil
	}
	var out []int
	for _, x := range strings.Split(v, ",") {
		n, _ := strconv.Atoi(x)
		out = append(out, n)
	}
	return out
}

// Capacity: the longest conversation is what the largest slot has room for.
func (a *Adapter) Capacity(s map[string]any) (int, int) {
	if sizes := slotSizes(s); sizes != nil {
		return len(sizes), slices.Max(sizes)
	}
	return engine.Int(s, "slots"), engine.Int(s, "ctx")
}

func (a *Adapter) Numerics(s map[string]any) string {
	return fmt.Sprintf("kv=%s;layer_bits=%d;mxfp4_only=%t;engine=%s", engine.Str(s, "kv"), engine.Int(s, "layer_bits"), engine.Bool(s, "mxfp4_only"), a.binFP)
}

// Launch builds argv and env. The engine listens on 127.0.0.1 only.
func (a *Adapter) Launch(s map[string]any) (engine.Launch, error) {
	a.sized.Store(a.opt.SayWaiting || engine.Str(s, "slot_ctx") != "")
	return a.launch(s)
}

func (a *Adapter) launch(s map[string]any) (engine.Launch, error) {
	itoa := strconv.Itoa
	args := []string{"--model", a.opt.Weights}
	if a.opt.Mmproj != "" {
		args = append(args, "--mmproj", a.opt.Mmproj)
	}
	args = append(args,
		"--served-model-name", a.opt.ModelID,
		"--host", "127.0.0.1",
		"--port", itoa(a.opt.Port),
	)
	if v := engine.Str(s, "slot_ctx"); v != "" {
		args = append(args, "--slot-ctx", v)
	} else {
		args = append(args, "--ctx", itoa(engine.Int(s, "ctx")), "--slots", itoa(engine.Int(s, "slots")))
	}
	args = append(args,
		"--kv", engine.Str(s, "kv"),
		"--promote", itoa(engine.Int(s, "promote")),
		"--expert-profile", engine.Str(s, "expert_profile"),
		"--vram-reserve-gb", strconv.FormatFloat(engine.Float(s, "vram_reserve_gb"), 'f', -1, 64),
		"--chunk", itoa(engine.Int(s, "chunk")),
		"--lookup", itoa(engine.Int(s, "lookup")),
	)
	if n := engine.Int(s, "cpu_threads"); n > 0 {
		args = append(args, "--cpu-threads", itoa(n))
	}
	if engine.Bool(s, "ckpt") {
		if a.opt.CkptDir == "" {
			return engine.Launch{}, errors.New("checkpoints are on but engine.ckpt_dir is not set")
		}
		args = append(args, "--ckpt-dir", a.opt.CkptDir,
			"--ckpt-pool-gb", itoa(engine.Int(s, "ckpt_pool_gb")),
			"--ckpt-min-free-gb", itoa(engine.Int(s, "ckpt_min_free_gb")),
			"--ckpt-chunk", itoa(engine.Int(s, "ckpt_chunk")))
	}
	env := []string{"PATH=/usr/local/bin:/usr/bin:/bin"}
	if home, err := os.UserHomeDir(); err == nil {
		env = append(env, "HOME="+home)
	}
	for k, v := range a.opt.Env {
		env = append(env, k+"="+v)
	}
	b01 := map[bool]string{true: "1", false: "0"}
	env = append(env,
		"STRATA_LAYER_BITS=all:"+itoa(engine.Int(s, "layer_bits")),
		"STRATA_MXFP4_ONLY="+b01[engine.Bool(s, "mxfp4_only")],
		"STRATA_ADAPT="+b01[engine.Bool(s, "adapt")],
		"STRATA_PASS_CONVS="+itoa(engine.Int(s, "pass_convs")),
	)
	switch engine.Str(s, "pcie_cold_prefill") {
	case "on":
		env = append(env, "STRATA_PCIE_COLD_PREFILL=1")
	case "off":
		env = append(env, "STRATA_PCIE_COLD_PREFILL=0")
	}
	if p := engine.Str(s, "slot_plan"); p != "" {
		env = append(env, "STRATA_SLOT_PLAN="+p)
	}
	return engine.Launch{Path: a.opt.Binary, Args: args, Env: env, Dir: a.opt.WorkDir, Port: a.opt.Port}, nil
}

type health struct {
	Status     string           `json:"status"`
	SlotList   []engine.SlotUse `json:"slot_list"` // this and the next two: not from older builds
	TokenBytes int64            `json:"kv_token_bytes"`
	StateBytes int64            `json:"state_bytes"`
	SlotBytes  int64            `json:"slot_bytes"` // an engine that says itself what a slot takes besides its tokens
	Forget     bool             `json:"forget"`
	Room       int              `json:"context_room"` // when the slots share it
}

func (a *Adapter) health(ctx context.Context) (*health, error) {
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, a.base()+"/health", nil)
	resp, err := a.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	var h health
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&h); err != nil {
		return nil, err
	}
	if resp.StatusCode != 200 || h.Status != "ok" {
		return nil, fmt.Errorf("health: HTTP %d, status %q", resp.StatusCode, h.Status)
	}
	a.forgets.Store(h.Forget)
	return &h, nil
}

// Health asks the engine's /health.
func (a *Adapter) Health(ctx context.Context) error {
	_, err := a.health(ctx)
	return err
}

// SlotReport reads the slots from the engine's /health.
func (a *Adapter) SlotReport(ctx context.Context) (*engine.SlotReport, error) {
	h, err := a.health(ctx)
	if err != nil || h.SlotList == nil {
		return nil, err
	}
	r := &engine.SlotReport{Slots: h.SlotList, Room: max(0, h.Room)}
	if h.TokenBytes > 0 {
		// Each slot has its state and a copy of it on the card, a buffer for saving it, and up to four points to go back to.
		r.Memory = &engine.Memory{TokenBytes: h.TokenBytes, SlotBytes: 7 * h.StateBytes}
		if h.SlotBytes > 0 {
			r.Memory.SlotBytes = h.SlotBytes
		}
	}
	return r, nil
}

// Info runs "binary --version" once (it prints and exits before touching the GPU).
func (a *Adapter) Info(ctx context.Context) engine.Info {
	a.verOnce.Do(func() {
		a.version = "unknown"
		if !a.opt.VersionProbe {
			return
		}
		l, _ := a.launch(schema.Defaults())
		cmd := exec.CommandContext(ctx, a.opt.Binary, "--version")
		cmd.Env = l.Env
		out, err := cmd.Output()
		if err == nil {
			f := strings.Fields(string(out))
			if len(f) >= 2 {
				a.version = f[len(f)-1]
			}
		}
	})
	return engine.Info{Name: "strata-nemochonk", Version: a.version}
}

// engineReq is a request without its messages: see bodyOf.
type engineReq struct {
	Model          string          `json:"model"`
	Stream         bool            `json:"stream"`
	MaxTokens      int             `json:"max_completion_tokens"`
	Temperature    *float64        `json:"temperature,omitempty"`
	TopP           *float64        `json:"top_p,omitempty"`
	MinP           *float64        `json:"min_p,omitempty"`
	TopK           *int            `json:"top_k,omitempty"`
	Seed           *int64          `json:"seed,omitempty"`
	Stop           []string        `json:"stop,omitempty"`
	Tools          json.RawMessage `json:"tools,omitempty"`
	ToolChoice     json.RawMessage `json:"tool_choice,omitempty"`
	ResponseFormat json.RawMessage `json:"response_format,omitempty"`
	Effort         string          `json:"reasoning_effort,omitempty"`
	Budget         int             `json:"reasoning_budget_tokens,omitempty"` // this and the notes: pyroclast only
	Notes          []thinking.Note `json:"reasoning_notes,omitempty"`
	PauseAfter     int             `json:"pause_after,omitempty"`
	SayWaiting     bool            `json:"say_waiting,omitempty"` // only for slots of different sizes
	Keep           *keep           `json:"keep,omitempty"`
}

// keep names the conversation, so that the engine can forget it.
type keep struct {
	ID string `json:"id"`
}

// resumeReq goes on with a paused reply: the engine kept the rest of the first request.
type resumeReq struct {
	ResumeID   string `json:"resume_id"`
	Stream     bool   `json:"stream"`
	PauseAfter int    `json:"pause_after,omitempty"`
	SayWaiting bool   `json:"say_waiting,omitempty"`
}

type chunk struct {
	Choices []struct {
		Delta struct {
			Content   *string           `json:"content"`
			Reasoning *string           `json:"reasoning_content"`
			ToolCalls []json.RawMessage `json:"tool_calls"`
		} `json:"delta"`
		FinishReason *string `json:"finish_reason"`
		ResumeID     string  `json:"resume_id"`
	} `json:"choices"`
	Usage *struct {
		PromptTokens     int `json:"prompt_tokens"`
		CompletionTokens int `json:"completion_tokens"`
		PromptDetails    struct {
			CachedTokens int  `json:"cached_tokens"`
			DiskTokens   *int `json:"disk_tokens"`
			NewTokens    *int `json:"new_tokens"`
		} `json:"prompt_tokens_details"`
		CompletionDetails *struct {
			ReasoningTokens *int `json:"reasoning_tokens"`
		} `json:"completion_tokens_details"`
	} `json:"usage"`
	Timings *engine.Timings    `json:"timings"`
	Prompt  *engine.PromptRead `json:"prompt"`
	Error   *engineError       `json:"error"`
	Queued  *bool              `json:"queued"`  // it waits inside the engine for a slot that is large enough:
	Slots   int                `json:"slots"`   // there are so many,
	Waiting int                `json:"waiting"` // and so many requests wait for one of them
}

type engineError struct {
	Message string `json:"message"`
	Type    string `json:"type"`
	Code    string `json:"code"`
}

// asError turns what the engine says into the node's error. status is 0 when it came in a stream that had begun.
func (e *engineError) asError(status int) error {
	msg := fmt.Sprintf("engine returned HTTP %d", status)
	if e != nil && e.Message != "" {
		msg = e.Message
	}
	switch {
	case e != nil && e.Code == errNoSuchReply.Code:
		return errNoSuchReply
	case e != nil && e.Code == errDeleted.Code:
		return errDeleted
	case strings.Contains(msg, "exceeds configured max_ctx"):
		return &engine.Error{Status: 400, Code: "context_length_exceeded", Message: "the prompt is longer than the model's context window"}
	case status == 400 || (status == 0 && e.Type == "invalid_request_error"):
		return &engine.Error{Status: 400, Code: "invalid_request", Message: msg}
	}
	return &engine.Error{Status: 502, Code: "engine_error", Message: msg}
}

// bodyOf adds the messages to a request's other fields. They are read from where they are kept, without a copy: a
// conversation can have many megabytes of pictures.
func bodyOf(fields []byte, messages []json.RawMessage) (body func() io.Reader, size int64) {
	parts := [][]byte{fields}
	if len(messages) > 0 {
		parts = [][]byte{fields[:len(fields)-1]}
		sep := []byte(`,"messages":[`)
		for _, m := range messages {
			parts = append(parts, sep, m)
			sep = []byte(",")
		}
		parts = append(parts, []byte("]}"))
	}
	for _, p := range parts {
		size += int64(len(p))
	}
	return func() io.Reader {
		readers := make([]io.Reader, len(parts))
		for i, p := range parts {
			readers[i] = bytes.NewReader(p)
		}
		return io.MultiReader(readers...)
	}, size
}

// Chat sends one request to the engine (always streaming) and turns its chunks into Deltas.
func (a *Adapter) Chat(ctx context.Context, r *engine.ChatRequest, emit func(engine.Delta) error) (*engine.Final, error) {
	first := engineReq{
		Model: r.Model, Stream: true, MaxTokens: r.MaxTokens,
		Temperature: r.Temperature, TopP: r.TopP, MinP: r.MinP, TopK: r.TopK, Seed: r.Seed, Stop: r.Stop,
		Tools: r.Tools, ToolChoice: r.ToolChoice, ResponseFormat: r.ResponseFormat, Effort: r.Effort,
		Budget: r.Budget.Tokens, Notes: r.Budget.Notes,
		PauseAfter: r.PauseAfter, SayWaiting: a.sized.Load(),
	}
	if r.Keep != "" && a.forgets.Load() {
		first.Keep = &keep{r.Keep}
	}
	var in any = first
	if r.ResumeID != "" {
		in = resumeReq{ResumeID: r.ResumeID, Stream: true, PauseAfter: r.PauseAfter, SayWaiting: a.sized.Load()}
	}
	fields, err := json.Marshal(in)
	if err != nil {
		return nil, err
	}
	body, size := bodyOf(fields, r.Messages)
	req, _ := http.NewRequestWithContext(ctx, http.MethodPost, a.base()+"/v1/chat/completions", body())
	req.ContentLength = size
	req.GetBody = func() (io.ReadCloser, error) { return io.NopCloser(body()), nil }
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "text/event-stream")
	resp, err := a.client.Do(req)
	if err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return nil, &engine.Error{Status: 502, Code: "engine_error", Message: "engine connection failed"}
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		var e chunk
		_ = json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&e)
		return nil, e.Error.asError(resp.StatusCode)
	}
	rd := bufio.NewReaderSize(resp.Body, 64<<10)
	var final *engine.Final
	for {
		line, err := readLine(rd, 16<<20)
		if err != nil {
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}
			if final != nil {
				return final, nil
			}
			return nil, &engine.Error{Status: 502, Code: "engine_error", Message: "engine closed the stream before the end"}
		}
		data, ok := strings.CutPrefix(line, "data:")
		if !ok {
			continue
		}
		data = strings.TrimSpace(data)
		if data == "[DONE]" {
			if final == nil {
				return nil, &engine.Error{Status: 502, Code: "engine_error", Message: "engine ended without a finish reason"}
			}
			return final, nil
		}
		var c chunk
		if err := json.Unmarshal([]byte(data), &c); err != nil {
			return nil, &engine.Error{Status: 502, Code: "engine_error", Message: "engine sent a malformed chunk"}
		}
		if c.Error != nil {
			return nil, c.Error.asError(0)
		}
		if c.Queued != nil {
			q := engine.Queued{On: *c.Queued, Slots: c.Slots, Waiting: c.Waiting}
			if err := emit(engine.Delta{Queued: &q}); err != nil {
				return nil, err
			}
			continue
		}
		if c.Prompt != nil {
			if err := emit(engine.Delta{Prompt: c.Prompt}); err != nil {
				return nil, err
			}
		}
		for _, ch := range c.Choices {
			d := engine.Delta{ToolCalls: ch.Delta.ToolCalls}
			if ch.Delta.Reasoning != nil {
				d.Reasoning = *ch.Delta.Reasoning
			}
			if ch.Delta.Content != nil {
				d.Content = *ch.Delta.Content
			}
			if d.Reasoning != "" || d.Content != "" || len(d.ToolCalls) > 0 {
				if err := emit(d); err != nil {
					return nil, err
				}
			}
			if ch.FinishReason != nil && *ch.FinishReason != "" {
				final = &engine.Final{FinishReason: *ch.FinishReason, ResumeID: ch.ResumeID}
			}
		}
		if final != nil && c.Usage != nil {
			final.PromptTokens = c.Usage.PromptTokens
			final.CompletionTokens = c.Usage.CompletionTokens
			final.CachedTokens = c.Usage.PromptDetails.CachedTokens
			final.DiskTokens = c.Usage.PromptDetails.DiskTokens
			final.NewTokens = c.Usage.PromptDetails.NewTokens
			if c.Usage.CompletionDetails != nil {
				final.ReasoningTokens = c.Usage.CompletionDetails.ReasoningTokens
			}
		}
		if final != nil && c.Timings != nil {
			final.Timings = *c.Timings
		}
	}
}

var errNoSuchReply = &engine.Error{Status: 404, Code: "resume_not_found",
	Message: "no paused reply with this resume_id: it is unknown, was already resumed, has expired, or the engine restarted"}

var errDeleted = &engine.Error{Status: 410, Code: "conversation_deleted", Message: "this conversation was deleted"}

// CanForget: as the engine's /health said last.
func (a *Adapter) CanForget() bool { return a.forgets.Load() }

// Forget has the engine remove what only this conversation had. It answers when that's done.
func (a *Adapter) Forget(ctx context.Context, keep string) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodDelete, a.base()+"/v1/conversations/"+url.PathEscape(keep), nil)
	if err != nil {
		return err
	}
	resp, err := a.client.Do(req)
	if err != nil {
		return errors.New("no answer from the engine")
	}
	defer resp.Body.Close()
	if resp.StatusCode == 200 {
		return nil
	}
	var e chunk
	_ = json.NewDecoder(io.LimitReader(resp.Body, 1<<16)).Decode(&e)
	if e.Error != nil && e.Error.Message != "" {
		return fmt.Errorf("the engine: %s", e.Error.Message)
	}
	return fmt.Errorf("the engine returned HTTP %d", resp.StatusCode)
}

// Release frees a paused reply. The engine answers 404 when it has none with this id.
func (a *Adapter) Release(ctx context.Context, resumeID string) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodDelete, a.base()+"/v1/chat/completions/"+url.PathEscape(resumeID), nil)
	if err != nil {
		return err
	}
	resp, err := a.client.Do(req)
	if err != nil {
		return errNoSuchReply // no engine, so no paused replies either
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return errNoSuchReply
	}
	return nil
}

// readLine reads one line without its end, failing on lines longer than max.
func readLine(r *bufio.Reader, max int) (string, error) {
	var buf []byte
	for {
		part, isPrefix, err := r.ReadLine()
		if err != nil {
			return "", err
		}
		buf = append(buf, part...)
		if len(buf) > max {
			return "", errors.New("line too long")
		}
		if !isPrefix {
			return string(buf), nil
		}
	}
}
