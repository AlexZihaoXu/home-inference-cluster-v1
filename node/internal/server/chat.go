package server

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"strings"
	"time"

	"github.com/AlexZihaoXu/inference-v1/node/internal/engine"
	"github.com/AlexZihaoXu/inference-v1/node/internal/models"
	"github.com/AlexZihaoXu/inference-v1/node/internal/thinking"
)

type chatBody struct {
	Model         string          `json:"model"`
	Messages      json.RawMessage `json:"messages"`
	Stream        bool            `json:"stream"`
	StreamOptions *struct {
		IncludeUsage bool `json:"include_usage"`
	} `json:"stream_options"`
	MaxTokens           *int            `json:"max_tokens"`
	MaxCompletionTokens *int            `json:"max_completion_tokens"`
	Temperature         *float64        `json:"temperature"`
	TopP                *float64        `json:"top_p"`
	MinP                *float64        `json:"min_p"`
	TopK                *int            `json:"top_k"`
	Seed                *int64          `json:"seed"`
	Stop                json.RawMessage `json:"stop"`
	Tools               json.RawMessage `json:"tools"`
	ToolChoice          json.RawMessage `json:"tool_choice"`
	ResponseFormat      json.RawMessage `json:"response_format"`
	N                   *int            `json:"n"`
	Logprobs            *bool           `json:"logprobs"`
	PauseAfter          *int            `json:"pause_after"`
	ResumeID            *string         `json:"resume_id"`
	thinking.Fields
}

type warning struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

func bad(param, msg string) *APIError {
	e := apiErr(400, "invalid_request", msg)
	e.Param = param
	return e
}

// readBody reads a JSON body with a size limit and a read deadline.
func (s *Server) readBody(w http.ResponseWriter, r *http.Request, v any) *APIError {
	rc := http.NewResponseController(w)
	_ = rc.SetReadDeadline(time.Now().Add(60 * time.Second))
	defer rc.SetReadDeadline(time.Time{})
	if ct := r.Header.Get("Content-Type"); ct != "" && !strings.HasPrefix(strings.ToLower(ct), "application/json") {
		return apiErr(415, "unsupported_media_type", "send application/json")
	}
	body := http.MaxBytesReader(w, r.Body, int64(s.Cfg.Limits.MaxBodyMiB)<<20)
	data, err := io.ReadAll(body)
	if err != nil {
		var mbe *http.MaxBytesError
		if errors.As(err, &mbe) {
			return apiErr(413, "payload_too_large", fmt.Sprintf("body larger than %d MiB (images count about 4/3 of their file size as base64, and every earlier image of the conversation is sent again)", s.Cfg.Limits.MaxBodyMiB))
		}
		return apiErr(400, "invalid_json", "could not read the body")
	}
	if err := json.Unmarshal(data, v); err != nil {
		return apiErr(400, "invalid_json", "body is not valid JSON for this endpoint: "+err.Error())
	}
	return nil
}

var roles = map[string]bool{"system": true, "developer": true, "user": true, "assistant": true, "tool": true}

// checkMessages checks shape only; the text is never logged.
func checkMessages(raw json.RawMessage, m *models.Model) *APIError {
	var msgs []map[string]json.RawMessage
	if len(raw) == 0 || json.Unmarshal(raw, &msgs) != nil || len(msgs) == 0 {
		return bad("messages", "messages must be a non-empty array of objects")
	}
	for i, msg := range msgs {
		var role string
		if json.Unmarshal(msg["role"], &role) != nil || !roles[role] {
			return bad(fmt.Sprintf("messages[%d].role", i), "role must be system, developer, user, assistant or tool")
		}
		c := msg["content"]
		if len(c) == 0 || string(c) == "null" {
			continue
		}
		var str string
		if json.Unmarshal(c, &str) == nil {
			continue
		}
		var parts []imagePart
		if json.Unmarshal(c, &parts) != nil {
			return bad(fmt.Sprintf("messages[%d].content", i), "content must be a string or an array of parts")
		}
		for j, p := range parts {
			param := fmt.Sprintf("messages[%d].content[%d]", i, j)
			switch p.Type {
			case "text", "input_text":
			case "image_url", "input_image", "image":
				if !m.Images {
					return imageErr(400, "images_not_supported", param, "this model does not take images")
				}
				if e := checkImagePart(p, role, param); e != nil {
					return e
				}
			default:
				return bad(param, fmt.Sprintf("content part type %q is not supported", p.Type))
			}
		}
	}
	return nil
}

