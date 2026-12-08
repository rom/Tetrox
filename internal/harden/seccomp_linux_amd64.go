//go:build linux && amd64

package harden

import "syscall"

const (
	auditArch  = 0xC000003E // AUDIT_ARCH_X86_64
	sysSeccomp = 317
	sysClone   = 56
	blockX32   = true
)

var deniedSyscalls = []denied{
	{59, syscall.EPERM},   // execve
	{322, syscall.EPERM},  // execveat
	{57, syscall.EPERM},   // fork
	{58, syscall.EPERM},   // vfork
	{435, syscall.ENOSYS}, // clone3 (forces clone, whose flags we can inspect)
	{101, syscall.EPERM},  // ptrace
	{310, syscall.EPERM},  // process_vm_readv
	{311, syscall.EPERM},  // process_vm_writev
	{312, syscall.EPERM},  // kcmp
	{438, syscall.EPERM},  // pidfd_getfd
	{165, syscall.EPERM},  // mount
	{166, syscall.EPERM},  // umount2
	{155, syscall.EPERM},  // pivot_root
	{161, syscall.EPERM},  // chroot
	{428, syscall.EPERM},  // open_tree
	{429, syscall.EPERM},  // move_mount
	{430, syscall.EPERM},  // fsopen
	{431, syscall.EPERM},  // fsconfig
	{432, syscall.EPERM},  // fsmount
	{433, syscall.EPERM},  // fspick
	{442, syscall.EPERM},  // mount_setattr
	{272, syscall.EPERM},  // unshare
	{308, syscall.EPERM},  // setns
	{167, syscall.EPERM},  // swapon
	{168, syscall.EPERM},  // swapoff
	{169, syscall.EPERM},  // reboot
	{246, syscall.EPERM},  // kexec_load
	{320, syscall.EPERM},  // kexec_file_load
	{175, syscall.EPERM},  // init_module
	{313, syscall.EPERM},  // finit_module
	{176, syscall.EPERM},  // delete_module
	{321, syscall.EPERM},  // bpf
	{298, syscall.EPERM},  // perf_event_open
	{323, syscall.EPERM},  // userfaultfd
	{425, syscall.EPERM},  // io_uring_setup
	{426, syscall.EPERM},  // io_uring_enter
	{427, syscall.EPERM},  // io_uring_register
	{248, syscall.EPERM},  // add_key
	{249, syscall.EPERM},  // request_key
	{250, syscall.EPERM},  // keyctl
	{163, syscall.EPERM},  // acct
	{164, syscall.EPERM},  // settimeofday
	{227, syscall.EPERM},  // clock_settime
	{159, syscall.EPERM},  // adjtimex
	{305, syscall.EPERM},  // clock_adjtime
	{170, syscall.EPERM},  // sethostname
	{171, syscall.EPERM},  // setdomainname
	{172, syscall.EPERM},  // iopl
	{173, syscall.EPERM},  // ioperm
	{154, syscall.EPERM},  // modify_ldt
	{135, syscall.EPERM},  // personality
	{134, syscall.EPERM},  // uselib
	{179, syscall.EPERM},  // quotactl
	{303, syscall.EPERM},  // name_to_handle_at
	{304, syscall.EPERM},  // open_by_handle_at
	{300, syscall.EPERM},  // fanotify_init
	{212, syscall.EPERM},  // lookup_dcookie
	{103, syscall.EPERM},  // syslog
	{153, syscall.EPERM},  // vhangup
	{105, syscall.EPERM},  // setuid
	{106, syscall.EPERM},  // setgid
	{113, syscall.EPERM},  // setreuid
	{114, syscall.EPERM},  // setregid
	{117, syscall.EPERM},  // setresuid
	{119, syscall.EPERM},  // setresgid
	{116, syscall.EPERM},  // setgroups
	{122, syscall.EPERM},  // setfsuid
	{123, syscall.EPERM},  // setfsgid
	{126, syscall.EPERM},  // capset
}
