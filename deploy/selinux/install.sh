#!/usr/bin/env bash
# Build and install (or remove) the Tetrox SELinux policy module.
#
# Usage:
#   deploy/selinux/install.sh [PORT...]        build, install, label ports + files
#   deploy/selinux/install.sh --uninstall      remove module and port labels
#   deploy/selinux/install.sh --build-only     only build tetrox.pp
#
# PORT defaults to "8080 8443". Ports already labelled http_port_t (80, 443,
# 8443, ...) are left alone because the policy may bind http_port_t anyway.
# Other ports are labelled tetrox_port_t (added, or modified if another type
# already owns the port, e.g. 8080 = http_cache_port_t on Fedora/RHEL).
set -euo pipefail

SCRIPT_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
MODULE=tetrox
DEVEL_MAKEFILE=${SELINUX_DEVEL_MAKEFILE:-/usr/share/selinux/devel/Makefile}
LABEL_PATHS=(/usr/local/bin/tetrox /etc/tetrox /var/lib/tetrox /var/lib/tetrox-acme)

usage() {
	cat <<EOF
Usage: ${0##*/} [--build-only | --uninstall] [PORT...]

Builds deploy/selinux/tetrox.pp, installs it with semodule, labels the given
TCP ports as tetrox_port_t (default: 8080 8443) and restores file contexts on
${LABEL_PATHS[*]}.

Options:
  --build-only   only compile tetrox.pp (no root required)
  --uninstall    remove tetrox_port_t port labels and the module, restore contexts
  -h, --help     show this help

Requirements (Fedora/RHEL: dnf install selinux-policy-devel policycoreutils-python-utils):
  make, $DEVEL_MAKEFILE, semodule, semanage, restorecon
EOF
}

die() { echo "error: $*" >&2; exit 1; }
log() { echo "==> $*"; }

need() {
	local c
	for c in "$@"; do
		command -v "$c" >/dev/null 2>&1 || die "'$c' not found (install policycoreutils / policycoreutils-python-utils / selinux-policy-devel)"
	done
}

action=install
ports=()
while (($#)); do
	case $1 in
	-h | --help) usage; exit 0 ;;
	--build-only) action=build ;;
	--uninstall | --remove) action=uninstall ;;
	--) shift; ports+=("$@"); break ;;
	-*) usage >&2; die "unknown option: $1" ;;
	*) ports+=("$1") ;;
	esac
	shift
done
((${#ports[@]})) || ports=(8080 8443)

for p in "${ports[@]}"; do
	if ! [[ $p =~ ^[0-9]+$ ]] || ((p < 1 || p > 65535)); then
		die "invalid port: $p"
	fi
done

build() {
	need make
	[[ -f $DEVEL_MAKEFILE ]] || die "$DEVEL_MAKEFILE not found (install selinux-policy-devel)"
	log "building $MODULE.pp"
	# Build in a temporary copy so the source tree stays clean.
	local tmp
	tmp=$(mktemp -d)
	# shellcheck disable=SC2064 # expand $tmp now
	trap "rm -rf -- '$tmp'" EXIT
	cp -- "$SCRIPT_DIR/$MODULE.te" "$SCRIPT_DIR/$MODULE.fc" "$SCRIPT_DIR/$MODULE.if" "$tmp/"
	make -C "$tmp" -f "$DEVEL_MAKEFILE" "$MODULE.pp" >&2
	cp -- "$tmp/$MODULE.pp" "$SCRIPT_DIR/$MODULE.pp"
	log "built $SCRIPT_DIR/$MODULE.pp"
}

# Prints the type a TCP port is currently labelled with ("" if none).
port_type() {
	# semanage port -l prints e.g. "http_port_t  tcp  80, 81, 443, 8008-8009"
	semanage port -l | awk -v want="$1" '
		$2 == "tcp" {
			for (i = 3; i <= NF; i++) {
				f = $i; sub(/,$/, "", f)
				n = split(f, r, "-")
				lo = r[1] + 0; hi = (n == 2 ? r[2] : r[1]) + 0
				if (want + 0 >= lo && want + 0 <= hi) { print $1; exit }
			}
		}'
}

# Ports labelled tetrox_port_t by local customisation.
local_tetrox_ports() {
	semanage port -l -C | awk '$1 == "tetrox_port_t" && $2 == "tcp" {
		for (i = 3; i <= NF; i++) { f = $i; sub(/,$/, "", f); print f } }'
}

restore_contexts() {
	local existing=() p
	for p in "${LABEL_PATHS[@]}"; do
		[[ -e $p ]] && existing+=("$p")
	done
	if ((${#existing[@]})); then
		log "restorecon ${existing[*]}"
		restorecon -RFv -- "${existing[@]}"
	fi
}

require_root() {
	((EUID == 0)) || die "must be run as root"
}

selinux_status() {
	if command -v selinuxenabled >/dev/null 2>&1 && ! selinuxenabled; then
		echo "warning: SELinux is disabled on this system; the module is installed but inactive" >&2
	fi
}

case $action in
build)
	build
	;;
install)
	require_root
	need semodule semanage restorecon
	selinux_status
	build
	log "installing module"
	semodule -i "$SCRIPT_DIR/$MODULE.pp"
	for p in "${ports[@]}"; do
		t=$(port_type "$p")
		case $t in
		tetrox_port_t)
			log "tcp/$p already tetrox_port_t" ;;
		http_port_t)
			log "tcp/$p is http_port_t (allowed by policy), leaving it unchanged" ;;
		"")
			log "labelling tcp/$p as tetrox_port_t"
			semanage port -a -t tetrox_port_t -p tcp "$p" ;;
		*)
			echo "warning: tcp/$p is currently $t; relabelling it to tetrox_port_t" \
				"(other services using this type on tcp/$p will lose access)" >&2
			semanage port -m -t tetrox_port_t -p tcp "$p" ;;
		esac
	done
	restore_contexts
	log "done. Restart the service: systemctl restart tetrox"
	log "check for denials with: ausearch -m AVC,USER_AVC -ts recent -c tetrox"
	;;
uninstall)
	require_root
	need semodule semanage restorecon
	while read -r p; do
		[[ -n $p ]] || continue
		log "removing tetrox_port_t label from tcp/$p"
		semanage port -d -t tetrox_port_t -p tcp "$p" || true
	done < <(local_tetrox_ports 2>/dev/null || true)
	if semodule -l | awk '{print $1}' | grep -qx "$MODULE"; then
		log "removing module"
		semodule -r "$MODULE"
	else
		log "module $MODULE not installed"
	fi
	restore_contexts
	;;
esac
