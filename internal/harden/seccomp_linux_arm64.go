//go:build linux && arm64

package harden

import "syscall"

const (
	auditArch  = 0xC00000B7 // AUDIT_ARCH_AARCH64
	sysSeccomp = 277
	sysClone   = 220
	blockX32   = false
)

var deniedSyscalls = []denied{
	{221, syscall.EPERM},  // execve
	{281, syscall.EPERM},  // execveat
	{435, syscall.ENOSYS}, // clone3 (forces clone, whose flags we can inspect)
	{117, syscall.EPERM},  // ptrace
	{270, syscall.EPERM},  // process_vm_readv
	{271, syscall.EPERM},  // process_vm_writev
	{272, syscall.EPERM},  // kcmp
	{438, syscall.EPERM},  // pidfd_getfd
	{40, syscall.EPERM},   // mount
	{39, syscall.EPERM},   // umount2
	{41, syscall.EPERM},   // pivot_root
	{51, syscall.EPERM},   // chroot
	{428, syscall.EPERM},  // open_tree
	{429, syscall.EPERM},  // move_mount
	{430, syscall.EPERM},  // fsopen
	{431, syscall.EPERM},  // fsconfig
	{432, syscall.EPERM},  // fsmount
	{433, syscall.EPERM},  // fspick
	{442, syscall.EPERM},  // mount_setattr
	{97, syscall.EPERM},   // unshare
	{268, syscall.EPERM},  // setns
	{224, syscall.EPERM},  // swapon
	{225, syscall.EPERM},  // swapoff
	{142, syscall.EPERM},  // reboot
	{104, syscall.EPERM},  // kexec_load
	{294, syscall.EPERM},  // kexec_file_load
	{105, syscall.EPERM},  // init_module
	{273, syscall.EPERM},  // finit_module
	{106, syscall.EPERM},  // delete_module
	{280, syscall.EPERM},  // bpf
	{241, syscall.EPERM},  // perf_event_open
	{282, syscall.EPERM},  // userfaultfd
	{425, syscall.EPERM},  // io_uring_setup
	{426, syscall.EPERM},  // io_uring_enter
	{427, syscall.EPERM},  // io_uring_register
	{217, syscall.EPERM},  // add_key
	{218, syscall.EPERM},  // request_key
	{219, syscall.EPERM},  // keyctl
	{89, syscall.EPERM},   // acct
	{170, syscall.EPERM},  // settimeofday
	{112, syscall.EPERM},  // clock_settime
	{171, syscall.EPERM},  // adjtimex
	{266, syscall.EPERM},  // clock_adjtime
	{161, syscall.EPERM},  // sethostname
	{162, syscall.EPERM},  // setdomainname
	{92, syscall.EPERM},   // personality
	{60, syscall.EPERM},   // quotactl
	{264, syscall.EPERM},  // name_to_handle_at
	{265, syscall.EPERM},  // open_by_handle_at
	{262, syscall.EPERM},  // fanotify_init
	{18, syscall.EPERM},   // lookup_dcookie
	{116, syscall.EPERM},  // syslog
	{58, syscall.EPERM},   // vhangup
	{146, syscall.EPERM},  // setuid
	{144, syscall.EPERM},  // setgid
	{145, syscall.EPERM},  // setreuid
	{143, syscall.EPERM},  // setregid
	{147, syscall.EPERM},  // setresuid
	{149, syscall.EPERM},  // setresgid
	{159, syscall.EPERM},  // setgroups
	{151, syscall.EPERM},  // setfsuid
	{152, syscall.EPERM},  // setfsgid
	{91, syscall.EPERM},   // capset
}
