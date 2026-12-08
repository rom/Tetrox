#!/usr/bin/env bash
# Generate a self-signed TLS certificate (or a local CA + leaf certificate)
# for Tetrox. Works with OpenSSL 1.1.1 and 3.x.
set -euo pipefail

PROG=${0##*/}

usage() {
	cat <<EOF
Usage: $PROG [options]

Generate cert.pem and key.pem for Tetrox's TLS listener.

Options:
  -d, --domain NAME     DNS name for the certificate (repeatable; wildcards
                        like *.example.lan allowed). Default: localhost
  -i, --ip ADDR         IP address (IPv4 or IPv6) for the certificate
                        (repeatable). Default when no -d/-i given: 127.0.0.1, ::1
  -o, --out DIR         output directory (default: ./tls)
      --days N          validity in days (default: 825; also accepted: -days)
  -t, --type ec|rsa     key type: ECDSA P-256 (default) or RSA 3072
      --ca              create (or reuse) a local CA in DIR (ca.pem, ca-key.pem)
                        and sign the leaf with it. Import ca.pem into your
                        browser/OS trust store once; re-running with --ca
                        reuses the CA, so leaves can be renewed without
                        re-importing.
      --ca-days N       CA validity in days (default: 3650)
  -g, --group GROUP     make key.pem/cert.pem group-owned by GROUP with mode
                        0640 so the service can read them (default: "tetrox"
                        when DIR is /etc/tetrox/tls and the group exists)
  -f, --force           overwrite existing cert.pem/key.pem
  -h, --help            show this help

Examples:
  $PROG                                       # localhost, 127.0.0.1, ::1
  $PROG -d tetrox.lan -i 192.168.1.10 --ca    # LAN deployment with local CA
  sudo $PROG -d game.example.com -o /etc/tetrox/tls -t rsa

Files written (in DIR):
  cert.pem  certificate (0640; with --ca: leaf followed by CA certificate)
  key.pem   private key (0600, or 0640 with --group)
  ca.pem, ca-key.pem (only with --ca; ca-key.pem is 0600 - keep it safe)
EOF
}

die() { echo "$PROG: error: $*" >&2; exit 1; }
need_arg() { [[ $# -ge 2 && -n $2 ]] || die "option $1 requires an argument"; }

domains=()
ips=()
outdir=./tls
days=825
ca_days=3650
keytype=ec
use_ca=0
group=
force=0

while (($#)); do
	case $1 in
	-d | --domain) need_arg "$@"; domains+=("$2"); shift ;;
	--domain=*) domains+=("${1#*=}") ;;
	-i | --ip) need_arg "$@"; ips+=("$2"); shift ;;
	--ip=*) ips+=("${1#*=}") ;;
	-o | --out | --outdir) need_arg "$@"; outdir=$2; shift ;;
	--out=* | --outdir=*) outdir=${1#*=} ;;
	-days | --days) need_arg "$@"; days=$2; shift ;;
	--days=*) days=${1#*=} ;;
	--ca-days) need_arg "$@"; ca_days=$2; shift ;;
	--ca-days=*) ca_days=${1#*=} ;;
	-t | --type) need_arg "$@"; keytype=$2; shift ;;
	--type=*) keytype=${1#*=} ;;
	--ca) use_ca=1 ;;
	-g | --group) need_arg "$@"; group=$2; shift ;;
	--group=*) group=${1#*=} ;;
	-f | --force) force=1 ;;
	-h | --help) usage; exit 0 ;;
	*) usage >&2; die "unknown argument: $1" ;;
	esac
	shift
done

command -v openssl >/dev/null 2>&1 || die "openssl not found"

# --- validation --------------------------------------------------------------
[[ $days =~ ^[1-9][0-9]*$ ]] || die "--days must be a positive integer"
[[ $ca_days =~ ^[1-9][0-9]*$ ]] || die "--ca-days must be a positive integer"
case $keytype in
ec | ecdsa | EC) keytype=ec ;;
rsa | RSA) keytype=rsa ;;
*) die "--type must be 'ec' or 'rsa'" ;;
esac
if ((days > 825)); then
	echo "$PROG: warning: validity > 825 days; Apple platforms reject such server certificates" >&2
fi

