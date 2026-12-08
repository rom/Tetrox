#!/usr/bin/env bash
# Remove the Tetrox service. Configuration, TLS material, highscores and the
# tetrox user are kept unless --purge is given.
set -euo pipefail

PROG=${0##*/}
REPO_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)

BIN=/usr/local/bin/tetrox
UNIT=/etc/systemd/system/tetrox.service
UNIT_DROPIN=/etc/systemd/system/tetrox.service.d
SYSUSERS=/etc/sysusers.d/tetrox.conf
TMPFILES=/etc/tmpfiles.d/tetrox.conf
APPARMOR_PROFILE=/etc/apparmor.d/usr.local.bin.tetrox
ACME_HELPER=/usr/local/libexec/tetrox/acme-hook
CERTBOT_HOOK=/etc/letsencrypt/renewal-hooks/deploy/tetrox.sh

usage() {
	cat <<EOF
Usage: $PROG [--purge] [-y]

Stops and removes the tetrox service, binary, unit, sysusers/tmpfiles
snippets, SELinux module and AppArmor profile.

Options:
  --purge    also delete /etc/tetrox (config + TLS keys), /var/lib/tetrox
             (highscores), /var/lib/tetrox-acme, the Let's Encrypt hooks and
             the tetrox user/group
  -y, --yes  do not ask for confirmation with --purge
  -h, --help show this help

Not removed: certificates held by certbot (certbot delete --cert-name tetrox)
or acme.sh (acme.sh --remove -d DOMAIN).
EOF
}

die() { echo "$PROG: error: $*" >&2; exit 1; }
log() { echo "==> $*"; }

purge=0
yes=0
while (($#)); do
	case $1 in
	--purge) purge=1 ;;
	-y | --yes) yes=1 ;;
	-h | --help) usage; exit 0 ;;
	*) usage >&2; die "unknown argument: $1" ;;
	esac
	shift
done

((EUID == 0)) || die "must be run as root"

if ((purge && !yes)); then
	read -r -p "Delete /etc/tetrox, /var/lib/tetrox (highscores!) and the tetrox user? [y/N] " answer
	[[ $answer == [yY] || $answer == [yY][eE][sS] ]] || die "aborted"
fi

have_systemctl=0
command -v systemctl >/dev/null 2>&1 && have_systemctl=1
if ((have_systemctl)); then
	log "stopping and disabling tetrox.service"
	systemctl disable --now tetrox.service 2>/dev/null || true
fi

log "removing unit, binary and snippets"
rm -f -- "$UNIT" "$BIN" "$BIN.new" "$SYSUSERS" "$TMPFILES"
if ((purge)); then
	rm -rf -- "$UNIT_DROPIN"
fi
if ((have_systemctl)); then
	systemctl daemon-reload || true
	systemctl reset-failed tetrox.service 2>/dev/null || true
fi

# SELinux module
if command -v semodule >/dev/null 2>&1 && semodule -l 2>/dev/null | awk '{print $1}' | grep -qx tetrox; then
	log "removing SELinux module"
	"$REPO_DIR/deploy/selinux/install.sh" --uninstall
fi

# AppArmor profile
if [[ -e $APPARMOR_PROFILE ]]; then
	log "removing AppArmor profile"
	if command -v apparmor_parser >/dev/null 2>&1; then
		"$REPO_DIR/deploy/apparmor/install.sh" --uninstall
	else
		rm -f -- "$APPARMOR_PROFILE"
	fi
fi

if ((purge)); then
	log "purging data, configuration and hooks"
	rm -rf -- /etc/tetrox /var/lib/tetrox /var/lib/tetrox-acme
	rm -f -- "$ACME_HELPER" "$CERTBOT_HOOK"
	rmdir -- "$(dirname "$ACME_HELPER")" 2>/dev/null || true
	if getent passwd tetrox >/dev/null 2>&1; then
		log "removing user tetrox"
		userdel tetrox || true
	fi
	if getent group tetrox >/dev/null 2>&1; then
		groupdel tetrox || true
	fi
	cat <<EOF
Purged. Certificates managed by certbot/acme.sh were not touched:
  certbot delete --cert-name tetrox   |   acme.sh --remove -d DOMAIN
EOF
else
	cat <<EOF
Tetrox removed. Kept:
  /etc/tetrox (configuration, TLS keys), /var/lib/tetrox (highscores),
  /var/lib/tetrox-acme, user/group tetrox, Let's Encrypt hooks
  ($CERTBOT_HOOK, $ACME_HELPER).
Run with --purge to delete them as well.
EOF
fi
