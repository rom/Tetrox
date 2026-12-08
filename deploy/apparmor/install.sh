#!/usr/bin/env bash
# Install (or remove) the Tetrox AppArmor profile.
#
# Usage:
#   deploy/apparmor/install.sh              install/reload in enforce mode
#   deploy/apparmor/install.sh --complain   install/reload in complain mode
#   deploy/apparmor/install.sh --uninstall  unload and remove the profile
set -euo pipefail

SCRIPT_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
PROFILE_NAME=usr.local.bin.tetrox
SRC=$SCRIPT_DIR/$PROFILE_NAME
APPARMOR_D=${APPARMOR_D:-/etc/apparmor.d}
DEST=$APPARMOR_D/$PROFILE_NAME

usage() {
	cat <<EOF
Usage: ${0##*/} [--complain | --enforce | --uninstall]

Installs $PROFILE_NAME into $APPARMOR_D and loads it with apparmor_parser.

Options:
  --enforce     load in enforce mode (default)
  --complain    load in complain mode (violations are logged, not blocked)
  --uninstall   unload the profile and delete $DEST
  -h, --help    show this help

After installing, restart the service so it starts confined:
  systemctl restart tetrox
  aa-status | grep tetrox
EOF
}

die() { echo "error: $*" >&2; exit 1; }
log() { echo "==> $*"; }

mode=enforce
while (($#)); do
	case $1 in
	-h | --help) usage; exit 0 ;;
	--enforce) mode=enforce ;;
	--complain) mode=complain ;;
	--uninstall | --remove) mode=uninstall ;;
	*) usage >&2; die "unknown argument: $1" ;;
	esac
	shift
done

((EUID == 0)) || die "must be run as root"
command -v apparmor_parser >/dev/null 2>&1 || die "apparmor_parser not found (apt install apparmor apparmor-utils)"

if command -v aa-enabled >/dev/null 2>&1; then
	if ! aa-enabled --quiet 2>/dev/null; then
		echo "warning: AppArmor is not enabled in the kernel; the profile will be installed but not enforced" >&2
	fi
elif [[ -r /sys/module/apparmor/parameters/enabled ]] && [[ $(cat /sys/module/apparmor/parameters/enabled) != Y ]]; then
	echo "warning: AppArmor is not enabled in the kernel" >&2
fi

case $mode in
uninstall)
	if [[ -f $DEST ]]; then
		log "unloading profile"
		apparmor_parser -R "$DEST" 2>/dev/null || true
		rm -f -- "$DEST" "$APPARMOR_D/force-complain/$PROFILE_NAME" "$APPARMOR_D/disable/$PROFILE_NAME"
		log "removed $DEST (local overrides in $APPARMOR_D/local/$PROFILE_NAME are kept)"
	else
		log "$DEST not installed"
	fi
	exit 0
	;;
esac

[[ -f $SRC ]] || die "profile source not found: $SRC"

# Validate before touching the system.
log "checking profile syntax"
apparmor_parser --skip-kernel-load --skip-cache -Q "$SRC" >/dev/null

install -d -m 0755 "$APPARMOR_D/local"
[[ -e $APPARMOR_D/local/$PROFILE_NAME ]] ||
	printf '# Site-specific additions to the tetrox AppArmor profile.\n' >"$APPARMOR_D/local/$PROFILE_NAME"
install -m 0644 -- "$SRC" "$DEST"
rm -f -- "$APPARMOR_D/disable/$PROFILE_NAME"

if [[ $mode == complain ]]; then
	install -d -m 0755 "$APPARMOR_D/force-complain"
	ln -sf -- "$DEST" "$APPARMOR_D/force-complain/$PROFILE_NAME"
	log "loading profile (complain mode)"
	apparmor_parser -r -W -C -- "$DEST"
else
	rm -f -- "$APPARMOR_D/force-complain/$PROFILE_NAME"
	log "loading profile (enforce mode)"
	apparmor_parser -r -W -- "$DEST"
fi

log "done. Restart the service so it runs confined: systemctl restart tetrox"