if ((${#domains[@]} == 0 && ${#ips[@]} == 0)); then
	domains=(localhost)
	ips=(127.0.0.1 ::1)
fi

for d in "${domains[@]}"; do
	[[ $d =~ ^(\*\.)?[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$ ]] ||
		die "invalid domain name: $d"
done
ipv4_re='^((25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])\.){3}(25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])$'
for ip in "${ips[@]}"; do
	if [[ $ip =~ $ipv4_re ]]; then
		continue
	elif [[ $ip == *:* && $ip =~ ^[0-9A-Fa-f:.]+$ ]]; then
		continue
	fi
	die "invalid IP address: $ip"
done

# Common name: first domain, else first IP (CN is informational only; all
# names go into subjectAltName, which is what clients check).
if ((${#domains[@]})); then cn=${domains[0]}; else cn=${ips[0]}; fi

# --- group handling ----------------------------------------------------------
mkdir -p -- "$outdir"
outdir_abs=$(cd -- "$outdir" && pwd -P)
if [[ -z $group && $outdir_abs == /etc/tetrox/tls ]] && getent group tetrox >/dev/null 2>&1; then
	group=tetrox
fi
if [[ -n $group ]]; then
	getent group "$group" >/dev/null 2>&1 || die "group '$group' does not exist"
fi

cert=$outdir_abs/cert.pem
key=$outdir_abs/key.pem
ca_cert=$outdir_abs/ca.pem
ca_key=$outdir_abs/ca-key.pem

if ((!force)) && [[ -e $cert || -e $key ]]; then
	die "$cert or $key already exists (use --force to overwrite)"
fi

tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
umask 077

# --- helpers -----------------------------------------------------------------
genkey() { # $1 = output file
	if [[ $keytype == ec ]]; then
		openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 \
			-pkeyopt ec_param_enc:named_curve -out "$1" 2>/dev/null
	else
		openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:3072 -out "$1" 2>/dev/null
	fi
}

san=""
for d in "${domains[@]}"; do san+="${san:+,}DNS:$d"; done
for ip in "${ips[@]}"; do san+="${san:+,}IP:$ip"; done

if [[ $keytype == ec ]]; then
	leaf_ku="critical,digitalSignature"
else
	leaf_ku="critical,digitalSignature,keyEncipherment"
fi

# One config for all steps; avoids -addext (not usable with "x509 -req" in
# 1.1.1) and works identically on OpenSSL 1.1.1 and 3.x.
cat >"$tmp/openssl.cnf" <<EOF
[ req ]
distinguished_name = dn
prompt             = no
utf8               = yes

[ dn ]
CN = $cn

[ v3_leaf ]
basicConstraints       = critical,CA:FALSE
keyUsage               = $leaf_ku
extendedKeyUsage       = serverAuth
subjectAltName         = $san
subjectKeyIdentifier   = hash

[ v3_leaf_signed ]
basicConstraints       = critical,CA:FALSE
keyUsage               = $leaf_ku
extendedKeyUsage       = serverAuth
subjectAltName         = $san
subjectKeyIdentifier   = hash
authorityKeyIdentifier = keyid,issuer

[ v3_ca ]
basicConstraints       = critical,CA:TRUE,pathlen:0
keyUsage               = critical,keyCertSign,cRLSign
subjectKeyIdentifier   = hash
authorityKeyIdentifier = keyid:always,issuer
EOF

# --- generate ------------------------------------------------------------------
genkey "$tmp/key.pem"

if ((use_ca)); then
	if [[ -s $ca_cert && -s $ca_key ]]; then
		echo "Reusing existing CA: $ca_cert"
		openssl x509 -in "$ca_cert" -noout -checkend 86400 >/dev/null ||
			die "CA certificate $ca_cert expires within a day; remove ca.pem/ca-key.pem to create a new CA"
	else
		[[ -e $ca_cert || -e $ca_key ]] && die "found only one of $ca_cert / $ca_key; remove it or provide both"
		echo "Creating local CA in $outdir_abs"
		genkey "$tmp/ca-key.pem"
		# A distinct, random-suffixed subject so several local CAs never clash.
		ca_subj="/O=Tetrox local CA/CN=Tetrox local CA $(openssl rand -hex 4)"
		openssl req -new -x509 -config "$tmp/openssl.cnf" -extensions v3_ca \
			-key "$tmp/ca-key.pem" -subj "$ca_subj" -days "$ca_days" -sha256 \
			-set_serial "0x$(openssl rand -hex 16)" -out "$tmp/ca.pem"
		install -m 0600 "$tmp/ca-key.pem" "$ca_key"
		install -m 0644 "$tmp/ca.pem" "$ca_cert"
	fi
	openssl req -new -config "$tmp/openssl.cnf" -key "$tmp/key.pem" -out "$tmp/leaf.csr"
	openssl x509 -req -in "$tmp/leaf.csr" -CA "$ca_cert" -CAkey "$ca_key" \
		-set_serial "0x$(openssl rand -hex 16)" -days "$days" -sha256 \
		-extfile "$tmp/openssl.cnf" -extensions v3_leaf_signed -out "$tmp/leaf.pem" 2>/dev/null
	openssl verify -CAfile "$ca_cert" "$tmp/leaf.pem" >/dev/null ||
		die "generated certificate does not verify against the CA"
	# Serve the chain (leaf + CA) so clients that trust the CA can build it.
	cat "$tmp/leaf.pem" "$ca_cert" >"$tmp/cert.pem"
else
	openssl req -new -x509 -config "$tmp/openssl.cnf" -extensions v3_leaf \
		-key "$tmp/key.pem" -days "$days" -sha256 \
		-set_serial "0x$(openssl rand -hex 16)" -out "$tmp/cert.pem"
	cp "$tmp/cert.pem" "$tmp/leaf.pem"
fi

# --- install with the right permissions --------------------------------------------
if [[ -n $group ]]; then
	install -m 0640 "$tmp/cert.pem" "$tmp/cert.new"
	install -m 0640 "$tmp/key.pem" "$tmp/key.new"
	chgrp "$group" "$tmp/cert.new" "$tmp/key.new" ||
		die "cannot chgrp to '$group' (run as root?)"
else
	install -m 0640 "$tmp/cert.pem" "$tmp/cert.new"
	install -m 0600 "$tmp/key.pem" "$tmp/key.new"
fi
# mv within the same filesystem is atomic; tmp may be elsewhere, so copy next
# to the target first.
cp -p "$tmp/cert.new" "$cert.tmp.$$" && mv -f "$cert.tmp.$$" "$cert"
cp -p "$tmp/key.new" "$key.tmp.$$" && mv -f "$key.tmp.$$" "$key"

if command -v restorecon >/dev/null 2>&1 && [[ $outdir_abs == /etc/tetrox/* ]]; then
	restorecon -F "$cert" "$key" 2>/dev/null || true
fi

# --- report ------------------------------------------------------------------
fp=$(openssl x509 -in "$tmp/leaf.pem" -noout -fingerprint -sha256 | cut -d= -f2)
enddate=$(openssl x509 -in "$tmp/leaf.pem" -noout -enddate | cut -d= -f2)

cat <<EOF

Certificate: $cert
Private key: $key${group:+ (group $group, mode 0640)}
Names:       $san
Key type:    $([[ $keytype == ec ]] && echo "ECDSA P-256" || echo "RSA 3072")
Expires:     $enddate
SHA-256 fingerprint (leaf):
  $fp
EOF
if ((use_ca)); then
	ca_fp=$(openssl x509 -in "$ca_cert" -noout -fingerprint -sha256 | cut -d= -f2)
	cat <<EOF
CA certificate: $ca_cert
CA SHA-256 fingerprint:
  $ca_fp
EOF
fi

cat <<EOF

Next steps:
EOF
if [[ $outdir_abs != /etc/tetrox/tls ]]; then
	cat <<EOF
  1. Install the files for the service:
       sudo install -d -m 0750 -o root -g tetrox /etc/tetrox/tls
       sudo install -m 0640 -o root -g tetrox $cert /etc/tetrox/tls/cert.pem
       sudo install -m 0640 -o root -g tetrox $key /etc/tetrox/tls/key.pem
EOF
else
	echo "  1. Files are already in /etc/tetrox/tls."
fi
cat <<EOF
  2. Point the config at them (tetrox.json tls section) or start with
       -tls-cert /etc/tetrox/tls/cert.pem -tls-key /etc/tetrox/tls/key.pem
  3. Apply: sudo systemctl reload tetrox   (SIGHUP reloads the certificate)
            or restart if TLS was not enabled before.
EOF
if ((use_ca)); then
	cat <<EOF
  4. Trust the CA on every client (once):
       Firefox:  Settings > Privacy & Security > Certificates > View Certificates
                 > Authorities > Import... ($ca_cert)
       Chrome/Edge (Windows/macOS): import into the OS trust store;
       Linux (system): sudo cp $ca_cert /usr/local/share/ca-certificates/tetrox-ca.crt
                       && sudo update-ca-certificates
       macOS:    sudo security add-trusted-cert -d -r trustRoot \\
                   -k /Library/Keychains/System.keychain $ca_cert
     Keep ca-key.pem secret (anyone holding it can impersonate any site to
     clients that trust this CA); consider moving it off the server.
EOF
else
	cat <<EOF
  4. Browsers will warn about the self-signed certificate; compare the
     fingerprint above when accepting the exception. Use --ca to create a
     local CA you can import instead.
EOF
fi
