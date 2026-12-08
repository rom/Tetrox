#!/usr/bin/env bash
# Obtain / renew a Let's Encrypt certificate for Tetrox with certbot or
# acme.sh and install hooks that copy renewed certificates into
# /etc/tetrox/tls and reload the service (SIGHUP, no restart).
set -euo pipefail

PROG=${0##*/}

# Defaults ---------------------------------------------------------------------
method=certbot
challenge=webroot
domains=()
email=
staging=0
dry_run=0
force_renew=0
install_dir=/etc/tetrox/tls
webroot=/var/lib/tetrox-acme
service=tetrox
group=tetrox
cert_name=tetrox
key_type=ec
dns_credentials=
acme_sh=${ACME_SH:-}

HELPER=/usr/local/libexec/tetrox/acme-hook
CERTBOT_DEPLOY_HOOK=/etc/letsencrypt/renewal-hooks/deploy/tetrox.sh

usage() {
	cat <<EOF
Usage: $PROG -d DOMAIN [-d DOMAIN...] [options]

Obtain (or renew) a Let's Encrypt certificate for Tetrox and install it as
$install_dir/cert.pem (full chain) and key.pem (root:$group 0640).
Hooks are installed so that every automatic renewal copies the new files and
runs "systemctl reload $service" (SIGHUP: tetrox re-reads the certificate
without dropping connections).

Options:
  -d, --domain NAME       domain to include (repeatable, required; first one
                          is the primary name)
  -e, --email ADDR        account e-mail for expiry notices (recommended)
  -m, --method M          certbot (default) or acme.sh
  -c, --challenge C       how to prove control of the domain:
        webroot           (default) HTTP-01 served by tetrox itself from
                          $webroot. Requires tetrox to be running with
                          the HTTP redirect listener on port 80 and
                          tls.acme_webroot / -acme-webroot $webroot.
        standalone        HTTP-01 via the ACME client's own server on port 80.
                          If tetrox occupies port 80 it is stopped for the few
                          seconds of each issuance/renewal (pre/post hooks).
        dns-manual        DNS-01, TXT record added by hand (certbot only; such
                          certificates can NOT be renewed automatically).
        dns-PROVIDER      DNS-01 via a DNS API (wildcards possible):
                          certbot: plugin name, e.g. dns-cloudflare
                                   (needs python3-certbot-dns-cloudflare and
                                   --dns-credentials FILE)
                          acme.sh: provider, e.g. dns-cf (= acme.sh dns_cf);
                                   credentials via environment variables as
                                   documented by acme.sh (e.g. CF_Token)
      --dns-credentials F certbot DNS plugin credentials file (chmod 600)
      --webroot DIR       ACME webroot (default: $webroot)
  -k, --key-type T        ec (ECDSA P-256, default) or rsa (RSA 3072)
      --staging           use the Let's Encrypt staging CA (untrusted certs;
                          for testing, avoids rate limits)
      --dry-run           certbot: test issuance against staging, change
                          nothing. acme.sh: only print the commands.
      --force-renew       renew even if the current certificate is not due
      --install-dir DIR   where tetrox reads cert.pem/key.pem
                          (default: $install_dir)
      --cert-name NAME    certbot lineage name (default: $cert_name)
      --service NAME      systemd unit to reload (default: $service)
      --group NAME        group allowed to read the key (default: $group)
      --acme-sh PATH      path to acme.sh (default: \$ACME_SH, PATH, ~/.acme.sh)
  -h, --help              show this help

Renewal:
  certbot  Distribution packages install certbot.timer (or /etc/cron.d/certbot)
           which runs "certbot renew" twice a day; certificates are renewed
           30 days before expiry. Check with: systemctl list-timers certbot.timer
           Test with: certbot renew --dry-run --cert-name $cert_name
           After a renewal certbot runs $CERTBOT_DEPLOY_HOOK.
  acme.sh  "acme.sh --install-cronjob" (done by acme.sh's installer) adds a
           daily cron job; the --reloadcmd stored by this script installs the
           files and reloads tetrox. Check with: crontab -l | grep acme.sh

Examples:
  # tetrox already serving HTTPS on 443 with redirect on 80 and acme_webroot:
  sudo $PROG -d game.example.com -e admin@example.com
  # tetrox not running yet / no redirect listener:
  sudo $PROG -d game.example.com -e admin@example.com -c standalone
  # wildcard via Cloudflare DNS with acme.sh:
  sudo CF_Token=... $PROG -m acme.sh -c dns-cf -d example.com -d '*.example.com'
EOF
}

die() { echo "$PROG: error: $*" >&2; exit 1; }
warn() { echo "$PROG: warning: $*" >&2; }
log() { echo "==> $*"; }
need_arg() { [[ $# -ge 2 && -n $2 ]] || die "option $1 requires an argument"; }

# Prints a command (shell-quoted) and runs it unless in print-only mode.
print_only=0
run() {
	printf '+'
	printf ' %q' "$@"
	printf '\n'
	((print_only)) || "$@"
}

# Argument parsing -----------------------------------------------------------------
while (($#)); do
	case $1 in
	-d | --domain) need_arg "$@"; domains+=("$2"); shift ;;
	--domain=*) domains+=("${1#*=}") ;;
	-e | --email) need_arg "$@"; email=$2; shift ;;
	--email=*) email=${1#*=} ;;
	-m | --method) need_arg "$@"; method=$2; shift ;;
	--method=*) method=${1#*=} ;;
	-c | --challenge) need_arg "$@"; challenge=$2; shift ;;
	--challenge=*) challenge=${1#*=} ;;
	--dns-credentials) need_arg "$@"; dns_credentials=$2; shift ;;
	--dns-credentials=*) dns_credentials=${1#*=} ;;
	--webroot) need_arg "$@"; webroot=$2; shift ;;
	--webroot=*) webroot=${1#*=} ;;
	-k | --key-type) need_arg "$@"; key_type=$2; shift ;;
	--key-type=*) key_type=${1#*=} ;;
	--staging) staging=1 ;;
	--dry-run) dry_run=1 ;;
	--force-renew) force_renew=1 ;;
	--install-dir) need_arg "$@"; install_dir=$2; shift ;;
	--install-dir=*) install_dir=${1#*=} ;;
	--cert-name) need_arg "$@"; cert_name=$2; shift ;;
	--cert-name=*) cert_name=${1#*=} ;;
	--service) need_arg "$@"; service=$2; shift ;;
	--service=*) service=${1#*=} ;;
	--group) need_arg "$@"; group=$2; shift ;;
	--group=*) group=${1#*=} ;;
	--acme-sh) need_arg "$@"; acme_sh=$2; shift ;;
	--acme-sh=*) acme_sh=${1#*=} ;;
	-h | --help) usage; exit 0 ;;
	*) usage >&2; die "unknown argument: $1" ;;
	esac
	shift
