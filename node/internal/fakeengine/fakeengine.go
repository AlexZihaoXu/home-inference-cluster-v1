// Package fakeengine is a tiny OpenAI-compatible engine for tests. It behaves like strata-nemochonk where the node
// cares: it sends no bytes until the prompt is read, streams reasoning_content then content, ends with usage and
// timings, and notices a gone client only when a write fails.
//
// Test binaries run it as the engine process: when FAKE_ENGINE=1, TestMain calls Main instead of the tests.
//
// The last user message picks the behaviour:
//
//	"slow:N"   wait N ms before the first byte (a long prompt)
//	"long"     stream 400 pieces, 20 ms apart
//	"toolong"  answer 400 "Prompt exceeds configured max_ctx", like the engine
//	"tool"     answer with a tool call
//	"large:N"  needs the largest of the slots in --slot-ctx, for N ms; when another has it, it waits and says so
//	           (say_waiting) every 50 ms, like the engine
//	"count:N"  the numbers 1..N, one token each: thinking, then text, then the arguments of a tool call, a third each
//	anything else: think "hmm " pieces (unless reasoning_effort is none or absent), then answer
//	           "effort=<reasoning_effort>", plus " images=N" when user messages held N image parts
//
// It forgets conversations (keep, DELETE /v1/conversations/{id}; recorded in events.log as "forget <id>"): their requests end
// or are refused with 410, and their paused replies are gone. FAKE_NO_FORGET=1: like an older build, which can't. FAKE_FORGET_FAIL=n:
// the first n deletions fail.
//
// "count:N" can be paused and resumed like the engine's replies (pause_after, resume_id, DELETE); a resume_id works once.
//
// Like the engine, it refuses (400) image parts without --mmproj, and image parts outside user messages. The image
// URLs it received are recorded as "images" in requests.jsonl, in order, and all messages as "messages".
//
// FAKE_RECORD=dir writes argv.json, env.json, and one line per request to requests.jsonl, "cancelled" lines to
// events.log. FAKE_FAIL_CTX=n exits at start when --ctx or --slot-ctx is n. FAKE_START_MS delays the start.
package fakeengine

