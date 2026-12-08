# Tetrox – Installation

## Requirements

| To build | To run |
|----------|--------|
| Go ≥ 1.24 | Linux (x86-64 or arm64) for the full sandbox; any OS Go supports for the game itself |
| make (optional) | systemd ≥ 248 for the hardened unit (older versions: remove `NoExecPaths`/`ExecPaths`) |
| Node.js ≥ 18 (only for the JavaScript tests) | Kernel ≥ 5.13 for Landlock (≥ 6.7 for network rules); older kernels run without it |
| | A modern browser (Chrome, Edge, Firefox, Safari) for players |

Tetrox has **no runtime dependencies** – the binary contains the whole web
client.

## Quick start (development)

```bash
git clone https://github.com/rom/Tetrox.git
```

```bash
cd Tetrox
```

```bash
make run
```

Open <http://localhost:8080>. `make run` uses `configs/tetrox.dev.json`
(port 8080, data in `./data`). Without make:

```bash
CGO_ENABLED=0 go build -o bin/tetrox ./cmd/tetrox
```

```bash
./bin/tetrox -port 8080 -data-dir ./data
```

## Building

```bash
make build        # bin/tetrox for the current platform
```

```bash
make cross        # bin/tetrox-linux-amd64 and bin/tetrox-linux-arm64
```

```bash
make test         # go vet, gofmt check, Go tests with -race, JS engine tests
```

Always build with `CGO_ENABLED=0` (the Makefile does). A cgo build cannot
apply the sandbox to all threads and refuses to start with the sandbox
enabled.

The version shown in the UI and by `tetrox -version` comes from
`git describe`; override it with `make build VERSION=1.2.3`.

## Production installation with systemd

The install script puts everything in place:

| Source | Destination |
|--------|-------------|
| `bin/tetrox` | `/usr/local/bin/tetrox` |
| `deploy/systemd/tetrox.sysusers` | `/etc/sysusers.d/tetrox.conf` (system user/group `tetrox`) |
| `deploy/systemd/tetrox.tmpfiles` | `/etc/tmpfiles.d/tetrox.conf` (`/etc/tetrox/tls`, `/var/lib/tetrox-acme`) |
| `configs/tetrox.example.json` | `/etc/tetrox/tetrox.json` (only if it does not exist yet) |
| `deploy/systemd/tetrox.service` | `/etc/systemd/system/tetrox.service` |

### 1. Build and install

```bash
make build
```

```bash
sudo ./scripts/install.sh
```

Options: `--selinux` / `--apparmor` also install the MAC policy, `--enable`
enables the service at boot, `--now` enables and (re)starts it. Re-running the
script upgrades binary and unit but never overwrites your configuration.

### 2. Configure

Edit `/etc/tetrox/tetrox.json` (see [configuration.md](configuration.md)). The
example listens on port 443 with TLS and redirects port 80 to HTTPS. To
change the port, edit `server.port` – or for a quick test without TLS:

```json
{ "server": { "port": 8080, "http_redirect_port": 0 }, "tls": { "cert": "", "key": "" },
  "storage": { "data_dir": "/var/lib/tetrox" } }
```

Validate:

```bash
sudo -u tetrox /usr/local/bin/tetrox -config /etc/tetrox/tetrox.json -check-config
```

### 3. Certificates

The example configuration expects `/etc/tetrox/tls/cert.pem` and `key.pem`.

**Self-signed** (LAN, testing):

```bash
sudo ./scripts/gen-selfsigned.sh -d game.example.lan -i 192.168.1.10 -o /etc/tetrox/tls
```

Add `--ca` to create a small local CA instead: import `ca.pem` into your
browsers/OS trust store once and there are no more warnings; re-running with
`--ca` reuses the CA. Key type: `-t ec` (P-256, default) or `-t rsa`
(3072 bit). Validity: `--days` (default 825).

**Let's Encrypt** (public servers): the domain must point to the server and
port 80 must be reachable.

* Recommended – tetrox answers the ACME challenge itself (no downtime). Set
  `tls.acme_webroot` to `/var/lib/tetrox-acme` (the example does) and keep the
  redirect listener on port 80. Because the first certificate does not exist
  yet, start with a self-signed one, then:

  ```bash
  sudo ./scripts/letsencrypt.sh -d game.example.com -e admin@example.com
  ```

* If tetrox is not running yet, use the ACME client's own web server:

  ```bash
  sudo ./scripts/letsencrypt.sh -d game.example.com -e admin@example.com -c standalone
  ```

* Wildcards / no port 80: DNS challenge, e.g. with acme.sh and Cloudflare:

  ```bash
  sudo CF_Token=xxxx ./scripts/letsencrypt.sh -m acme.sh -c dns-cf -d example.com -d '*.example.com'
  ```

