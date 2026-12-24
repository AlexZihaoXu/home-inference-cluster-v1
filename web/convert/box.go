// The box around one file. Whoever finds a hole in a program that reads documents gets nothing with it:
//   - it sees the programs and their data, and the folder of its own file; it can only write into that one (Landlock)
//   - no connections of any kind, no word to other processes, no way out of its group (a system call filter)
//   - limits for the processor, memory and the size of what it writes; when memory runs out, it goes first
//
// All of it holds for the programs it starts too, and can't be taken back. The container is the next wall.
package main

import (
	"fmt"
	"net"
	"os"
	"os/exec"
	"runtime"
	"strconv"
	"syscall"
	"unsafe"
)

const (
	boxSeconds = 40
	boxMiB     = 900
	boxFileMiB = 48
	// Processes and threads of this account, all jobs and the server together: the container allows 128 (compose), so there is
	// always room left for the server, whatever a job starts.
	boxProcesses = 96
	rlimitNproc  = 6 // not in package syscall
)

func ptr[T any](p *T) uintptr { return uintptr(unsafe.Pointer(p)) }

// box closes this thread off and becomes the job.
func box(args []string) error {
	runtime.LockOSThread()
	dir, err := os.Getwd()
	if err != nil {
		return err
	}
	me := self()
	if err := os.WriteFile("/proc/self/oom_score_adj", []byte("1000"), 0); err != nil {
		return err
	}
	for what, most := range map[int]uint64{syscall.RLIMIT_CORE: 0, syscall.RLIMIT_CPU: boxSeconds, syscall.RLIMIT_DATA: boxMiB << 20, syscall.RLIMIT_FSIZE: boxFileMiB << 20, syscall.RLIMIT_NOFILE: 128, rlimitNproc: boxProcesses} {
		if err := syscall.Setrlimit(what, &syscall.Rlimit{Cur: most, Max: most}); err != nil {
			return fmt.Errorf("limit %d: %w", what, err)
		}
	}
	if err := noNewRights(); err != nil {
		return err
	}
	if err := landlock(me, dir); err != nil {
		return fmt.Errorf("landlock: %w", err)
	}
	if err := filter(boxed, 0); err != nil {
		return fmt.Errorf("filter: %w", err)
	}
	// Go sends its own threads signals to take turns, which the filter doesn't let through.
	env := []string{"GODEBUG=asyncpreemptoff=1", "GOMEMLIMIT=500MiB", "GOMAXPROCS=2", "HOME=" + dir, "TMPDIR=" + dir, "LANG=C.UTF-8", "PATH=/usr/bin"}
	return syscall.Exec(me, append([]string{"convert", "job"}, args...), env)
}

// limit gives a program less than the box has, so that the job can still say what happened when it's used up.
func limit(args []string) error {
	seconds, _ := strconv.ParseUint(args[0], 10, 32)
	mib, _ := strconv.ParseUint(args[1], 10, 32)
	if err := syscall.Setrlimit(syscall.RLIMIT_CPU, &syscall.Rlimit{Cur: seconds, Max: seconds}); err != nil {
		return err
	}
	if err := syscall.Setrlimit(syscall.RLIMIT_DATA, &syscall.Rlimit{Cur: mib << 20, Max: mib << 20}); err != nil {
		return err
	}
	return syscall.Exec(args[2], args[2:], os.Environ())
}

func self() string {
	if p, err := os.Readlink("/proc/self/exe"); err == nil {
		return p
	}
	return "/usr/bin/convert"
}

func waitFor(pid int) {
	var info [128]byte
	for {
		_, _, e := syscall.Syscall6(syscall.SYS_WAITID, 1 /* P_PID */, uintptr(pid), ptr(&info), syscall.WEXITED|syscall.WNOWAIT, 0, 0)
		if e != syscall.EINTR {
			return
		}
	}
}

func noNewRights() error {
	if _, _, e := syscall.RawSyscall6(syscall.SYS_PRCTL, 38 /* PR_SET_NO_NEW_PRIVS */, 1, 0, 0, 0, 0); e != 0 {
		return e
	}
	return nil
}

// Landlock (linux/landlock.h).
const (
	mayExecute  = 1 << 0
	mayWrite    = 1 << 1
	mayRead     = 1 << 2
	mayList     = 1 << 3
	mayRemove   = 1 << 5
	mayMakeFile = 1 << 8
	mayTruncate = 1 << 14
)