done

# Validation -----------------------------------------------------------------------
((${#domains[@]})) || { usage >&2; die "at least one -d DOMAIN is required"; }
for d in "${domains[@]}"; do
	[[ $d =~ ^(\*\.)?([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}$ ]] ||
		die "invalid or non-public domain name: $d (Let's Encrypt needs a public DNS name)"
done
[[ -z $email || $email =~ ^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$ ]] || die "invalid e-mail: $email"
case $method in
certbot | acme.sh) ;;
acmesh | acme) method=acme.sh ;;
*) die "--method must be certbot or acme.sh" ;;
esac
case $key_type in
ec | ecdsa) key_type=ec ;;
rsa) ;;
*) die "--key-type must be ec or rsa" ;;
esac
[[ $cert_name =~ ^[A-Za-z0-9._-]+$ ]] || die "invalid --cert-name"
[[ $service =~ ^[A-Za-z0-9@._:-]+$ ]] || die "invalid --service"
[[ $install_dir == /* ]] || die "--install-dir must be an absolute path"
[[ $webroot == /* ]] || die "--webroot must be an absolute path"

dns_provider=
case $challenge in
webroot | standalone) ;;
dns-manual) [[ $method == certbot ]] || die "dns-manual is only supported with certbot; use -c dns-<provider> with acme.sh" ;;
dns-*)
	dns_provider=${challenge#dns-}
	[[ $dns_provider =~ ^[a-z0-9_]+$ || ($method == certbot && $dns_provider =~ ^[a-z0-9-]+$) ]] ||
		die "invalid DNS provider: $dns_provider"
	;;
*) die "--challenge must be webroot, standalone, dns-manual or dns-<provider>" ;;
esac

for d in "${domains[@]}"; do
	if [[ $d == \** && $challenge != dns-* ]]; then
		die "wildcard names ($d) require a DNS challenge (-c dns-...)"
	fi
done

if [[ $method == certbot && -n $dns_provider ]]; then
	[[ -n $dns_credentials ]] || warn "certbot DNS plugins usually need --dns-credentials FILE"
	if [[ -n $dns_credentials ]]; then
		[[ -r $dns_credentials ]] || die "cannot read $dns_credentials"
		dns_credentials=$(cd -- "$(dirname -- "$dns_credentials")" && pwd -P)/$(basename -- "$dns_credentials")
	fi
fi

((EUID == 0)) || die "must be run as root (writes $install_dir, ACME client state and hooks)"
getent group "$group" >/dev/null 2>&1 || die "group '$group' does not exist (run scripts/install.sh first or pass --group)"
command -v systemctl >/dev/null 2>&1 || warn "systemctl not found; reload tetrox manually (kill -HUP <pid>)"

if [[ $method == acme.sh && $dry_run == 1 ]]; then
	print_only=1
	log "dry run: printing acme.sh commands only"
fi

# Helper script used by all hooks -----------------------------------------------------
install_helper() {
	log "installing hook helper $HELPER"
	((print_only)) && return 0
	install -d -m 0755 "$(dirname "$HELPER")"
	local tmpf
	tmpf=$(mktemp "$HELPER.XXXXXX")
	{
		echo '#!/bin/sh'
		echo "# Generated by Tetrox scripts/letsencrypt.sh - re-run it to regenerate."
		printf 'INSTALL_DIR=%s\n' "$(printf '%q' "$install_dir")"
		printf 'SERVICE=%s\n' "$(printf '%q' "$service")"
		printf 'GROUP=%s\n' "$(printf '%q' "$group")"
		cat <<'HELPER_EOF'
# Usage:
#   acme-hook pre                  stop tetrox if it occupies tcp/80 (standalone)
#   acme-hook post                 start tetrox again if "pre" stopped it
#   acme-hook deploy FULLCHAIN KEY install files into $INSTALL_DIR and reload
#   acme-hook fixup                fix ownership/labels in $INSTALL_DIR and reload
set -eu
umask 077
STAMP=/run/tetrox-acme-stopped

reload_service() {
	if command -v systemctl >/dev/null 2>&1 && systemctl is-active --quiet "$SERVICE" 2>/dev/null; then
		# ExecReload sends SIGHUP: the certificate is re-read without restart.
		systemctl reload "$SERVICE"
		echo "tetrox acme-hook: reloaded $SERVICE"
	fi
}

fix_perms() {
	chown root:"$GROUP" "$INSTALL_DIR" "$INSTALL_DIR/cert.pem" "$INSTALL_DIR/key.pem"
	chmod 0750 "$INSTALL_DIR"
	chmod 0640 "$INSTALL_DIR/cert.pem" "$INSTALL_DIR/key.pem"
	if command -v restorecon >/dev/null 2>&1; then
		restorecon -RF "$INSTALL_DIR" || true
	fi
}

port80_busy() {
	command -v ss >/dev/null 2>&1 || return 0
	[ -n "$(ss -Hltn 'sport = :80' 2>/dev/null)" ]
}

case "${1:-}" in
pre)
	if command -v systemctl >/dev/null 2>&1 && systemctl is-active --quiet "$SERVICE" 2>/dev/null && port80_busy; then
		echo "tetrox acme-hook: stopping $SERVICE to free tcp/80"
		: >"$STAMP"
		systemctl stop "$SERVICE"
	fi
	;;
post)
	if [ -e "$STAMP" ]; then
		rm -f "$STAMP"
		echo "tetrox acme-hook: starting $SERVICE"
		systemctl start "$SERVICE"
	fi
	;;
deploy)
	[ $# -eq 3 ] || { echo "usage: $0 deploy FULLCHAIN KEY" >&2; exit 2; }
	install -d -m 0750 -o root -g "$GROUP" "$INSTALL_DIR"
	# Copy next to the destination, then rename: tetrox never sees a
	# half-written file and cert/key are replaced back to back.
	install -m 0640 -o root -g "$GROUP" "$2" "$INSTALL_DIR/.cert.pem.new"
	install -m 0640 -o root -g "$GROUP" "$3" "$INSTALL_DIR/.key.pem.new"
	mv -f "$INSTALL_DIR/.key.pem.new" "$INSTALL_DIR/key.pem"
	mv -f "$INSTALL_DIR/.cert.pem.new" "$INSTALL_DIR/cert.pem"
	fix_perms
	echo "tetrox acme-hook: installed certificate into $INSTALL_DIR"
	reload_service
	;;
fixup)
	fix_perms
	reload_service
	;;
*)
	echo "usage: $0 pre|post|deploy FULLCHAIN KEY|fixup" >&2
	exit 2
	;;
esac
HELPER_EOF
	} >"$tmpf"
	chmod 0755 "$tmpf"
	mv -f "$tmpf" "$HELPER"
}

install_certbot_deploy_hook() {
	log "installing certbot deploy hook $CERTBOT_DEPLOY_HOOK"
	install -d -m 0755 "$(dirname "$CERTBOT_DEPLOY_HOOK")"
	local tmpf
	tmpf=$(mktemp "$CERTBOT_DEPLOY_HOOK.XXXXXX")
	{
		echo '#!/bin/sh'
		echo "# Generated by Tetrox scripts/letsencrypt.sh."
		echo "# certbot runs every script in this directory after ANY successful"
		echo "# renewal; only act on our own lineage."
		printf 'CERT_NAME=%s\n' "$(printf '%q' "$cert_name")"
		printf 'HELPER=%s\n' "$(printf '%q' "$HELPER")"
		cat <<'HOOK_EOF'
set -eu
[ -n "${RENEWED_LINEAGE:-}" ] || exit 0
[ "$(basename "$RENEWED_LINEAGE")" = "$CERT_NAME" ] || exit 0
exec "$HELPER" deploy "$RENEWED_LINEAGE/fullchain.pem" "$RENEWED_LINEAGE/privkey.pem"
HOOK_EOF
	} >"$tmpf"
	chmod 0755 "$tmpf"
	mv -f "$tmpf" "$CERTBOT_DEPLOY_HOOK"
}

prepare_webroot() {
	log "preparing ACME webroot $webroot"
	((print_only)) && return 0
	install -d -m 0755 -o root -g root "$webroot" "$webroot/.well-known" "$webroot/.well-known/acme-challenge"
	if command -v restorecon >/dev/null 2>&1; then
		restorecon -RF "$webroot" || true
	fi
	# Pre-flight: check that tetrox serves the webroot on port 80.
	command -v curl >/dev/null 2>&1 || { warn "curl not found; skipping webroot self-test"; return 0; }
	local token f ok=0 d
	token=tetrox-selftest-$RANDOM$RANDOM
	f=$webroot/.well-known/acme-challenge/$token
	echo "$token" >"$f"
	chmod 0644 "$f"
	d=${domains[0]}
	if curl -fsS --max-time 5 -H "Host: $d" "http://127.0.0.1/.well-known/acme-challenge/$token" 2>/dev/null | grep -qx "$token"; then
		ok=1
	elif curl -fsS --max-time 5 "http://$d/.well-known/acme-challenge/$token" 2>/dev/null | grep -qx "$token"; then
		ok=1
	fi
	rm -f -- "$f"
	if ((ok)); then
		log "webroot self-test OK (tetrox serves $webroot on port 80)"
	else
		warn "could not fetch a test file from http://$d/.well-known/acme-challenge/ (or via 127.0.0.1)."
		warn "Make sure tetrox runs with http_redirect_port 80 and tls.acme_webroot = $webroot"
		warn "(flag -acme-webroot), or use -c standalone. Continuing anyway."
	fi
}

# certbot ---------------------------------------------------------------------------------
do_certbot() {
	command -v certbot >/dev/null 2>&1 || die "certbot not found (apt install certbot / dnf install certbot, or use -m acme.sh)"

	local args=(certonly --agree-tos --cert-name "$cert_name")
	# Manual DNS needs the prompts; everything else runs unattended.
	[[ $challenge == dns-manual ]] || args+=(--non-interactive)
	local d
	for d in "${domains[@]}"; do args+=(-d "$d"); done
	if [[ -n $email ]]; then
		args+=(--email "$email" --no-eff-email)
	else
		args+=(--register-unsafely-without-email)
		warn "no e-mail given: you will not receive expiry warnings"
	fi
	if [[ $key_type == ec ]]; then
		args+=(--key-type ecdsa --elliptic-curve secp256r1)
	else
		args+=(--key-type rsa --rsa-key-size 3072)
	fi
	((staging)) && args+=(--staging)
	((dry_run)) && args+=(--dry-run)
	((force_renew)) && args+=(--force-renewal)
	# Domain list changes replace the lineage's names instead of asking.
	args+=(--expand)

	case $challenge in
	webroot)
		args+=(--webroot -w "$webroot")
		;;
	standalone)
		# Stored in /etc/letsencrypt/renewal/$cert_name.conf, so they apply to
		# automatic renewals of this certificate only.
		args+=(--standalone --preferred-challenges http
			--pre-hook "$HELPER pre" --post-hook "$HELPER post")
		;;
	dns-manual)
		args+=(--manual --preferred-challenges dns)
		warn "manual DNS certificates cannot be renewed automatically; repeat this before expiry"
		;;
	dns-*)
		args+=("--dns-$dns_provider")
		[[ -n $dns_credentials ]] && args+=("--dns-$dns_provider-credentials" "$dns_credentials")
		;;
	esac

	if ((!dry_run)); then
		install_helper
		install_certbot_deploy_hook
	elif [[ $challenge == standalone ]]; then
		# certbot runs pre/post hooks even in --dry-run.
		install_helper
	fi
	if [[ $challenge == webroot ]]; then prepare_webroot; fi

	log "running certbot"
	run certbot "${args[@]}"

	if ((dry_run)); then
		log "dry run finished; nothing was installed"
		return 0
	fi

	# If the certificate was not due for renewal certbot does not run deploy
	# hooks, so install the current files explicitly.
	local live=/etc/letsencrypt/live/$cert_name
	[[ -s $live/fullchain.pem && -s $live/privkey.pem ]] || die "certbot did not produce $live/fullchain.pem"
	run "$HELPER" deploy "$live/fullchain.pem" "$live/privkey.pem"

	cat <<EOF

Done. Certificate lineage: $live
Renewal: certbot.timer / cron runs "certbot renew"; afterwards
$CERTBOT_DEPLOY_HOOK copies the files to $install_dir and reloads $service.
Test renewal now with:  certbot renew --dry-run --cert-name $cert_name
EOF
}

# acme.sh -----------------------------------------------------------------------------------
find_acme_sh() {
	if [[ -n $acme_sh ]]; then
		[[ -x $acme_sh ]] || die "$acme_sh is not executable"
		return
	fi
	if command -v acme.sh >/dev/null 2>&1; then
		acme_sh=$(command -v acme.sh)
	elif [[ -x $HOME/.acme.sh/acme.sh ]]; then
		acme_sh=$HOME/.acme.sh/acme.sh
	else
		die "acme.sh not found; install it (https://github.com/acmesh-official/acme.sh) or pass --acme-sh PATH"
	fi
}

do_acme_sh() {
	find_acme_sh
	local server=letsencrypt
	((staging)) && server=letsencrypt_test

	local keylength=ec-256 ecc=(--ecc)
	if [[ $key_type == rsa ]]; then
		keylength=3072
		ecc=()
	fi

	if [[ -n $email ]]; then
		run "$acme_sh" --register-account -m "$email" --server "$server"
	else
		warn "no e-mail given: you will not receive expiry warnings"
	fi

	local args=(--issue --server "$server" --keylength "$keylength")
	local d
	for d in "${domains[@]}"; do args+=(-d "$d"); done
	((force_renew)) && args+=(--force)
	case $challenge in
	webroot)
		args+=(--webroot "$webroot")
		;;
	standalone)
		command -v socat >/dev/null 2>&1 || warn "acme.sh --standalone needs socat"
		args+=(--standalone --pre-hook "$HELPER pre" --post-hook "$HELPER post")
		;;
	dns-*)
		args+=(--dns "dns_${dns_provider//-/_}")
		;;
	esac

	install_helper
	if [[ $challenge == webroot ]]; then prepare_webroot; fi

	log "running acme.sh"
	local rc=0
	run "$acme_sh" "${args[@]}" || rc=$?
	# acme.sh exits 2 when the certificate is not due for renewal yet.
	if ((rc != 0 && rc != 2)); then
		die "acme.sh --issue failed (exit $rc)"
	fi

	# Pre-create the destination files with the right owner/mode: acme.sh
	# overwrites existing files in place, keeping their permissions.
	if ((!print_only)); then
		install -d -m 0750 -o root -g "$group" "$install_dir"
		local f
		for f in cert.pem key.pem; do
			[[ -e $install_dir/$f ]] || install -m 0640 -o root -g "$group" /dev/null "$install_dir/$f"
		done
	fi

	# --install-cert stores the paths and reload command in acme.sh's
	# per-domain config; its daily cron job repeats them after each renewal.
	run "$acme_sh" --install-cert -d "${domains[0]}" "${ecc[@]}" \
		--key-file "$install_dir/key.pem" \
		--fullchain-file "$install_dir/cert.pem" \
		--reloadcmd "$HELPER fixup"

	((print_only)) && return 0
	cat <<EOF

Done. Files: $install_dir/cert.pem, $install_dir/key.pem
Renewal: acme.sh's cron job (acme.sh --install-cronjob) renews automatically
and runs "$HELPER fixup" (fix permissions, SELinux labels, reload $service).
Check with: crontab -l | grep acme.sh ; $acme_sh --list
EOF
}

if ((staging)); then
	warn "staging certificates are NOT trusted by browsers"
fi

case $method in
certbot) do_certbot ;;
acme.sh) do_acme_sh ;;
esac
