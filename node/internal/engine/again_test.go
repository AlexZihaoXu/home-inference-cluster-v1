package engine

import (
	"testing"
	"time"
)

func TestHowOftenItStartsAgain(t *testing.T) {
	now := time.Now()
	for _, c := range []struct {
		minutes []int // ago
		want    bool
		hour    int
	}{
		{nil, true, 0},
		{[]int{50, 5}, true, 2},
		{[]int{50, 5, 1}, false, 3},
		{[]int{70, 5, 1}, true, 2},
		{[]int{300, 200, 150, 100, 70}, true, 0},
		{[]int{300, 200, 150, 100, 90, 70}, false, 0},
		{[]int{370, 200, 150, 100, 90, 70}, true, 0},
	} {
		m := &Manager{RestartLowRAM: true}
		for _, a := range c.minutes {
			m.again.tries = append(m.again.tries, now.Add(-time.Duration(a)*time.Minute))
		}
		if ok, hour := m.mayAgain(now); ok != c.want || hour != c.hour {
			t.Errorf("%v: %v, %d in the last hour", c.minutes, ok, hour)
		}
	}
}
