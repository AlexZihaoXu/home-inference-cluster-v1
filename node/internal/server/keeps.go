package server

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"net/http"
	"regexp"
	"sync"
	"time"

	"github.com/AlexZihaoXu/inference-v1/node/internal/engine"
)

// A caller can name a request's conversation ("keep") and later have it forgotten: DELETE /v1/conversations/{id}.

type keepBody struct {
	ID string `json:"id"`
}

// keepOf is what a conversation is called from here on, in this node's memory and in the engine: nothing in it says whose
// it is, and each key can only mean its own.
func keepOf(key, id string) string {
	h := sha256.Sum256([]byte("inference-keep-v1\x00" + key + "\x00" + id))
	return hex.EncodeToString(h[:])
}

var keepPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{1,128}$`)

var errDeleted = errors.New("this conversation was deleted")

func deletedErr() *APIError {
	return apiErr(410, "conversation_deleted", "this conversation was deleted")
}

// keeps knows the conversations that have a request running, and those that were deleted. An id is never used again, so a
// request that comes after its deletion is a late one, and is refused.
type keeps struct {
	mu      sync.Mutex
	running map[string]map[int]context.CancelCauseFunc
	left    chan struct{} // closed, and made anew, when one ends
	next    int
	gone    map[string]struct{}
	order   []string
}

const mostGone = 100000

// enter puts a request on the list. Its context is cancelled when the conversation is deleted. false: it was already.
func (k *keeps) enter(ctx context.Context, keep string) (context.Context, func(), bool) {
	if keep == "" {
		return ctx, func() {}, true
	}
	k.mu.Lock()
	defer k.mu.Unlock()
	if _, gone := k.gone[keep]; gone {
		return nil, nil, false
	}
	ctx, cancel := context.WithCancelCause(ctx)
	if k.running == nil {
		k.running, k.left = map[string]map[int]context.CancelCauseFunc{}, make(chan struct{})
	}
	if k.running[keep] == nil {
		k.running[keep] = map[int]context.CancelCauseFunc{}
	}
	k.next++
	n := k.next
	k.running[keep][n] = cancel
	return ctx, sync.OnceFunc(func() {
		cancel(nil)
		k.mu.Lock()
		defer k.mu.Unlock()
		if delete(k.running[keep], n); len(k.running[keep]) == 0 {
			delete(k.running, keep)
		}
		close(k.left)
		k.left = make(chan struct{})
	}), true
}

// bury ends the requests of a conversation, and lets no other begin.
func (k *keeps) bury(keep string) {
	k.mu.Lock()
	defer k.mu.Unlock()
	if _, gone := k.gone[keep]; !gone {
		if k.gone == nil {
			k.gone = map[string]struct{}{}
		}
		k.gone[keep] = struct{}{}
		k.order = append(k.order, keep)
		if len(k.order) > mostGone {
			delete(k.gone, k.order[0])
			k.order = k.order[1:]
		}
	}
	for _, cancel := range k.running[keep] {
		cancel(errDeleted)
	}
}

// wait returns when no request of it runs any more; false: that took too long.
func (k *keeps) wait(ctx context.Context, keep string) bool {
	for {
		k.mu.Lock()
		n, left := len(k.running[keep]), k.left
		k.mu.Unlock()
		if n == 0 {
			return true
		}
		select {
		case <-left:
		case <-ctx.Done():
			return false
		}
	}
}

// Together less than the 30 s after which callers may give up.
const (
	forgetWait    = 5 * time.Second
	forgetTimeout = 27 * time.Second
)

// forget makes this node and its engine forget a conversation. 204 only when nothing of it is left here: whoever gets
// anything else asks again later.
func (s *Server) forget(w http.ResponseWriter, r *http.Request) {
	if s.Cfg.ProxyOnly() {
		writeError(w, r, apiErr(404, "no_engine", "this node has no engine or models: it is a web proxy only"))
		return
	}
	id := r.PathValue("id")
	if !keepPattern.MatchString(id) {
		writeError(w, r, bad("id", "1 to 128 of A-Z a-z 0-9 _ -"))
		return
	}
	keep := keepOf(actorOf(r).key.Name, id)
	s.keeps.bury(keep)
	// Goes on when the caller doesn't wait for it.
	ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), forgetTimeout)
	defer cancel()
	wctx, stop := context.WithTimeout(ctx, forgetWait)
	ended := s.keeps.wait(wctx, keep)
	stop()
	s.Threads.Forget(keep)
	later := func(status int, code, msg string) {
		e := apiErr(status, code, msg)
		if status == 503 {
			e.Headers = map[string]string{"Retry-After": "30"}
		}
		writeError(w, r, e)
	}
	f, can := s.Engine.Adapter.(engine.Forgetter)
	switch {
	case !ended:
		later(503, "not_forgotten", "a request of this conversation is still ending: ask again")
	case s.Engine.Status().State != engine.Ready:
		later(503, "engine_unavailable", "the engine is not ready, and may have saved something of this conversation: ask again when it is")
	case !can || !f.CanForget():
		later(501, "forget_unsupported", "this node's engine can't forget a conversation")
	default:
		if err := f.Forget(ctx, keep); err != nil {
			s.Log.Warn("a conversation could not be forgotten", "error", err.Error())
			later(503, "not_forgotten", "the engine could not forget all of this conversation: ask again")
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}
}