func parseStop(raw json.RawMessage) ([]string, *APIError) {
	if len(raw) == 0 || string(raw) == "null" {
		return nil, nil
	}
	var one string
	if json.Unmarshal(raw, &one) == nil {
		raw, _ = json.Marshal([]string{one})
	}
	var list []string
	if json.Unmarshal(raw, &list) != nil || len(list) > 4 {
		return nil, bad("stop", "stop must be a string or up to 4 strings")
	}
	for _, s := range list {
		if s == "" || len(s) > 256 {
			return nil, bad("stop", "each stop string must be 1..256 bytes")
		}
	}
	return list, nil
}

func isNull(raw json.RawMessage) bool { return len(raw) == 0 || string(raw) == "null" }

// prepared is a checked request.
type prepared struct {
	model    *models.Model
	req      engine.ChatRequest
	stream   bool
	usage    bool
	effort   thinking.Result
	warnings []warning
}

func (s *Server) prepare(b *chatBody) (*prepared, *APIError) {
	m := s.model(b.Model)
	if m == nil {
		e := apiErr(404, "model_not_found", fmt.Sprintf("model %q is not served by this node", b.Model))
		e.Param = "model"
		return nil, e
	}
	st := s.Engine.Status()
	pause := 0
	if b.PauseAfter != nil {
		pause = *b.PauseAfter
		if !b.Stream {
			return nil, bad("pause_after", "pause_after needs stream: true")
		}
		if pause < 1 {
			return nil, bad("pause_after", "must be 1 or more")
		}
		if st.MaxContext > 0 {
			pause = min(pause, st.MaxContext) // no reply is longer
		}
	}
	if b.ResumeID != nil {
		return resume(b, m, pause)
	}
	if e := checkMessages(b.Messages, m); e != nil {
		return nil, e
	}
	if b.N != nil && *b.N != 1 {
		return nil, bad("n", "only n=1 is supported")
	}
	if b.Logprobs != nil && *b.Logprobs {
		return nil, bad("logprobs", "logprobs are not supported")
	}
	if !isNull(b.Tools) && !m.Tools {
		return nil, bad("tools", "this model does not take tools")
	}
	p := &prepared{model: m, stream: b.Stream, usage: b.includeUsage()}
	if !b.Stream {
		p.usage = true
	}
	maxTok := m.Defaults.MaxTokens
	if b.MaxCompletionTokens != nil {
		maxTok = *b.MaxCompletionTokens
	} else if b.MaxTokens != nil {
		maxTok = *b.MaxTokens
	}
	if maxTok < 1 || (st.MaxContext > 0 && maxTok > st.MaxContext) {
		return nil, bad("max_completion_tokens", fmt.Sprintf("must be 1..%d (counts thinking and answer)", st.MaxContext))
	}
	r := engine.ChatRequest{Model: m.ID, Messages: b.Messages, MaxTokens: maxTok, Seed: b.Seed,
		Tools: b.Tools, ToolChoice: b.ToolChoice, ResponseFormat: b.ResponseFormat, PauseAfter: pause}
	pick := func(v, d *float64) *float64 {
		if v != nil {
			return v
		}
		return d
	}
	r.Temperature, r.TopP, r.MinP = pick(b.Temperature, m.Defaults.Temperature), pick(b.TopP, m.Defaults.TopP), pick(b.MinP, m.Defaults.MinP)
	r.TopK = b.TopK
	if r.TopK == nil {
		r.TopK = m.Defaults.TopK
	}
	switch {
	case r.Temperature != nil && (*r.Temperature < 0 || *r.Temperature > 2):
		return nil, bad("temperature", "must be 0..2")
	case r.TopP != nil && (*r.TopP <= 0 || *r.TopP > 1):
		return nil, bad("top_p", "must be in (0, 1]")
	case r.MinP != nil && (*r.MinP < 0 || *r.MinP > 1):
		return nil, bad("min_p", "must be 0..1")
	case r.TopK != nil && (*r.TopK < 0 || *r.TopK > 1000):
		return nil, bad("top_k", "must be 0..1000")
	case r.Seed != nil && *r.Seed < 0:
		return nil, bad("seed", "must be 0 or more")
	}
	var e *APIError
	if r.Stop, e = parseStop(b.Stop); e != nil {
		return nil, e
	}
	treq, err := thinking.FromRequest(b.Fields)
	if err != nil {
		return nil, bad("reasoning_effort", err.Error())
	}
	p.effort = m.Thinking.Resolve(treq)
	r.Effort = p.effort.EngineValue
	if p.effort.Note != "" {
		p.warnings = append(p.warnings, warning{Code: "reasoning_effort_adjusted", Message: p.effort.Note})
	}
	p.req = r
	return p, nil
}

var resumeIDPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)

// resume checks a request that goes on with a paused reply. The engine kept the first request, so nothing that would
// change the reply may come with it.
func resume(b *chatBody, m *models.Model, pause int) (*prepared, *APIError) {
	switch {
	case !resumeIDPattern.MatchString(*b.ResumeID):
		return nil, bad("resume_id", "not a resume_id of this API")
	case !b.Stream:
		return nil, bad("resume_id", "resume_id needs stream: true")
	case !isNull(b.Messages):
		return nil, bad("messages", "messages can't be sent with resume_id: the reply goes on from its first request")
	}
	return &prepared{model: m, stream: true, usage: b.includeUsage(),
		req: engine.ChatRequest{Model: m.ID, PauseAfter: pause, ResumeID: *b.ResumeID}}, nil
}

func (b *chatBody) includeUsage() bool { return b.StreamOptions != nil && b.StreamOptions.IncludeUsage }

// release forgets a paused reply that will not be resumed.
func (s *Server) release(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("resume_id")
	if s.Cfg.ProxyOnly() || !resumeIDPattern.MatchString(id) {
		writeError(w, r, apiErr(404, "resume_not_found", "no paused reply with this resume_id"))
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), releaseTimeout)
	defer cancel()
	if err := s.Engine.Adapter.Release(ctx, id); err != nil {
		writeError(w, r, engineErr(err))
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

const releaseTimeout = 5 * time.Second

func newCompletionID() string {
	b := make([]byte, 12)
	_, _ = rand.Read(b)
	return "chatcmpl-" + hex.EncodeToString(b)
}

// toolAcc merges streamed tool call pieces by index (OpenAI streaming rules).
type toolAcc struct {
	Index    int    `json:"-"`
	ID       string `json:"id"`
	Type     string `json:"type"`
	Function struct {
		Name      string `json:"name"`
		Arguments string `json:"arguments"`
	} `json:"function"`
}

func mergeTools(acc []*toolAcc, pieces []json.RawMessage) []*toolAcc {
	for _, raw := range pieces {
		var p struct {
			Index    int    `json:"index"`
			ID       string `json:"id"`
			Type     string `json:"type"`
			Function struct {
				Name      string `json:"name"`
				Arguments string `json:"arguments"`
			} `json:"function"`
		}
		if json.Unmarshal(raw, &p) != nil {
			continue
		}
		var t *toolAcc
		for _, x := range acc {
			if x.Index == p.Index {
				t = x
			}
		}
		if t == nil {
			t = &toolAcc{Index: p.Index, Type: "function"}
			acc = append(acc, t)
		}
		if p.ID != "" {
			t.ID = p.ID
		}
		if p.Type != "" {
			t.Type = p.Type
		}
		t.Function.Name += p.Function.Name
		t.Function.Arguments += p.Function.Arguments
	}
	return acc
}

func usageJSON(f *engine.Final) map[string]any {
	u := map[string]any{
		"prompt_tokens":         f.PromptTokens,
		"completion_tokens":     f.CompletionTokens,
		"total_tokens":          f.PromptTokens + f.CompletionTokens,
		"prompt_tokens_details": map[string]any{"cached_tokens": f.CachedTokens},
	}
	if f.DiskTokens != nil {
		u["prompt_tokens_details"].(map[string]any)["disk_tokens"] = *f.DiskTokens
	}
	if f.NewTokens != nil {
		u["prompt_tokens_details"].(map[string]any)["new_tokens"] = *f.NewTokens
	}
	if f.ReasoningTokens != nil {
		u["completion_tokens_details"] = map[string]any{"reasoning_tokens": *f.ReasoningTokens}
	}
	return u
}

func timingsJSON(f *engine.Final, queueMs int64) map[string]any {
	return map[string]any{"queue_ms": queueMs, "prompt_n": f.Timings.PromptN, "prompt_ms": f.Timings.PromptMs,
		"predicted_n": f.Timings.PredictedN, "predicted_ms": f.Timings.PredictedMs}
}

func engineErr(err error) *APIError {
	var ee *engine.Error
	if errors.As(err, &ee) {
		return apiErr(ee.Status, ee.Code, ee.Message)
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return apiErr(504, "timeout", "the request took longer than the node allows")
	}
	if errors.Is(err, context.Canceled) {
		return apiErr(503, "engine_unavailable", "the request was cancelled (engine stopping or client gone)")
	}
	return apiErr(502, "engine_error", "engine request failed")
}

func acquireErr(err error) *APIError {
	switch {
	case errors.Is(err, engine.ErrQueueFull):
		e := apiErr(429, "queue_full", err.Error())
		e.Headers = map[string]string{"Retry-After": "5"}
		return e
	case errors.Is(err, engine.ErrQueueWait):
		e := apiErr(503, "queue_timeout", err.Error())
		e.Headers = map[string]string{"Retry-After": "5"}
		return e
	case errors.Is(err, engine.ErrUnavailable):
		e := apiErr(503, "engine_unavailable", "the engine is not ready (starting, draining or stopped)")
		e.Headers = map[string]string{"Retry-After": "30"}
		return e
	}
	return apiErr(499, "client_closed", "client went away")
}

func (s *Server) chat(w http.ResponseWriter, r *http.Request) {
	if s.Cfg.ProxyOnly() {
		writeError(w, r, apiErr(404, "no_engine", "this node has no engine or models: it is a web proxy only"))
		return
	}
	var b chatBody
	if e := s.readBody(w, r, &b); e != nil {
		writeError(w, r, e)
		return
	}
	p, e := s.prepare(&b)
	if e != nil {
		writeError(w, r, e)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), time.Duration(s.Cfg.Limits.RequestTimeoutS)*time.Second)
	defer cancel()

	id, created := newCompletionID(), time.Now().Unix()
	fp := s.fingerprint(p.model)
	resumed := p.req.ResumeID != "" // the applied effort was reported with the first part
	if !resumed {
		w.Header().Set("X-Reasoning-Effort", p.effort.Applied.String())
	}

	base := func() map[string]any {
		return map[string]any{"id": id, "object": "chat.completion.chunk", "created": created, "model": p.model.ID,
			"system_fingerprint": fp}
	}
	var sse *sseWriter
	openStream := func() {
		if sse != nil {
			return
		}
		sse = startSSE(w, time.Duration(s.Cfg.Limits.KeepAliveS)*time.Second, nil)
		c := base()
		c["choices"] = []any{map[string]any{"index": 0, "delta": map[string]any{"role": "assistant", "content": ""}, "finish_reason": nil}}
		if !resumed {
			c["reasoning_effort"] = p.effort.Applied
		}
		if len(p.warnings) > 0 {
			c["warnings"] = p.warnings
		}
		sse.event("", c)
	}
	t0 := time.Now()
	// Whether it waits for a slot, only for callers that also expect chunks without choices: they can't tell it from reading.
	waited := false
	sayQueued := func(on bool) {
		if !p.usage {
			return
		}
		c := base()
		c["choices"], c["queued"] = []any{}, on
		sse.event("", c)
	}
	var onQueue func()
	if p.stream {
		onQueue = func() {
			openStream()
			waited = true
			sayQueued(true)
		}
	}
	rctx, release, err := s.Engine.Acquire(ctx, onQueue)
	if err != nil {
		ae := acquireErr(err)
		if sse != nil {
			ae.RequestID = requestID(r)
			sse.event("", map[string]any{"error": ae})
			sse.close()
			return
		}
		writeError(w, r, ae)
		return
	}
	defer release()
	queueMs := time.Since(t0).Milliseconds()

	if p.stream {
		openStream()
		defer sse.close()
		if waited {
			sayQueued(false)
		}
		var content, reasoning bool
		tools := false
		final, err := s.Engine.Adapter.Chat(rctx, &p.req, func(d engine.Delta) error {
			if d.Prompt != nil {
				if !p.usage {
					return nil // only for callers that also expect chunks without choices
				}
				c := base()
				c["choices"], c["prompt"] = []any{}, d.Prompt
				if !sse.event("", c) {
					return errors.New("client gone")
				}
				return nil
			}
			delta := map[string]any{}
			if d.Reasoning != "" {
				delta["reasoning_content"] = d.Reasoning
				reasoning = true
			}
			if d.Content != "" {
				delta["content"] = d.Content
				content = true
			}
			if len(d.ToolCalls) > 0 {
				delta["tool_calls"] = d.ToolCalls
				tools = true
			}
			c := base()
			c["choices"] = []any{map[string]any{"index": 0, "delta": delta, "finish_reason": nil}}
			if !sse.event("", c) {
				return errors.New("client gone")
			}
			return nil
		})
		if err != nil {
			if r.Context().Err() != nil || !sse.ok() {
				return // client went away; the engine request was cancelled with it
			}
			s.Engine.Recent().Fail()
			ae := engineErr(err)
			ae.RequestID = requestID(r)
			sse.event("", map[string]any{"error": ae})
			return
		}
		s.Engine.Recent().Add(final.Timings)
		choice := map[string]any{"index": 0, "delta": map[string]any{}, "finish_reason": final.FinishReason}
		if final.FinishReason == "length" && !content && reasoning && !tools {
			choice["truncated_in_thinking"] = true
		}
		if final.ResumeID != "" {
			choice["resume_id"] = final.ResumeID
		}
		c := base()
		c["choices"] = []any{choice}
		if !sse.event("", c) && final.ResumeID != "" { // nobody got the id: free the reply now, not when it expires
			fctx, done := context.WithTimeout(context.Background(), releaseTimeout)
			defer done()
			_ = s.Engine.Adapter.Release(fctx, final.ResumeID)
			return
		}
		if p.usage {
			u := base()
			u["choices"] = []any{}
			u["usage"] = usageJSON(final)
			u["timings"] = timingsJSON(final, queueMs)
			if !resumed {
				u["reasoning_effort"] = p.effort.Applied
			}
			sse.event("", u)
		}
		sse.event("", "[DONE]")
		return
	}

	var content, reasoning strings.Builder
	var tools []*toolAcc
	final, err := s.Engine.Adapter.Chat(rctx, &p.req, func(d engine.Delta) error {
		reasoning.WriteString(d.Reasoning)
		content.WriteString(d.Content)
		tools = mergeTools(tools, d.ToolCalls)
		return nil
	})
	if err != nil {
		if r.Context().Err() != nil {
			return
		}
		s.Engine.Recent().Fail()
		writeError(w, r, engineErr(err))
		return
	}
	s.Engine.Recent().Add(final.Timings)
	msg := map[string]any{"role": "assistant", "content": content.String()}
	if content.Len() == 0 && len(tools) > 0 {
		msg["content"] = nil
	}
	if reasoning.Len() > 0 {
		msg["reasoning_content"] = reasoning.String()
	}
	if len(tools) > 0 {
		msg["tool_calls"] = tools
	}
	choice := map[string]any{"index": 0, "message": msg, "finish_reason": final.FinishReason}
	if final.FinishReason == "length" && content.Len() == 0 && reasoning.Len() > 0 && len(tools) == 0 {
		choice["truncated_in_thinking"] = true
	}
	resp := map[string]any{"id": id, "object": "chat.completion", "created": created, "model": p.model.ID,
		"system_fingerprint": fp, "choices": []any{choice}, "usage": usageJSON(final),
		"reasoning_effort": p.effort.Applied, "timings": timingsJSON(final, queueMs)}
	if len(p.warnings) > 0 {
		resp["warnings"] = p.warnings
	}
	writeJSON(w, 200, resp)
}