func landlock(me, dir string) error {
	version, _, e := syscall.RawSyscall(444, 0, 0, 1 /* ask for the version */)
	if e != 0 {
		return e
	}
	// What each version can deny: everything it knows is denied, unless a rule below allows it.
	rights := uint64(1)<<13 - 1
	for _, v := range []struct {
		from uintptr
		bits uint64
	}{{2, 1 << 13}, {3, mayTruncate}, {5, 1 << 15}} {
		if version >= v.from {
			rights |= v.bits
		}
	}
	size := uintptr(8)
	rules := struct{ files, net, scoped uint64 }{files: rights}
	if version >= 4 {
		rules.net, size = 3, 16 // listening and connecting over TCP
	}
	if version >= 6 {
		rules.scoped, size = 3, 24 // abstract sockets and signals to the outside
	}
	set, _, e := syscall.RawSyscall(444, ptr(&rules), size, 0)
	if e != 0 {
		return e
	}
	const read, list = uint64(mayRead), uint64(mayRead | mayList)
	for _, r := range []struct {
		path  string
		may   uint64
		maybe bool
	}{
		{me, read | mayExecute, false},
		{"/usr", list | mayExecute, false},
		{"/etc/fonts", list, true},
		{"/etc/ld.so.cache", read, true},
		{"/var/cache/fontconfig", list, true},
		{"/dev/null", read | mayWrite, false},
		{"/dev/urandom", read, false},
		{dir, list | mayWrite | mayMakeFile | mayRemove | mayTruncate, false},
	} {
		fd, err := syscall.Open(r.path, 0x200000 /* O_PATH */ |syscall.O_CLOEXEC, 0)
		if err != nil {
			if r.maybe {
				continue
			}
			return fmt.Errorf("%s: %w", r.path, err)
		}
		rule := struct {
			may uint64
			fd  int32
		}{r.may & rights, int32(fd)}
		if _, _, e := syscall.RawSyscall6(445, set, 1, ptr(&rule), 0, 0, 0); e != 0 {
			return fmt.Errorf("%s: %w", r.path, e)
		}
		syscall.Close(fd)
	}
	if _, _, e := syscall.RawSyscall(446, set, 0, 0); e != 0 {
		return e
	}
	return syscall.Close(int(set))
}

type instruction struct {
	code   uint16
	jt, jf uint8
	k      uint32
}

// filter lets these system calls fail with "not permitted", on this thread or (flag 1) on all.
func filter(denied []uint32, flags uintptr) error {
	const (
		load, jumpEqual, jumpAtLeast, answer = 0x20, 0x15, 0x35, 0x06
		kill, deny, allow                    = 0x80000000, 0x00050000 | uint32(syscall.EPERM), 0x7fff0000
	)
	p := []instruction{{load, 0, 0, 4}, {jumpEqual, 1, 0, sysArch}, {answer, 0, 0, kill}, {load, 0, 0, 0}, {jumpAtLeast, 0, 1, 0x40000000}, {answer, 0, 0, kill}}
	for _, n := range denied {
		p = append(p, instruction{jumpEqual, 0, 1, n}, instruction{answer, 0, 0, deny})
	}
	// A process may ask for and change its own limits (0), not another's.
	p = append(p, instruction{jumpEqual, 0, 3, sysPrlimit}, instruction{load, 0, 0, 16}, instruction{jumpEqual, 1, 0, 0}, instruction{answer, 0, 0, deny}, instruction{answer, 0, 0, allow})
	program := struct {
		n uint16
		p *instruction
	}{uint16(len(p)), &p[0]}
	if _, _, e := syscall.RawSyscall(sysSeccomp, 1 /* SECCOMP_SET_MODE_FILTER */, flags, ptr(&program)); e != 0 {
		return e
	}
	return nil
}

// noNewConnections: what listens already goes on, and nothing else can be opened, by any part of this program.
func noNewConnections() error {
	if err := noNewRights(); err != nil {
		return err
	}
	return filter(connecting, 1 /* SECCOMP_FILTER_FLAG_TSYNC */)
}

// probe tries what the box is there to prevent, from inside, and names what got through.
func probe() string {
	parent := os.Getppid()
	tries := map[string]func() error{
		"read /etc":         func() error { _, err := os.ReadFile("/etc/hosts"); return err },
		"read /proc":        func() error { _, err := os.ReadFile("/proc/self/environ"); return err },
		"see other folders": func() error { _, err := os.ReadDir(os.TempDir() + "/.."); return err },
		"read the parent":   func() error { _, err := os.ReadFile(fmt.Sprintf("/proc/%d/environ", parent)); return err },
		"write outside":     func() error { return os.WriteFile(os.TempDir()+"/../probe", nil, 0o600) },
		"write /dev/shm":    func() error { return os.WriteFile("/dev/shm/probe", nil, 0o600) },
		"tcp":               func() error { _, err := net.Dial("tcp", "127.0.0.1:1"); return onlyIf(err, syscall.EPERM) },
		"udp":               func() error { _, err := net.Dial("udp", "127.0.0.1:53"); return err },
		"unix":              func() error { _, err := net.Listen("unix", "@probe"); return err },
		"signal":            func() error { return syscall.Kill(parent, 0) },
		"leave the group": func() error {
			c := exec.Command(self(), "nothing")
			c.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
			defer c.Wait()
			return c.Start()
		},
		"trace": func() error { // no such request: only the filter says that it isn't permitted
			_, _, e := syscall.RawSyscall6(syscall.SYS_PTRACE, 0x9999, uintptr(parent), 0, 0, 0, 0)
			return onlyIf(e, syscall.EPERM)
		},
		"run a new program": func() error {
			b, err := os.ReadFile(self())
			if err == nil {
				err = os.WriteFile("program", b, 0o700)
			}
			defer os.Remove("program")
			c := exec.Command("./program", "nothing")
			if err == nil {
				err = c.Start()
			}
			c.Wait()
			return err
		},
		"other's limits": func() error {
			_, _, e := syscall.RawSyscall6(sysPrlimit, uintptr(parent), 7, 0, 0, 0, 0)
			return number(e)
		},
	}
	open := ""
	for name, try := range tries {
		if try() == nil {
			open += name + ", "
		}
	}
	if open == "" {
		return "closed"
	}
	return open
}

func number(e syscall.Errno) error {
	if e == 0 {
		return nil
	}
	return e
}

// onlyIf turns any other error than this one into none: it was tried, and failed for a reason that isn't the box.
func onlyIf(err error, want syscall.Errno) error {
	if e, ok := unwrapped(err); ok && e == want {
		return err
	}
	return nil
}
