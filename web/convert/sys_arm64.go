package main

// Numbers of system calls on this kind of machine (asm/unistd.h); Go's own list lacks the newer ones.
const (
	sysArch    = 0xc00000b7
	sysSeccomp = 277
	sysPrlimit = 261
)

// socket, socketpair, bind, connect
var connecting = []uint32{198, 199, 200, 203}

var boxed = append([]uint32{
	129, 130, 131, 138, 240, // kill, tkill, tgkill, rt_sigqueueinfo, rt_tgsigqueueinfo
	424, 434, 438, 440, 425, // pidfd_send_signal, pidfd_open, pidfd_getfd, process_madvise, io_uring_setup
	154, 157, 97, 268, // setpgid, setsid, unshare, setns
	117, 270, 271, 272, 241, 280, 282, // ptrace, process_vm_readv, process_vm_writev, kcmp, perf_event_open, bpf, userfaultfd
	180, 186, 190, 194, 217, 218, 219, // mq_open, msgget, semget, shmget, add_key, request_key, keyctl
	140, 119, 122, 274, // setpriority, sched_setscheduler, sched_setaffinity, sched_setattr
}, connecting...)
