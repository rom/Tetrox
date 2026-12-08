#!/usr/bin/env bash
# Install the Tetrox server as a hardened systemd service.
set -euo pipefail

PROG=${0##*/}
REPO_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)

BIN_DEST=/usr/local/bin/tetrox
CONF_DIR=/etc/tetrox
CONF_FILE=$CONF_DIR/tetrox.json
UNIT_DEST=/etc/systemd/system/tetrox.service
SYSUSERS_DEST=/etc/sysusers.d/tetrox.conf
TMPFILES_DEST=/etc/tmpfiles.d/tetrox.conf

usage() {
	cat <<EOF
Usage: $PROG [options] [BINARY]

Installs the Tetrox server:
  BINARY (default: $REPO_DIR/bin/tetrox)  -> $BIN_DEST
  deploy/systemd/tetrox.sysusers          -> $SYSUSERS_DEST (user/group tetrox)
  deploy/systemd/tetrox.tmpfiles          -> $TMPFILES_DEST
  configs/tetrox.example.json             -> $CONF_FILE (only if missing)
  deploy/systemd/tetrox.service           -> $UNIT_DEST

Options:
  -b, --binary PATH  binary to install (same as the BINARY argument)
      --selinux      also build and install the SELinux module
                     (deploy/selinux/install.sh; needs selinux-policy-devel)
      --selinux-ports "P1 P2"  ports for tetrox_port_t (default: "8080 8443")
      --apparmor     also install the AppArmor profile (deploy/apparmor/install.sh)
      --enable       enable the service at boot
      --now          enable and (re)start the service now (implies --enable)
  -h, --help         show this help

Re-running the script upgrades the binary and unit; an existing
$CONF_FILE is never overwritten.
EOF
}

die() { echo "$PROG: error: $*" >&2; exit 1; }
warn() { echo "$PROG: warning: $*" >&2; }
log() { echo "==> $*"; }

binary=
selinux=0
selinux_ports=
apparmor=0
enable=0
now=0

while (($#)); do
	case $1 in
	-b | --binary) [[ $# -ge 2 ]] || die "$1 requires an argument"; binary=$2; shift ;;
	--binary=*) binary=${1#*=} ;;
	--selinux) selinux=1 ;;
	--selinux-ports) [[ $# -ge 2 ]] || die "$1 requires an argument"; selinux_ports=$2; shift ;;
	--selinux-ports=*) selinux_ports=${1#*=} ;;
	--apparmor) apparmor=1 ;;
	--enable) enable=1 ;;
	--now) enable=1; now=1 ;;
	-h | --help) usage; exit 0 ;;
	-*) usage >&2; die "unknown option: $1" ;;
	*)
		[[ -z $binary ]] || die "only one binary may be given"
		binary=$1
		;;
	esac
	shift
done

binary=${binary:-$REPO_DIR/bin/tetrox}

((EUID == 0)) || die "must be run as root"
command -v systemctl >/dev/null 2>&1 || die "systemd is required (systemctl not found)"
[[ -f $binary ]] || die "binary not found: $binary (build it first, e.g. make build, or pass a path)"
[[ -x $binary ]] || die "binary is not executable: $binary"
((selinux && apparmor)) && warn "both --selinux and --apparmor given; a system normally uses only one"

for f in deploy/systemd/tetrox.service deploy/systemd/tetrox.sysusers deploy/systemd/tetrox.tmpfiles; do
	[[ -f $REPO_DIR/$f ]] || die "missing $REPO_DIR/$f"
done

# --- binary ------------------------------------------------------------------------
log "installing $binary -> $BIN_DEST"
if version=$("$binary" -version 2>&1 | head -n1); then
	log "version: $version"
else
	warn "'$binary -version' failed; installing anyway"
fi
install -d -m 0755 "$(dirname "$BIN_DEST")"
# Install under a temporary name and rename, so a running instance is not
# disturbed (ETXTBSY) and the switch is atomic.
install -m 0755 -o root -g root -- "$binary" "$BIN_DEST.new"
mv -f -- "$BIN_DEST.new" "$BIN_DEST"

# --- user and group ------------------------------------------------------------------
install -D -m 0644 "$REPO_DIR/deploy/systemd/tetrox.sysusers" "$SYSUSERS_DEST"
if command -v systemd-sysusers >/dev/null 2>&1; then
	log "creating system user via systemd-sysusers"
	systemd-sysusers "$SYSUSERS_DEST"
elif ! getent passwd tetrox >/dev/null 2>&1; then
	log "creating system user via useradd"
	nologin=/usr/sbin/nologin
	[[ -x $nologin ]] || nologin=/sbin/nologin
	getent group tetrox >/dev/null 2>&1 || groupadd --system tetrox
	useradd --system --gid tetrox --home-dir /var/lib/tetrox --no-create-home \
		--shell "$nologin" --comment "Tetrox game server" tetrox