import (
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

var recMu sync.Mutex

func record(name string, line string) {
	dir := os.Getenv("FAKE_RECORD")
	if dir == "" {
		return
	}
	recMu.Lock()
	defer recMu.Unlock()
	f, err := os.OpenFile(filepath.Join(dir, name), os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600)
	if err != nil {
		return
	}
	defer f.Close()
	f.WriteString(line + "\n")
}

// Main runs the fake engine; it never returns.
func Main() {
	args := os.Args[1:]
	get := func(name string) string {
		for i := 0; i+1 < len(args); i++ {
			if args[i] == name {
				return args[i+1]
			}
		}
		return ""
	}
	if len(args) == 1 && args[0] == "--version" { // the node's version probe: not recorded, so argv.json is the server's
		fmt.Println("strata-nemochonk 9.9.9-fake")
		os.Exit(0)
	}
	if dir := os.Getenv("FAKE_RECORD"); dir != "" {
		a, _ := json.Marshal(args)
		_ = os.WriteFile(filepath.Join(dir, "argv.json"), a, 0o600)
		e, _ := json.Marshal(os.Environ())
		_ = os.WriteFile(filepath.Join(dir, "env.json"), e, 0o600)
	}
	if f := os.Getenv("FAKE_FAIL_CTX"); f != "" && (f == get("--ctx") || f == get("--slot-ctx")) {
		fmt.Fprintln(os.Stderr, "fake: refusing this --ctx")
		os.Exit(1)
	}
	if ms, _ := strconv.Atoi(os.Getenv("FAKE_START_MS")); ms > 0 {
		time.Sleep(time.Duration(ms) * time.Millisecond)
	}
	model := get("--served-model-name")
	mmproj := get("--mmproj") != ""
	mux := http.NewServeMux()
	mux.HandleFunc("GET /health", func(w http.ResponseWriter, r *http.Request) {
		can := os.Getenv("FAKE_NO_FORGET") == ""
		if get("--slot-ctx") == "" { // like a build that does not know it
			fmt.Fprintf(w, `{"status":"ok","slots":2,"forget":%t}`, can)
			return
		}
		var list []string
		sizes := strings.Split(get("--slot-ctx"), ",")
		for i, n := range sizes {
			busy := i == len(sizes)-1 && len(large) > 0
			list = append(list, fmt.Sprintf(`{"ctx":%s,"tokens":%d,"busy":%t}`, n, 100*i, busy))
		}
		fmt.Fprintf(w, `{"status":"ok","slots":%d,"slot_list":[%s],"context_room":500000,"kv_token_bytes":6400,"state_bytes":1000,"forget":%t}`, len(sizes), strings.Join(list, ","), can)
	})
	mux.HandleFunc("POST /v1/chat/completions", func(w http.ResponseWriter, r *http.Request) { chat(w, r, model, mmproj) })
	mux.HandleFunc("DELETE /v1/chat/completions/{id}", func(w http.ResponseWriter, r *http.Request) {
		record("events.log", "release "+r.PathValue("id"))
		if _, ok := paused.LoadAndDelete(r.PathValue("id")); !ok {
			noSuchReply(w)
			return
		}
		w.Write([]byte(`{"deleted":true}`))
	})
	if os.Getenv("FAKE_NO_FORGET") == "" {
		var fails atomic.Int64
		n, _ := strconv.Atoi(os.Getenv("FAKE_FORGET_FAIL"))
		fails.Store(int64(n))
		mux.HandleFunc("DELETE /v1/conversations/{id}", func(w http.ResponseWriter, r *http.Request) {
			id := r.PathValue("id")
			record("events.log", "forget "+id)
			forgotten.Store(id, true)
			if fails.Add(-1) >= 0 {
				w.WriteHeader(500)
				w.Write([]byte(`{"error":{"message":"2 files could not be removed or written","type":"server_error","code":"not_forgotten"}}`))
				return
			}
			paused.Range(func(k, v any) bool {
				if v.(counting).keep == id {
					paused.Delete(k)
				}
				return true
			})
			w.Write([]byte(`{"deleted":true}`))
		})
	}
	fmt.Fprintln(os.Stderr, "[nc-http] fake engine listening")
	err := http.ListenAndServe("127.0.0.1:"+get("--port"), mux)
	fmt.Fprintln(os.Stderr, "fake:", err)
	os.Exit(1)
}

// imageURLs returns the URLs of the image_url parts, in order, or an error message the engine would send.
func imageURLs(msgs []struct {
	Role    string `json:"role"`
	Content any    `json:"content"`
}, mmproj bool) ([]string, string) {
	urls := []string{}
	for _, m := range msgs {
		parts, _ := m.Content.([]any)
		for _, p := range parts {
			pm, _ := p.(map[string]any)
			if pm["type"] != "image_url" {
				continue
			}
			if !mmproj {
				return nil, "image input requires --mmproj"
			}
			if m.Role != "user" {
				return nil, "image parts are only supported in user messages"
			}
			switch u := pm["image_url"].(type) {
			case string:
				urls = append(urls, u)
			case map[string]any:
				s, _ := u["url"].(string)
				urls = append(urls, s)
			}
		}
	}
	return urls, ""
}

// A paused "count:N": where it stands and its own token limit.
type counting struct {
	at, n, max int
	keep       string
}

var (
	paused    sync.Map // resume_id -> counting
	forgotten sync.Map // keep id -> true
	pausedID  atomic.Int64
)

// Who has the large slot, and how many wait for it.
var (
	large        = make(chan struct{}, 1)
	largeWaiting atomic.Int64
)

// takeLarge waits for the large slot; false: the client is gone.
func takeLarge(w http.ResponseWriter, r *http.Request, say bool) bool {
	select {
	case large <- struct{}{}:
		return true
	default:
	}
	largeWaiting.Add(1)
	defer largeWaiting.Add(-1)
	word := func(s string) {
		if say {
			fmt.Fprintf(w, "data: %s\n\n", s)
			w.(http.Flusher).Flush()
		}
	}
	for {
		word(fmt.Sprintf(`{"queued":true,"slots":1,"waiting":%d}`, largeWaiting.Load()))
		select {
		case large <- struct{}{}:
			word(`{"queued":false}`)
			return true
		case <-r.Context().Done():
			record("events.log", "cancelled while waiting")
			return false
		case <-time.After(50 * time.Millisecond):
		}
	}
}

func noSuchReply(w http.ResponseWriter) {
	w.WriteHeader(404)
	w.Write([]byte(`{"error":{"message":"No paused reply with this resume_id","type":"invalid_request_error","code":"resume_not_found"}}`))
}

func chat(w http.ResponseWriter, r *http.Request, model string, mmproj bool) {
	var req struct {
		Messages []struct {
			Role    string `json:"role"`
			Content any    `json:"content"`
		} `json:"messages"`
		Stream    bool   `json:"stream"`
		MaxTokens int    `json:"max_completion_tokens"`
		Effort    string `json:"reasoning_effort"`
		Pause     int    `json:"pause_after"`
		Resume    string `json:"resume_id"`
		Say       bool   `json:"say_waiting"`
		Keep      struct {
			ID string `json:"id"`
		} `json:"keep"`
	}
	raw := map[string]any{}
	dec := json.NewDecoder(r.Body)
	if err := dec.Decode(&raw); err != nil {
		http.Error(w, `{"error":{"message":"Invalid JSON body"}}`, 400)
		return
	}
	b, _ := json.Marshal(raw)
	_ = json.Unmarshal(b, &req)
	keys := []string{}
	for k := range raw {
		keys = append(keys, k)
	}
	images, imgErr := imageURLs(req.Messages, mmproj)
	if os.Getenv("FAKE_RECORD") != "" {
		rec, _ := json.Marshal(map[string]any{"keys": keys, "reasoning_effort": req.Effort, "stream": req.Stream,
			"max_completion_tokens": req.MaxTokens, "temperature": raw["temperature"], "images": images, "messages": raw["messages"], "keep": raw["keep"],
			"reasoning_budget_tokens": raw["reasoning_budget_tokens"], "reasoning_notes": raw["reasoning_notes"]})
		record("requests.jsonl", string(rec))
	}
	const deleted = `{"error":{"message":"This conversation was deleted","type":"invalid_request_error","code":"conversation_deleted"}}`
	isGone := func() bool { _, ok := forgotten.Load(req.Keep.ID); return ok }
	if isGone() {
		w.WriteHeader(410)
		w.Write([]byte(deleted))
		return
	}
	if imgErr != "" {
		w.WriteHeader(400)
		m, _ := json.Marshal(imgErr)
		fmt.Fprintf(w, `{"error":{"message":%s,"type":"invalid_request_error"}}`, m)
		return
	}
	last := ""
	if n := len(req.Messages); n > 0 {
		last, _ = req.Messages[n-1].Content.(string)
	}
	if last == "toolong" {
		w.WriteHeader(400)
		w.Write([]byte(`{"error":{"message":"Prompt exceeds configured max_ctx","type":"invalid_request_error"}}`))
		return
	}
	if ms, ok := strings.CutPrefix(last, "slow:"); ok {
		n, _ := strconv.Atoi(ms)
		time.Sleep(time.Duration(n) * time.Millisecond)
	}
	if ms, ok := strings.CutPrefix(last, "large:"); ok {
		if !takeLarge(w, r, req.Say) {
			return
		}
		defer func() { <-large }()
		if ms == "bad" { // an error after the stream has begun
			fmt.Fprint(w, `data: {"error":{"message":"image 1: broken","type":"invalid_request_error"}}`+"\n\n")
			return
		}
		n, _ := strconv.Atoi(ms)
		time.Sleep(time.Duration(n) * time.Millisecond)
	}
	max := req.MaxTokens
	if max <= 0 {
		max = 2048
	}
	var count counting
	if n, ok := strings.CutPrefix(last, "count:"); ok {
		count.n, _ = strconv.Atoi(n)
		count.max, count.keep = max, req.Keep.ID
	}
	if req.Resume != "" {
		c, ok := paused.LoadAndDelete(req.Resume)
		if !ok {
			noSuchReply(w)
			return
		}
		count = c.(counting)
		req.Keep.ID = count.keep
	}
	w.Header().Set("Content-Type", "text/event-stream")
	w.WriteHeader(200)
	fl := w.(http.Flusher)
	resumeID := ""
	send := func(delta string, finish string, tail string) bool {
		fr := "null"
		if finish != "" {
			fr = `"` + finish + `"`
			if resumeID != "" {
				fr += `,"resume_id":"` + resumeID + `"`
			}
		}
		_, err := fmt.Fprintf(w, `data: {"id":"x","object":"chat.completion.chunk","model":%q,"choices":[{"index":0,"delta":%s,"finish_reason":%s}]%s}`+"\n\n", model, delta, fr, tail)
		fl.Flush()
		return err == nil
	}
	send(`{"role":"assistant"}`, "", `,"prompt":{"tokens":57,"cached_tokens":12,"disk_tokens":5,"new_tokens":9}`)
	gen, finish := 0, "stop"
	piece := func(field, text string) bool {
		if gen >= max {
			finish = "length"
			return false
		}
		gen++
		t, _ := json.Marshal(text)
		if !send(`{"`+field+`":`+string(t)+`}`, "", "") {
			record("events.log", "cancelled")
			return false
		}
		return true
	}
	switch {
	case count.n > 0:
		for finish = "tool_calls"; count.at < count.n; {
			if count.at >= count.max {
				finish = "length"
				break
			}
			if req.Pause > 0 && gen >= req.Pause {
				finish, resumeID = "paused", fmt.Sprintf("rsm_fake%d", pausedID.Add(1))
				paused.Store(resumeID, count)
				break
			}
			count.at++
			gen++
			text, part := fmt.Sprintf("%d ", count.at), (count.at-1)*3/count.n
			switch {
			case part == 0:
				send(`{"reasoning_content":"`+text+`"}`, "", "")
			case part == 1:
				send(`{"content":"`+text+`"}`, "", "")
			case (count.at-2)*3/count.n < 2: // the call's first piece
				send(`{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"write","arguments":"`+text+`"}}]}`, "", "")
			default:
				send(`{"tool_calls":[{"index":0,"function":{"arguments":"`+text+`"}}]}`, "", "")
			}
		}
	case last == "long":
		for i := 0; i < 400; i++ {
			if isGone() {
				fmt.Fprint(w, "data: "+deleted+"\n\n")
				return
			}
			if !piece("content", "x") {
				if finish != "length" {
					return
				}
				break
			}
			time.Sleep(20 * time.Millisecond)
		}
	case last == "tool":
		gen++
		send(`{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"get_time","arguments":"{\"tz\":\"UTC\"}"}}]}`, "", "")
		finish = "tool_calls"
	default:
		ok := true
		if req.Effort != "" && req.Effort != "none" {
			for i := 0; i < 3 && ok; i++ {
				ok = piece("reasoning_content", "hmm ")
			}
		}
		if ok {
			answer := "effort=" + req.Effort
			if len(images) > 0 {
				answer += fmt.Sprintf(" images=%d", len(images))
			}
			piece("content", answer)
		}
	}
	tail := fmt.Sprintf(`,"usage":{"prompt_tokens":10,"completion_tokens":%d,"total_tokens":%d,"prompt_tokens_details":{"cached_tokens":4,"disk_tokens":3,"new_tokens":2}},"timings":{"cache_n":4,"prompt_n":6,"prompt_ms":12,"predicted_n":%d,"predicted_ms":%d}`, gen, 10+gen, gen, 10*gen+1)
	send(`{}`, finish, tail)
	fmt.Fprint(w, "data: [DONE]\n\n")
	fl.Flush()
	fmt.Fprintf(os.Stderr, "[nc-http] #1 SSE pp=6 tg=%d finish=%s\n", gen, finish)
}