The script installs a deploy hook. Every automatic renewal (certbot's
systemd timer or acme.sh's cron job) copies the new certificate to
`/etc/tetrox/tls` (`root:tetrox 0640`), restores SELinux labels and runs
`systemctl reload tetrox` – tetrox reloads the certificate on `SIGHUP`
without dropping connections. Test renewal with:

```bash
sudo certbot renew --dry-run --cert-name tetrox
```

Use `--staging` while experimenting to avoid Let's Encrypt rate limits.

### 4. Start

```bash
sudo systemctl enable --now tetrox
```

```bash
systemctl status tetrox
```

```bash
journalctl -u tetrox -f
```

Look for the `sandbox applied` line to confirm the protections are active.

### Other ports

Ports below 1024 are possible because the unit grants
`CAP_NET_BIND_SERVICE` (dropped right after binding). For other ports just
change `server.port` / `server.http_redirect_port`. With SELinux enforcing,
label new ports:

```bash
sudo semanage port -a -t tetrox_port_t -p tcp 9443
```

Remember the firewall, e.g.:

```bash
sudo firewall-cmd --permanent --add-service=https --add-service=http && sudo firewall-cmd --reload
```

```bash
sudo ufw allow 80,443/tcp
```

## SELinux

On Fedora/RHEL/CentOS/Rocky/Alma with SELinux enforcing:

```bash
sudo dnf install selinux-policy-devel policycoreutils-python-utils
```

```bash
sudo ./deploy/selinux/install.sh
```

The script builds `tetrox.pp`, loads it, labels ports 8080 and 8443 as
`tetrox_port_t` (pass other ports as arguments; 80/443 are already
`http_port_t` and allowed) and relabels the binary, `/etc/tetrox`,
`/var/lib/tetrox` and `/var/lib/tetrox-acme`. Note that on Fedora/RHEL port
8080 is normally `http_cache_port_t`; relabelling it can affect other
services using that port. `--uninstall` removes the module.

Verify:

```bash
ps -eZ | grep tetrox          # should show tetrox_t
```

```bash
sudo ausearch -m AVC -ts recent -c tetrox
```

After moving the binary or data elsewhere, add matching file contexts
(`semanage fcontext`) and run `restorecon`.

## AppArmor

On Debian/Ubuntu (AppArmor 3, Debian 12+/Ubuntu 22.04+):

```bash
sudo ./deploy/apparmor/install.sh
```

```bash
sudo aa-status | grep tetrox
```

If you changed paths, load it in complain mode first
(`sudo ./deploy/apparmor/install.sh --complain`) and check the log for
denials; `--uninstall` removes the profile.

## Behind a reverse proxy

Run tetrox on localhost without TLS and let the proxy terminate TLS:

```json
{ "server": { "listen": "127.0.0.1", "port": 8080, "http_redirect_port": 0, "trust_proxy_headers": true },
  "tls": { "cert": "", "key": "" } }
```

nginx example:

```nginx
location / {
    proxy_pass http://127.0.0.1:8080;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
}
```

## Containers

The static binary runs in a `scratch` image. The in-process sandbox works in
containers when the runtime allows `prctl`, `landlock_*` and `seccomp` (the
Docker default seccomp profile allows them on recent versions). Mount a
volume at `/data` that is writable by uid 65534:

```dockerfile
FROM golang:1.24 AS build
WORKDIR /src
COPY . .
RUN CGO_ENABLED=0 go build -trimpath -ldflags "-s -w" -o /tetrox ./cmd/tetrox

FROM scratch
COPY --from=build /tetrox /tetrox
USER 65534:65534
VOLUME /data
EXPOSE 8080
ENTRYPOINT ["/tetrox", "-port", "8080", "-data-dir", "/data"]
```

## Upgrading

```bash
git pull && make build && sudo ./scripts/install.sh --now
```

Highscores (`/var/lib/tetrox/scores.json`) and the configuration are kept.

## Uninstalling

```bash
sudo ./scripts/uninstall.sh            # keeps config, certificates and highscores
```

```bash
sudo ./scripts/uninstall.sh --purge    # removes everything (asks for confirmation)
```

## Troubleshooting

| Symptom | Cause / fix |
|---------|-------------|
| `hardening failed … landlock: open …: permission denied` | The service user cannot access a configured path (data dir, TLS dir). Fix ownership/permissions. |
| `hardening failed … operation not supported (binary must be built with CGO_ENABLED=0)` | Rebuild with `make build`. |
| `hardening failed … seccomp: operation not permitted` | Running in a container/sandbox that forbids seccomp; use `-seccomp=false` there (the outer sandbox still applies). |
| `bind: permission denied` on port 80/443 | Not started via the unit (no `CAP_NET_BIND_SERVICE`) or SELinux port label missing. |
| `load TLS certificate: … permission denied` | Key not readable by group `tetrox`: `chown root:tetrox key.pem; chmod 0640 key.pem`. |
| Browser shows "playing offline" | `/api/config` unreachable – check reverse proxy paths and CSP-stripping middleboxes. |
| No sound | Browsers only start audio after a click/key press; check the volume sliders and the ♪ button. |
| Scores not accepted (`session expired`) | Game longer than `game.session_max_age`, or server restarted without `session_secret_file`. |