fi
getent passwd tetrox >/dev/null 2>&1 || die "user tetrox could not be created"

# --- directories (tmpfiles) ------------------------------------------------------------------
install -D -m 0644 "$REPO_DIR/deploy/systemd/tetrox.tmpfiles" "$TMPFILES_DEST"
# --- configuration ----------------------------------------------------------------
if [[ -e $CONF_FILE ]]; then
	log "keeping existing $CONF_FILE"
elif [[ -f $REPO_DIR/configs/tetrox.example.json ]]; then
	log "installing default configuration $CONF_FILE"
	install -d -m 0755 -o root -g root "$CONF_DIR"
	install -m 0640 -o root -g tetrox "$REPO_DIR/configs/tetrox.example.json" "$CONF_FILE"
else
	warn "configs/tetrox.example.json not found; create $CONF_FILE yourself"
fi

log "creating directories via systemd-tmpfiles"
if command -v systemd-tmpfiles >/dev/null 2>&1; then
	systemd-tmpfiles --create "$TMPFILES_DEST"
else
	install -d -m 0755 -o root -g root "$CONF_DIR"
	install -d -m 0750 -o root -g tetrox "$CONF_DIR/tls"
	install -d -m 0750 -o tetrox -g tetrox /var/lib/tetrox
	install -d -m 0755 -o root -g root /var/lib/tetrox-acme \
		/var/lib/tetrox-acme/.well-known /var/lib/tetrox-acme/.well-known/acme-challenge
	[[ -e $CONF_FILE ]] && { chown root:tetrox "$CONF_FILE"; chmod 0640 "$CONF_FILE"; }
fi

# --- systemd unit ------------------------------------------------------------------
log "installing $UNIT_DEST"
install -m 0644 -o root -g root "$REPO_DIR/deploy/systemd/tetrox.service" "$UNIT_DEST"
systemctl daemon-reload
if command -v systemd-analyze >/dev/null 2>&1; then
	systemd-analyze verify "$UNIT_DEST" || warn "systemd-analyze verify reported problems (see above)"
fi

# --- MAC policies ---------------------------------------------------------------------
if ((selinux)); then
	log "installing SELinux policy"
	# shellcheck disable=SC2086 # word-split the port list on purpose
	"$REPO_DIR/deploy/selinux/install.sh" $selinux_ports
elif command -v restorecon >/dev/null 2>&1; then
	restorecon -RF "$BIN_DEST" "$CONF_DIR" /var/lib/tetrox /var/lib/tetrox-acme 2>/dev/null || true
fi
if ((apparmor)); then
	log "installing AppArmor profile"
	"$REPO_DIR/deploy/apparmor/install.sh"
fi

# --- validate config ------------------------------------------------------------------
if [[ -e $CONF_FILE ]]; then
	log "validating $CONF_FILE"
	if command -v runuser >/dev/null 2>&1; then
		runuser -u tetrox -- "$BIN_DEST" -config "$CONF_FILE" -check-config ||
			warn "configuration check failed; fix $CONF_FILE before starting the service"
	else
		"$BIN_DEST" -config "$CONF_FILE" -check-config ||
			warn "configuration check failed; fix $CONF_FILE before starting the service"
	fi
fi

# --- enable / start -----------------------------------------------------------------
if ((enable)); then
	log "enabling tetrox.service"
	systemctl enable tetrox.service
fi
if ((now)); then
	log "(re)starting tetrox.service"
	systemctl restart tetrox.service
	systemctl --no-pager --lines=5 status tetrox.service || true
elif systemctl is-active --quiet tetrox.service 2>/dev/null; then
	warn "tetrox is running the old binary/unit; run: systemctl restart tetrox"
fi

cat <<EOF

Tetrox installed.
  Binary:  $BIN_DEST
  Config:  $CONF_FILE
  TLS:     $CONF_DIR/tls/{cert.pem,key.pem} (root:tetrox 0640)
  State:   /var/lib/tetrox
  Logs:    journalctl -u tetrox -f

Next steps:
  * Edit $CONF_FILE (port, TLS, ...).
  * TLS certificate:
      self-signed:    $REPO_DIR/scripts/gen-selfsigned.sh -d HOST -o $CONF_DIR/tls
      Let's Encrypt:  $REPO_DIR/scripts/letsencrypt.sh -d HOST -e EMAIL
  * systemctl enable --now tetrox
  * Review sandboxing: systemd-analyze security tetrox
EOF
