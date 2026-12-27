// Package models holds the node's model list: IDs, capabilities, defaults, thinking levels and fingerprints.
package models

import (
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"

	"github.com/AlexZihaoXu/inference-v1/node/internal/config"
	"github.com/AlexZihaoXu/inference-v1/node/internal/thinking"
)

// MaxIDLength is the longest node model ID.
const MaxIDLength = 64

// idPattern: lowercase letters, digits, '-', '_' and '.'; starts and ends with a letter or digit.
var idPattern = regexp.MustCompile(`^[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$`)

// ValidID reports whether s is a valid node model ID.
func ValidID(s string) bool { return len(s) <= MaxIDLength && idPattern.MatchString(s) }

// Model is one model this node serves.
type Model struct {
	ID       string
	Weights  string // never sent out
	Mmproj   string // vision projector; never sent out
	Tools    bool
	Images   bool // true exactly when the engine runs with a projector (Mmproj set)
	Defaults config.ModelDefaults
	Thinking thinking.Map
	Created  int64 // weights file mtime, Unix seconds
}

// FromConfig checks one model entry.
func FromConfig(c config.ModelConfig) (*Model, error) {
	if !ValidID(c.ID) {
		return nil, fmt.Errorf("model id %q: use 1..64 of a-z 0-9 . _ -, starting and ending with a letter or digit", c.ID)
	}
	tm, err := thinking.NewMap(c.ThinkingLevels, c.Defaults.ReasoningEffort)
	if err != nil {
		return nil, fmt.Errorf("model %s: %w", c.ID, err)
	}
	if tm.Budgets, err = budgets(c.ThinkingBudgets, tm); err != nil {
		return nil, fmt.Errorf("model %s: thinking_budgets: %w", c.ID, err)
	}
	d := c.Defaults
	if d.MaxTokens < 1 {
		return nil, fmt.Errorf("model %s: defaults.max_tokens must be at least 1", c.ID)
	}
	if d.Temperature != nil && (*d.Temperature < 0 || *d.Temperature > 2) {
		return nil, fmt.Errorf("model %s: defaults.temperature not in 0..2", c.ID)
	}
	if d.TopP != nil && (*d.TopP <= 0 || *d.TopP > 1) {
		return nil, fmt.Errorf("model %s: defaults.top_p not in (0, 1]", c.ID)
	}
	if d.MinP != nil && (*d.MinP < 0 || *d.MinP > 1) {
		return nil, fmt.Errorf("model %s: defaults.min_p not in 0..1", c.ID)
	}
	if d.TopK != nil && (*d.TopK < 0 || *d.TopK > 1000) {
		return nil, fmt.Errorf("model %s: defaults.top_k not in 0..1000", c.ID)
	}
	m := &Model{ID: c.ID, Weights: c.Weights, Mmproj: c.Mmproj, Tools: c.Capabilities.Tools, Images: c.Mmproj != "",
		Defaults: d, Thinking: tm}
	if st, err := os.Stat(c.Weights); err == nil {
		m.Created = st.ModTime().Unix()
	}
	return m, nil
}

const (
	minBudget, maxBudget = 100, 1 << 20 // from 100 on, each percent is a place of its own
	maxNotes, maxNote    = 16, 1000
)

// budgets checks the budgets of a model's levels, and turns the places of their notes into tokens.
func budgets(in map[string]config.ThinkingBudget, tm thinking.Map) (map[thinking.Level]thinking.Budget, error) {
	out := map[thinking.Level]thinking.Budget{}
	for name, b := range in {
		l, ok := thinking.Parse(name)
		if _, has := tm.Engine[l]; !ok || l.String() != name || !has {
			return nil, fmt.Errorf("%q is not one of the model's thinking_levels", name)
		}
		if l == thinking.None {
			return nil, errors.New("none doesn't think, so it can't have a budget")
		}
		if b.Tokens < minBudget || b.Tokens > maxBudget {
			return nil, fmt.Errorf("%s: tokens: %d not in %d..%d", name, b.Tokens, minBudget, maxBudget)
		}
		if len(b.Notes) > maxNotes {
			return nil, fmt.Errorf("%s: at most %d notes", name, maxNotes)
		}
		budget, last := thinking.Budget{Tokens: b.Tokens}, -1
		for i, n := range b.Notes {
			switch {
			case n.AtPercent < 0 || n.AtPercent > 100:
				return nil, fmt.Errorf("%s: notes[%d].at_percent: %d not in 0..100", name, i, n.AtPercent)
			case n.AtPercent <= last:
				return nil, fmt.Errorf("%s: notes[%d].at_percent: %d must be more than the one before (%d)", name, i, n.AtPercent, last)
			case strings.TrimSpace(n.Text) == "" || len(n.Text) > maxNote:
				return nil, fmt.Errorf("%s: notes[%d].text: must be 1..%d bytes and not only spaces", name, i, maxNote)
			}
			last = n.AtPercent
			budget.Notes = append(budget.Notes, thinking.Note{At: b.Tokens * n.AtPercent / 100, Text: n.Text})
		}
		out[l] = budget
	}
	return out, nil
}

// Shards returns the weight files of a model: the file itself, or every "-0000k-of-0000n" part next to it.
func Shards(path string) []string {
	re := regexp.MustCompile(`^(.*)-(\d{5})-of-(\d{5})(\.[A-Za-z0-9]+)$`)
	mm := re.FindStringSubmatch(filepath.Base(path))
	if mm == nil {
		return []string{path}
	}
	glob := filepath.Join(filepath.Dir(path), mm[1]+"-*-of-"+mm[3]+mm[4])
	files, _ := filepath.Glob(glob)
	if len(files) == 0 {
		return []string{path}
	}
	sort.Strings(files)
	return files
}

// WeightsFingerprint is the identity of everything the engine loads for this model: every weights shard and, when
// set, the vision projector (it changes the numbers of image prompts). Without a projector it equals the weights'
// own fingerprint, so adding this did not change existing fingerprints.
func (m *Model) WeightsFingerprint() (string, error) {
	files := Shards(m.Weights)
	if m.Mmproj != "" {
		files = append(files, m.Mmproj)
	}
	return FileFingerprint(files)
}

// FileFingerprint is a cheap identity of files: size, mtime, and the first and last MiB of each. It changes when
// the files are replaced or rewritten, without reading tens of GB.
func FileFingerprint(paths []string) (string, error) {
	h := sha256.New()
	buf := make([]byte, 1<<20)
	for _, p := range paths {
		f, err := os.Open(p)
		if err != nil {
			return "", err
		}
		st, err := f.Stat()
		if err != nil {
			f.Close()
			return "", err
		}
		var meta [16]byte
		binary.LittleEndian.PutUint64(meta[:8], uint64(st.Size()))
		binary.LittleEndian.PutUint64(meta[8:], uint64(st.ModTime().UnixNano()))
		h.Write([]byte(filepath.Base(p)))
		h.Write(meta[:])
		n, _ := io.ReadFull(f, buf)
		h.Write(buf[:n])
		if st.Size() > int64(len(buf)) {
			n, _ := f.ReadAt(buf, st.Size()-int64(len(buf)))
			h.Write(buf[:n])
		}
		f.Close()
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

// Fingerprint combines the weights identity, the adapter and the engine's numerics (quantisation, KV type, layer
// bits, engine build) into the short value sent as system_fingerprint and in /v1/models.
func Fingerprint(weightsFP, adapter, numerics string) string {
	h := sha256.Sum256([]byte(weightsFP + "\x00" + adapter + "\x00" + numerics))
	return "fp_" + hex.EncodeToString(h[:8])
}
