#!/usr/bin/env bash
#
#   Umbra server: your own private VPN server in one command.
#
#   Install on Ubuntu, Debian or Raspberry Pi OS:
#
#     curl -fsSL https://swiftakira.github.io/umbra/install.sh | sudo bash
#
#   Afterwards, manage it with the `umbra` command (run `sudo umbra help`).
#
#   What it sets up (all inside Xray-core, one process):
#     Stealth   VLESS + REALITY + Vision on TCP 443: looks like a visit to a big website
#     Stealth+  VLESS + XHTTP + REALITY on the same port: real HTTP/2 traffic, a good backup
#     Turbo     Hysteria2 + Salamander on UDP 443: fast on slow/lossy networks, and keeps
#               working if TCP port 443 is ever disturbed
#     Relay     (optional, `umbra cdn on`) VLESS + XHTTP + TLS through a CDN such as
#               Cloudflare: keeps working when the server's own address is blocked
#   The Umbra app gets all of them in one link and fails over between them automatically.
#
#   Copyright (c) 2026 SwiftAkira. PolyForm Noncommercial 1.0.0.
#
set -Eeuo pipefail

UMBRA_VERSION="0.1.8"
XRAY_VERSION="v26.12.22"
# SHA-256 of each Xray download of that version. The installer checks against these and not
# against a file from the same release, so a release that was changed afterwards is refused.
# When XRAY_VERSION changes, copy the new ones from the release's .dgst files
# (apps/server/test/e2e.sh checks all three against the release).
XRAY_SHA256_64="70d9c5eaee8950b117c1a00ee118ae1e65d3bfd4217c7447a4b37b0cb9d7d34e"
XRAY_SHA256_ARM64="8285bb6947cd549abdee391ec022860bdf1230a410b4fc57bd2ecbedbe9c4bd6"
XRAY_SHA256_ARM32="e3cc6a228c80c19083cb5a4499d84c060bfa27f8273af22ef88a74ca0aa3cfe6"
# Where this tool downloads itself from (first install through a pipe, and "umbra update"): the
# website's copy. UMBRA_SELF_URL points it elsewhere (UMBRA_RAW, a folder laid out like the
# repository, still works too).
SELF_URL="${UMBRA_SELF_URL:-${UMBRA_RAW:+$UMBRA_RAW/apps/server/install.sh}}"
SELF_URL="${SELF_URL:-https://swiftakira.github.io/umbra/install.sh}"
# The file this tool runs from, if it runs from one. Decided here: inside functions bash names a
# script read from a pipe "main" (and "environment" under bash -c), which is no file of ours.
SELF_FILE=""
if [[ -n "${BASH_SOURCE[0]:-}" && "${BASH_SOURCE[0]}" == "$0" && -f "$0" ]]; then SELF_FILE="$(readlink -f "$0")"; fi

# Everything below can be overridden from the environment (mostly for testing)
PREFIX="${UMBRA_PREFIX:-}"
ETC="$PREFIX/usr/local/etc/umbra"
LIB="$PREFIX/usr/local/lib/umbra"
BIN="$PREFIX/usr/local/bin/umbra"
XRAY="$LIB/xray"
STATE="$ETC/server.env"
LOW_LATENCY=on
BOND=off
BOND_IN=""
BOND_OUT=""
BOND_UNIT="$PREFIX/etc/systemd/system/umbra-bond.service"
USERS="$ETC/users"
CONFIG="$ETC/config.json"
UNIT="$PREFIX/etc/systemd/system/umbra.service"
SYSCTL="$PREFIX/etc/sysctl.d/99-umbra.conf"
PORT="${UMBRA_PORT:-443}"
LISTEN="${UMBRA_LISTEN:-0.0.0.0}"
NO_SYSTEM="${UMBRA_NO_SYSTEM:-0}"        # 1 = don't touch apt/systemd/firewall (tests)
XHTTP_SOCKET="${UMBRA_XHTTP_SOCKET:-@umbra-xhttp}"
# Port hopping: Turbo also answers on this UDP range (redirected to $PORT), so blocking one
# port doesn't stop it. Off until `umbra hop on`, because the router has to forward the range too.
# The default is 256 ports: the most a FRITZ!Box forwards in one rule (most other routers take more).
HOP_PORTS="${UMBRA_HOP_PORTS:-}"
HOP_DEFAULT="20000-20255"
HOP_UNIT="$PREFIX/etc/systemd/system/umbra-hop.service"
# Fleet mode (Umbra Cloud servers): customers come from the account API instead of `umbra add`,
# and are added to and removed from the running Xray through its API on localhost.
FLEET_API="" FLEET_SERVER="" FLEET_SID=""
XRAY_API="${UMBRA_XRAY_API:-127.0.0.1:10085}"
FLEET_TOKEN="$ETC/fleet.token"
FLEET_USAGE="$ETC/fleet-usage.json"
FLEET_UNIT="$PREFIX/etc/systemd/system/umbra-fleet.service"
FLEET_TIMER="$PREFIX/etc/systemd/system/umbra-fleet.timer"
# Onboarding mode: the server only reaches these hosts (the account API, the checkout page,
# Paddle), on these ports. Its links go into the app, for signing up and getting fresh servers
# when nothing else gets through.
ONBOARDING_HOSTS="" ONBOARDING_PORTS="${UMBRA_ONBOARDING_PORTS:-443}"
# CDN relay (`umbra cdn on`): a fourth way in, VLESS + XHTTP + TLS on one of Cloudflare's HTTPS
# ports, reached through the CDN. CDN_HOST is the name links use (fleet servers leave it empty:
# the account API names them). The port only takes connections from the CDN's address ranges.
CDN_PORT="" CDN_PATH="" CDN_HOST=""
CDN_PORTS="2053 2083 2087 2096 8443"
CDN_UNIT="$PREFIX/etc/systemd/system/umbra-cdn.service"
# Cloudflare's ranges (www.cloudflare.com/ips), for when they can't be downloaded fresh
CF_RANGES_V4="173.245.48.0/20 103.21.244.0/22 103.22.200.0/22 103.31.4.0/22 141.101.64.0/18 108.162.192.0/18 190.93.240.0/20 188.114.96.0/20 197.234.240.0/22 198.41.128.0/17 162.158.0.0/15 104.16.0.0/13 104.24.0.0/14 172.64.0.0/13 131.0.72.0/22"
CF_RANGES_V6="2400:cb00::/32 2606:4700::/32 2803:f800::/32 2405:b500::/32 2405:8100::/32 2a06:98c0::/29 2c0f:f248::/32"

# REALITY "cover" websites: big, TLS 1.3 + HTTP/2, not behind Cloudflare/Fastly, and none that
# Xray warns about (risky_target: Apple, iCloud, Microsoft, .cn/.ru/.ir). The installer tries
# them in random order so not every Umbra server looks the same.
TARGETS=(
  www.samsung.com www.nvidia.com www.amd.com
  www.cisco.com www.oracle.com www.ibm.com
)

# ------------------------------------------------------------------ #
# output helpers                                                     #
# ------------------------------------------------------------------ #

if [[ -t 1 ]]; then
  B=$'\e[1m'; D=$'\e[2m'; R=$'\e[0m'; CLAY=$'\e[38;5;173m'; OK=$'\e[38;5;114m'; WARN=$'\e[38;5;179m'; ERR=$'\e[38;5;167m'
else
  B=""; D=""; R=""; CLAY=""; OK=""; WARN=""; ERR=""
fi

say()   { printf '%s\n' "$*"; }
step()  { printf '\n%s%s●%s %s%s%s\n' "$CLAY" "$B" "$R" "$B" "$*" "$R"; }
ok()    { printf '  %s✓%s %s\n' "$OK" "$R" "$*"; }
info()  { printf '  %s%s%s\n' "$D" "$*" "$R"; }
warn()  { printf '  %s!%s %s\n' "$WARN" "$R" "$*"; }
die()   { printf '\n%s✗ %s%s\n\n' "$ERR" "$*" "$R" >&2; exit 1; }

trap 'die "Something went wrong on line $LINENO. Run it again; it is safe to repeat. If it keeps failing, open an issue with the output above."' ERR

# First line of `xray version` ("Xray 26.11.9 (…)") → "26.11.9". awk reads all the output,
# so xray never gets SIGPIPE (with `head -1` it sometimes did, which tripped the ERR trap).
xray_version() { "$XRAY" version 2>/dev/null | awk 'NR == 1 { print $2 }'; }

# Read an answer from the keyboard even when the script itself arrives through a pipe
ask() {
  local prompt="$1" default="${2:-}" reply=""
  if [[ "${UMBRA_NONINTERACTIVE:-0}" != "1" && -r /dev/tty ]]; then
    printf '  %s%s%s %s[%s]%s ' "$B" "$prompt" "$R" "$D" "$default" "$R" > /dev/tty
    IFS= read -r reply < /dev/tty || true
  fi
  printf '%s' "${reply:-$default}"
}

confirm() {
  local a
  a="$(ask "$1 (y/n)" "${2:-n}")"
  [[ "$a" =~ ^[Yy] ]]
}

need_root() {
  [[ "$NO_SYSTEM" == "1" || "$EUID" -eq 0 ]] || die "Please run this with sudo, for example:  sudo umbra $*"
}

urlencode() {
  # Byte-wise, so names with accents, emoji or Chinese characters encode correctly
  local LC_ALL=C s="$1" out="" c hex i
  for ((i = 0; i < ${#s}; i++)); do
    c="${s:i:1}"
    case "$c" in
      [a-zA-Z0-9.~_-]) out+="$c" ;;
      *) printf -v hex '%02X' "'$c"; out+="%${hex: -2}" ;;
    esac
  done
  printf '%s' "$out"
}

# ------------------------------------------------------------------ #
# system                                                             #
# ------------------------------------------------------------------ #

detect_system() {
  [[ "$NO_SYSTEM" == "1" ]] && return 0
  [[ -r /etc/os-release ]] || die "Couldn't detect your Linux version. Umbra supports Ubuntu, Debian and Raspberry Pi OS."
  # shellcheck disable=SC1091
  . /etc/os-release
  case " ${ID:-} ${ID_LIKE:-} " in
    *" debian "* | *" ubuntu "*) ;;
    *) die "This installer supports Ubuntu, Debian and Raspberry Pi OS (found: ${PRETTY_NAME:-unknown})." ;;
  esac
  command -v systemctl >/dev/null || die "systemd is required."
  ok "${PRETTY_NAME:-Linux} on $(uname -m)"
}

xray_asset() {
  case "$(uname -m)" in
    x86_64 | amd64) echo "Xray-linux-64.zip" ;;
    aarch64 | arm64) echo "Xray-linux-arm64-v8a.zip" ;;
    armv7l | armv7*) echo "Xray-linux-arm32-v7a.zip" ;;
    *) die "Unsupported processor: $(uname -m)" ;;
  esac
}

install_packages() {
  [[ "$NO_SYSTEM" == "1" ]] && return 0
  info "Installing a few helpers (curl, unzip, openssl, qrencode)…"
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -qq >/dev/null
  apt-get install -y -qq curl unzip openssl qrencode ca-certificates iproute2 iputils-tracepath jq >/dev/null
  ok "System packages ready"
}

xray_sha256() {
  case "$1" in
    Xray-linux-64.zip) echo "$XRAY_SHA256_64" ;;
    Xray-linux-arm64-v8a.zip) echo "$XRAY_SHA256_ARM64" ;;
    Xray-linux-arm32-v7a.zip) echo "$XRAY_SHA256_ARM32" ;;
  esac
}

install_xray() {
  local asset tmp sum expected
  asset="$(xray_asset)"
  expected="$(xray_sha256 "$asset")"
  tmp="$(mktemp -d)"
  info "Downloading Xray $XRAY_VERSION ($asset)…"
  curl -fsSL --retry 3 -o "$tmp/xray.zip" "https://github.com/XTLS/Xray-core/releases/download/$XRAY_VERSION/$asset"
  sum="$(sha256sum "$tmp/xray.zip" | cut -d' ' -f1)"
  if [[ -z "$expected" || "$sum" != "$expected" ]]; then
    rm -rf "$tmp"
    die "The Xray download isn't the file this installer expects (SHA-256 differs). Nothing was installed. Try again later."
  fi
  mkdir -p "$LIB"
  unzip -o -q "$tmp/xray.zip" xray geoip.dat geosite.dat -d "$LIB"
  chmod 755 "$XRAY"
  rm -rf "$tmp"
  ok "Xray $(xray_version) installed (checksum verified)"
}

# The version a copy of this tool says it is (empty if it doesn't say)
tool_version() { sed -n "s/^UMBRA_VERSION=[\"']\{0,1\}\([0-9][0-9A-Za-z.-]*\)[\"']\{0,1\}\$/\1/p" "$1" | head -1; }
# Is version $1 older than version $2?
version_older() { [[ "$1" != "$2" && "$(printf '%s\n%s\n' "$1" "$2" | sort -V | head -1)" == "$1" ]]; }

# Downloads this tool to a file and only keeps it if it's whole and, with UMBRA_INSTALLER_SHA256
# set, exactly the expected file: from then on it runs as root.
fetch_self() {
  local to="$1" sum
  curl -fsSL --retry 3 -o "$to" "$SELF_URL"
  if [[ -n "${UMBRA_INSTALLER_SHA256:-}" ]]; then
    sum="$(sha256sum "$to" | cut -d' ' -f1)"
    if [[ "$sum" != "$UMBRA_INSTALLER_SHA256" ]]; then
      rm -f "$to"
      die "The downloaded Umbra tool isn't the expected one (SHA-256 differs). Nothing was changed."
    fi
  fi
  if [[ "$(head -c 2 "$to")" != "#!" ]] || ! bash -n "$to" 2>/dev/null; then
    rm -f "$to"
    die "The Umbra tool didn't download completely. Nothing was changed; try again."
  fi
}

install_self() {
  mkdir -p "$(dirname "$BIN")"
  if [[ -n "$SELF_FILE" && "$SELF_FILE" != "$(readlink -f "$BIN" 2>/dev/null || true)" ]]; then
    cp "$SELF_FILE" "$BIN"
  elif [[ -z "$SELF_FILE" ]]; then
    # Through a pipe (the website's install command): the website's copy, also over an older tool
    # left by an earlier install, so the tool goes with the Xray and config this run puts in place.
    # Never over a newer one.
    local v
    fetch_self "$BIN.new"
    v="$(tool_version "$BIN.new")"
    if [[ -f "$BIN" && -n "$v" ]] && version_older "$v" "$(tool_version "$BIN")"; then rm -f "$BIN.new"; else mv "$BIN.new" "$BIN"; fi
  fi
  chmod 755 "$BIN"
}

ensure_user() {
  [[ "$NO_SYSTEM" == "1" ]] && return 0
  id umbra >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin umbra
}

tune_network() {
  [[ "$NO_SYSTEM" == "1" ]] && return 0
  cat > "$SYSCTL" <<'EOF'
# Umbra: faster TCP (BBR) and bigger UDP buffers for Hysteria2/QUIC
net.core.default_qdisc = fq
net.ipv4.tcp_congestion_control = bbr
net.core.rmem_max = 16777216
net.core.wmem_max = 16777216
EOF
  sysctl --system >/dev/null 2>&1 || true
  ok "Network tuned (BBR, larger UDP buffers)"
}

open_firewall() {
  [[ "$NO_SYSTEM" == "1" ]] && return 0
  if command -v ufw >/dev/null && ufw status 2>/dev/null | grep -q "Status: active"; then
    ufw allow "$PORT/tcp" >/dev/null && ufw allow "$PORT/udp" >/dev/null
    ok "Firewall (ufw): opened port $PORT for TCP and UDP"
  elif command -v firewall-cmd >/dev/null && firewall-cmd --state >/dev/null 2>&1; then
    firewall-cmd --permanent --add-port="$PORT/tcp" >/dev/null && firewall-cmd --permanent --add-port="$PORT/udp" >/dev/null
    firewall-cmd --reload >/dev/null
    ok "Firewall (firewalld): opened port $PORT for TCP and UDP"
  else
    info "No local firewall active, nothing to open"
  fi
}

check_port_free() {
  [[ "$NO_SYSTEM" == "1" ]] && return 0
  local who
  who="$(ss -H -ltnp "sport = :$PORT" 2>/dev/null | grep -v '"xray"' || true)"
  if [[ -n "$who" ]]; then
    die "Port $PORT is already used by another program:
    $who
  Stop that program (often a web server like nginx or apache) or run the installer with UMBRA_PORT=8443."
  fi
}

write_service() {
  [[ "$NO_SYSTEM" == "1" ]] && return 0
  cat > "$UNIT" <<EOF
[Unit]
Description=Umbra VPN server (Xray-core)
Documentation=https://swiftakira.github.io/umbra/
After=network-online.target
Wants=network-online.target

[Service]
User=umbra
Group=umbra
AmbientCapabilities=CAP_NET_BIND_SERVICE
CapabilityBoundingSet=CAP_NET_BIND_SERVICE
NoNewPrivileges=true
ProtectSystem=full
ProtectHome=true
PrivateTmp=true
Environment=XRAY_LOCATION_ASSET=$LIB
ExecStart=$XRAY run -c $CONFIG
Restart=on-failure
RestartSec=3
LimitNOFILE=1048576

[Install]
WantedBy=multi-user.target
EOF
  systemctl daemon-reload
  systemctl enable umbra >/dev/null 2>&1
}

# ------------------------------------------------------------------ #
# port hopping                                                       #
# ------------------------------------------------------------------ #

# A range like 20000-20255: unprivileged ports, not overlapping the main port
valid_hop_range() {
  [[ "$1" =~ ^([0-9]{4,5})-([0-9]{4,5})$ ]] || return 1
  local a="${BASH_REMATCH[1]}" b="${BASH_REMATCH[2]}"
  ((a >= 1024 && b <= 65535 && a < b && (PORT < a || PORT > b)))
}

# Firewall rules that send the whole range to Turbo's port. Tagged "umbra-hop" so they can be
# found and removed again whatever range they were made for.
hop_rules_clear() {
  local ipt rule args
  for ipt in iptables ip6tables; do
    command -v "$ipt" >/dev/null || continue
    while read -r rule; do
      [[ -n "$rule" ]] || continue
      read -ra args <<<"${rule/#-A /-D }"
      "$ipt" -t nat "${args[@]}" 2>/dev/null || true
    done < <("$ipt" -t nat -S PREROUTING 2>/dev/null | grep -- '--comment umbra-hop' || true)
  done
}

hop_rules_apply() {
  [[ -n "$HOP_PORTS" ]] || return 0
  local spec=(PREROUTING -p udp --dport "${HOP_PORTS/-/:}" -m comment --comment umbra-hop -j REDIRECT --to-ports "$PORT")
  iptables -t nat -A "${spec[@]}"
  # IPv6 too where the kernel supports NAT for it; links normally use IPv4
  if command -v ip6tables >/dev/null; then ip6tables -t nat -A "${spec[@]}" 2>/dev/null || true; fi
}

hop_rules_present() {
  iptables -t nat -S PREROUTING 2>/dev/null | grep -q -- "--dport ${HOP_PORTS/-/:} .*--comment umbra-hop"
}

# A small service puts the rules back after every reboot
hop_enable() {
  [[ "$NO_SYSTEM" == "1" || -z "$HOP_PORTS" ]] && return 0
  if ! command -v iptables >/dev/null; then
    info "Installing iptables…"
    DEBIAN_FRONTEND=noninteractive apt-get install -y -qq iptables >/dev/null
  fi
  cat > "$HOP_UNIT" <<EOF
[Unit]
Description=Umbra port hopping (UDP $HOP_PORTS to $PORT)
Documentation=https://swiftakira.github.io/umbra/
After=network.target
Before=umbra.service

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=$BIN _hop up
ExecStop=$BIN _hop down

[Install]
WantedBy=multi-user.target
EOF
  systemctl daemon-reload
  systemctl enable umbra-hop >/dev/null 2>&1
  if ! systemctl restart umbra-hop || ! hop_rules_present; then
    journalctl -u umbra-hop -n 10 --no-pager || true
    die "Couldn't set up port hopping (see above). Turn it off again with: sudo umbra hop off"
  fi
}

hop_disable() {
  [[ "$NO_SYSTEM" == "1" ]] && return 0
  systemctl disable --now umbra-hop >/dev/null 2>&1 || true
  rm -f "$HOP_UNIT"
  systemctl daemon-reload
  hop_rules_clear
}

# What the router (or cloud firewall) needs for hopping to work
hop_hint() {
  local lan pub
  lan="$(lan_ip || true)"
  pub="$(public_ip || true)"
  say ""
  if [[ -n "$lan" && "$lan" != "$pub" ]]; then
    warn "${B}One more rule on your router:${R} forward ${B}UDP $HOP_PORTS${R} to ${B}$lan${R} (the same ports on the inside)"
    say "      ${D}On a cloud server instead? Allow UDP $HOP_PORTS in your provider's firewall.${R}"
  else
    info "If your provider has a firewall in its dashboard, allow UDP $HOP_PORTS there."
  fi
  info "Until that's done the app just won't use Turbo Hop; everything else keeps working."
}

cmd_hop() {
  need_root hop
  load_state
  case "${1:-status}" in
    on)
      local range="${2:-${HOP_PORTS:-$HOP_DEFAULT}}"
      valid_hop_range "$range" || die "Use a range like $HOP_DEFAULT (ports 1024 to 65535, not including $PORT)."
      HOP_PORTS="$range"
      save_state
      fix_permissions
      hop_enable
      ok "Port hopping is on: Turbo now also answers on UDP $HOP_PORTS"
      hop_hint
      cmd_share me
      # The app takes a link it already has (same server, protocol and password) for a copy, and
      # Turbo Hop only differs from Turbo by its port range
      info "Already have this server in the app? Remove it there first, then paste all its links: otherwise the app skips Turbo Hop as a copy of Turbo."
      if [[ "$(grep -cv '^\s*$' "$USERS")" -gt 1 ]]; then
        info "Other devices get the new Turbo Hop link with: sudo umbra share <device>"
      fi
      ;;
    off)
      hop_disable
      HOP_PORTS=""
      save_state
      fix_permissions
      ok "Port hopping is off. In the app, you can remove the Turbo Hop server."
      ;;
    status)
      if [[ -n "$HOP_PORTS" ]]; then
        ok "Port hopping is on: UDP $HOP_PORTS → $PORT"
      else
        info "Port hopping is off. Turn it on with: sudo umbra hop on"
      fi
      ;;
    _up) hop_rules_clear; hop_rules_apply ;;
    _down) hop_rules_clear ;;
    *) die "Usage: sudo umbra hop on [range] | off | status" ;;
  esac
}

restart_service() {
  [[ "$NO_SYSTEM" == "1" ]] && return 0
  systemctl restart umbra
  sleep 1.5
  systemctl is-active --quiet umbra || {
    journalctl -u umbra -n 20 --no-pager || true
    die "The Umbra service didn't start. The log above usually says why."
  }
  # Customers added through the API only live in memory: put them back right away
  if [[ -n "$FLEET_API" ]]; then fleet_sync >/dev/null || warn "Couldn't sync fleet users yet; the timer will retry"; fi
  return 0
}

fix_permissions() {
  [[ "$NO_SYSTEM" == "1" ]] && return 0
  local f
  chown -R root:umbra "$ETC"
  chmod 750 "$ETC"
  chmod 640 "$CONFIG" "$ETC/hy2.key" "$ETC/hy2.crt"
  # The relay's certificate too: openssl writes a key for its owner only, and Xray runs as "umbra"
  for f in "$ETC/cdn.key" "$ETC/cdn.crt"; do [[ -f "$f" ]] && chmod 640 "$f"; done
  chmod 600 "$STATE" "$USERS"
  for f in "$FLEET_TOKEN" "$FLEET_USAGE"; do [[ -f "$f" ]] && chmod 600 "$f"; done
  return 0
}

# ------------------------------------------------------------------ #
# secrets & state                                                    #
# ------------------------------------------------------------------ #

load_state() {
  [[ -f "$STATE" ]] || die "Umbra isn't installed yet. Install it with:
  curl -fsSL $SELF_URL | sudo bash"
  # shellcheck disable=SC1090
  . "$STATE"
}

save_state() {
  # The values sit between single quotes and are read back by the shell (as root): none of
  # them may hold a quote or a line break
  local v
  for v in BOND BOND_IN BOND_OUT LOW_LATENCY SERVER_NAME ADDRESS PORT TARGET PRIVATE_KEY PUBLIC_KEY XHTTP_PATH HY2_OBFS HY2_PIN HOP_PORTS FLEET_API \
    FLEET_SERVER FLEET_SID XRAY_API ONBOARDING_HOSTS ONBOARDING_PORTS CDN_PORT CDN_PATH CDN_HOST; do
    if [[ "${!v}" == *"'"* || "${!v}" == *$'\n'* ]]; then die "$v can't contain a quote or a line break."; fi
  done
  mkdir -p "$ETC"
  umask 077
  cat > "$STATE" <<EOF
# Umbra server state, keep this file private.
LOW_LATENCY='$LOW_LATENCY'
BOND='$BOND'
BOND_IN='$BOND_IN'
BOND_OUT='$BOND_OUT'
SERVER_NAME='$SERVER_NAME'
ADDRESS='$ADDRESS'
PORT='$PORT'
TARGET='$TARGET'
PRIVATE_KEY='$PRIVATE_KEY'
PUBLIC_KEY='$PUBLIC_KEY'
XHTTP_PATH='$XHTTP_PATH'
HY2_OBFS='$HY2_OBFS'
HY2_PIN='$HY2_PIN'
HOP_PORTS='$HOP_PORTS'
FLEET_API='$FLEET_API'
FLEET_SERVER='$FLEET_SERVER'
FLEET_SID='$FLEET_SID'
XRAY_API='$XRAY_API'
ONBOARDING_HOSTS='$ONBOARDING_HOSTS'
ONBOARDING_PORTS='$ONBOARDING_PORTS'
CDN_PORT='$CDN_PORT'
CDN_PATH='$CDN_PATH'
CDN_HOST='$CDN_HOST'
EOF
  umask 022
}

# True for an IPv4 address the internet can reach: not private, shared (CGNAT), loopback,
# link-local or reserved
public_ipv4() {
  [[ "$1" =~ ^([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})$ ]] || return 1
  local a=$((10#${BASH_REMATCH[1]})) b=$((10#${BASH_REMATCH[2]})) c=$((10#${BASH_REMATCH[3]})) d=$((10#${BASH_REMATCH[4]}))
  ((a <= 255 && b <= 255 && c <= 255 && d <= 255)) || return 1
  if ((a == 0 || a == 10 || a == 127 || a >= 224)) || ((a == 100 && b >= 64 && b <= 127)) || ((a == 169 && b == 254)) ||
    ((a == 172 && b >= 16 && b <= 31)) || ((a == 192 && b == 168)) || ((a == 198 && (b == 18 || b == 19))); then
    return 1
  fi
  return 0
}

public_ip() {
  local ip="" u
  # A server with its public address on its own network card (most cloud servers) doesn't
  # have to take anyone's word for it
  ip="$(lan_ip 2>/dev/null || true)"
  if public_ipv4 "$ip"; then printf '%s' "$ip"; return 0; fi
  for u in https://api.ipify.org https://ipv4.icanhazip.com https://ifconfig.me/ip; do
    ip="$(curl -4 -fsS -m 6 "$u" 2>/dev/null | tr -d '[:space:]')" || true
    if public_ipv4 "$ip"; then printf '%s' "$ip"; return 0; fi
  done
  return 1
}

# CGNAT puts a shared 100.64.0.0/10 address between your router and the internet. A public-IP
# lookup never shows it (it returns the provider's shared address), but the first few hops of a
# trace do. Prints the CGNAT hop if there is one; returns 2 if no trace tool is installed.
cgnat_hop() {
  local out
  if command -v tracepath >/dev/null; then
    out="$(timeout 15 tracepath -n -m 5 1.1.1.1 2>/dev/null || true)"
  elif command -v traceroute >/dev/null; then
    out="$(timeout 15 traceroute -n -m 5 -q 1 -w 1 1.1.1.1 2>/dev/null || true)"
  else
    return 2
  fi
  grep -Eo '(^|[^0-9.])100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\.[0-9]{1,3}\.[0-9]{1,3}' <<<"$out" |
    grep -Eo '100\.[0-9.]+' | head -1 || true
}

lan_ip() {
  ip -4 route get 1.1.1.1 2>/dev/null | awk '{for (i=1;i<=NF;i++) if ($i=="src") { print $(i+1); exit }}'
}

# Cover websites that Xray itself warns make a block more likely (since Xray 26.7: Apple, iCloud
# and Microsoft names, and .cn/.ru/.ir ones; infra/conf/transport_security.go)
risky_target() {
  local t="${1,,}"
  [[ "$t" == *.cn || "$t" == *.ru || "$t" == *.ir || "$t" == *apple* || "$t" == *icloud* || "$t" == *microsoft* ]]
}

# Can this site cover for REALITY from here? Handshake with SNI succeeds, TLS 1.3, and HTTP/2
target_ok() {
  local out
  out="$(timeout 10 "$XRAY" tls ping "$1" 2>/dev/null || true)"
  sed -n '/Pinging with SNI/,$p' <<<"$out" | grep -q "Handshake succeeded" &&
    sed -n '/Pinging with SNI/,$p' <<<"$out" | grep -q "TLS 1.3" &&
    [[ "$(curl -sI --http2 -m 8 -o /dev/null -w '%{http_version}' "https://$1" 2>/dev/null || true)" == "2" ]]
}

# A working cover website from the list, in random order; $1 = one to leave out. Prints nothing
# when none works.
first_working_target() {
  local d
  while read -r d; do
    [[ "$d" == "${1:-}" ]] && continue
    if target_ok "$d"; then
      printf '%s' "$d"
      return
    fi
  done < <(printf '%s\n' "${TARGETS[@]}" | shuf)
}

pick_target() {
  if [[ -n "${UMBRA_TARGET:-}" ]]; then printf '%s' "$UMBRA_TARGET"; return; fi
  local d
  d="$(first_working_target)"
  printf '%s' "${d:-${TARGETS[0]}}"
}

# Turbo's certificate, named after the cover website; $1 = where (default $ETC/hy2: .key and .crt)
make_hy2_cert() {
  local out="${1:-$ETC/hy2}"
  openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -days 3650 -nodes \
    -subj "/CN=$TARGET" -addext "subjectAltName=DNS:$TARGET" \
    -keyout "$out.key" -out "$out.crt" >/dev/null 2>&1
  HY2_PIN="$(openssl x509 -in "$out.crt" -noout -fingerprint -sha256 | cut -d= -f2 | tr -d ':' | tr 'A-F' 'a-f')"
}

generate_state() {
  local keys
  keys="$("$XRAY" x25519)"
  PRIVATE_KEY="$(awk -F': ' '/PrivateKey/ {print $2}' <<<"$keys")"
  PUBLIC_KEY="$(awk -F': ' '/Password|PublicKey/ {print $2; exit}' <<<"$keys")"
  [[ -n "$PRIVATE_KEY" && -n "$PUBLIC_KEY" ]] || die "Couldn't create the encryption keys."
  XHTTP_PATH="/$(openssl rand -hex 4)"
  HY2_OBFS="$(openssl rand -hex 16)"
  info "Choosing a cover website (this takes a few seconds)…"
  TARGET="$(pick_target)"
  ok "Your traffic will look like a visit to ${B}$TARGET${R}"
  make_hy2_cert
}

valid_name() { [[ "$1" =~ ^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$ ]]; }

# An address apps can connect to: an IPv4 or IPv6 address, or a host name
valid_address() {
  [[ "$1" =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]] && return 0
  [[ "$1" == *:* && "$1" =~ ^[0-9A-Fa-f:]{2,39}$ ]] && return 0
  [[ "$1" != \** ]] && valid_host "$1"
}

# The account API's address: https, or plain http only on this machine itself (tests)
valid_api_url() {
  [[ "$1" =~ ^https://[A-Za-z0-9.-]+(:[0-9]{1,5})?(/[A-Za-z0-9._~/-]*)?$ ]] && return 0
  [[ "$1" =~ ^http://(127\.0\.0\.1|localhost)(:[0-9]{1,5})?(/[A-Za-z0-9._~/-]*)?$ ]]
}

# curl with a bearer token, handed over through a pipe: on the command line, every local user
# (and anything that broke out of Xray) could read it from the list of running programs
curl_auth() {
  local token="$1"
  shift
  curl -H @<(printf 'Authorization: Bearer %s\n' "$token") "$@"
}

user_exists() { [[ -f "$USERS" ]] && awk -v n="$1" '$1 == n {f=1} END {exit !f}' "$USERS"; }

add_user_record() {
  local name="$1"
  valid_name "$name" || die "Names can use letters, numbers, - and _ (max 32), e.g. phone or alice-laptop"
  user_exists "$name" && die "There's already a device called \"$name\". Pick another name."
  umask 077
  printf '%s %s %s %s\n' "$name" "$("$XRAY" uuid)" "$(openssl rand -hex 8)" "$(openssl rand -hex 16)" >> "$USERS"
  umask 022
}

# ------------------------------------------------------------------ #
# config                                                             #
# ------------------------------------------------------------------ #

render_config() {
  local queue=""
  if queue_enabled; then
    # Linux IPPROTO_TCP (6), TCP_NOTSENT_LOWAT (25), inherited by accepted sockets.
    queue='"sockopt":{"customSockopt":[{"system":"linux","network":"tcp","level":"6","opt":"25","type":"int","value":"65536"}]},'
  fi
  local vless="" xhttp="" hy2="" sids="" name uuid sid pass sep=""
  while read -r name uuid sid pass; do
    [[ -z "${name:-}" || "$name" == \#* ]] && continue
    vless+="$sep{\"id\": \"$uuid\", \"flow\": \"xtls-rprx-vision\", \"email\": \"$name\"}"
    xhttp+="$sep{\"id\": \"$uuid\", \"email\": \"$name\"}"
    hy2+="$sep{\"auth\": \"$pass\", \"email\": \"$name\"}"
    sids+="$sep\"$sid\""
    sep=", "
  done < "$USERS"

  # Fleet mode: the API on localhost (to add and remove customers live) and per-user traffic
  # counters (for the data limits). Customers all use the fleet's own REALITY short id.
  local fleet_api="" fleet_stats=""
  if [[ -n "$FLEET_API" ]]; then
    # Xray's API takes no password: it must only ever listen on this machine itself
    [[ "$XRAY_API" =~ ^127\.[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}:[0-9]{1,5}$ ]] || die "UMBRA_XRAY_API must be an address on this machine, like 127.0.0.1:10085."
    [[ -n "$FLEET_SID" ]] && sids+="$sep\"$FLEET_SID\""
    fleet_api="\"api\": { \"tag\": \"api\", \"listen\": \"$XRAY_API\", \"services\": [\"HandlerService\", \"StatsService\"] },
  \"stats\": {},"
    fleet_stats=", \"statsUserUplink\": true, \"statsUserDownlink\": true"
  fi

  # Checked once more where a connection is actually made. The routing rules below look a name
  # up at one moment and the connection looks it up again a moment later, so a name can show a
  # public address first and this server's own (or the cloud's metadata service) second; and
  # one UDP session can send to many addresses, of which routing only sees the first. Xray
  # refuses private addresses there by itself; said out loud here so it stays that way.
  local final_rules='{ "action": "block", "ip": ["geoip:private", "geoip:cn"] }'

  # Onboarding mode: route by the name being visited AND connect to that name (routeOnly false),
  # so a made-up name on a connection to some other address can't get through; allow only the
  # listed hosts and ports (plus the public DoH resolvers apps use), block everything else.
  #   - No UDP at all: after one datagram to an allowed address, the same UDP session could
  #     send to any other address. Sign-up, checkout and DoH all work over TCP.
  #   - A name that isn't on the list is refused as a name, whatever address it points at (a
  #     resolver's, say). The apps' own DoH goes to the bare address, with no name. The last
  #     rule already had that effect; its own rule keeps it so if the rules around it change.
  local route_only=true onboarding_rules="" h doms="" dsep=""
  local -a ob_hosts=()
  if [[ -n "$ONBOARDING_HOSTS" ]]; then
    route_only=false
    read -ra ob_hosts <<<"$ONBOARDING_HOSTS" # an array, so "*.paddle.com" is never a file pattern
    for h in "${ob_hosts[@]}"; do
      if [[ "$h" == \*.* ]]; then doms+="$dsep\"domain:${h#\*.}\""; else doms+="$dsep\"full:$h\""; fi
      dsep=", "
    done
    onboarding_rules=",
      { \"network\": \"udp\", \"outboundTag\": \"block\" },
      { \"domain\": [$doms], \"port\": \"$ONBOARDING_PORTS\", \"network\": \"tcp\", \"outboundTag\": \"direct\" },
      { \"domain\": [\"regexp:.\"], \"outboundTag\": \"block\" },
      { \"ip\": [\"1.1.1.1\", \"1.0.0.1\", \"8.8.8.8\", \"8.8.4.4\"], \"port\": \"443\", \"network\": \"tcp\", \"outboundTag\": \"direct\" },
      { \"network\": \"tcp,udp\", \"outboundTag\": \"block\" }"
    final_rules+=', { "action": "block", "network": "udp" }'
  fi

  # The CDN relay: XHTTP behind the CDN's TLS (the CDN connects with TLS too, to a certificate
  # of our own; Cloudflare's "Full" mode takes any). The server takes every XHTTP mode.
  local relay=""
  if [[ -n "$CDN_PORT" ]]; then
    relay=",
    {
      \"tag\": \"cdn\",
      \"listen\": \"$LISTEN\",
      \"port\": $CDN_PORT,
      \"protocol\": \"vless\",
      \"settings\": { \"clients\": [$xhttp], \"decryption\": \"none\" },
      \"streamSettings\": {
        \"network\": \"xhttp\",
        \"security\": \"tls\",
        \"tlsSettings\": {
          \"alpn\": [\"h2\", \"http/1.1\"],
          \"certificates\": [{ \"certificateFile\": \"$ETC/cdn.crt\", \"keyFile\": \"$ETC/cdn.key\" }]
        },
        \"xhttpSettings\": { \"path\": \"$CDN_PATH\", \"mode\": \"auto\" }
      },
      \"sniffing\": { \"enabled\": true, \"destOverride\": [\"http\", \"tls\", \"quic\"], \"routeOnly\": $route_only }
    }"
  fi

  local bond_in="" bond_out="" bond_rule=""
  if [[ "$BOND" == on ]]; then
    [[ -z "$FLEET_API$ONBOARDING_HOSTS" ]] || die "Disable bonding before enabling managed modes."
    bond_in="$(cat <<EOF
    { "tag":"bond-egress", "listen":"127.0.0.1", "port":48572, "protocol":"vless",
      "settings":{"clients":[{"id":"$BOND_OUT"}],"decryption":"none"},
      "sniffing":{"enabled":true,"destOverride":["http","tls","quic"],"routeOnly":true} },
EOF
)"
    bond_out="$(cat <<EOF
    { "tag":"bond", "protocol":"vless",
      "settings":{"address":"127.0.0.1","port":48571,"id":"$BOND_IN","encryption":"none"} },
EOF
)"
    bond_rule='{ "inboundTag":["stealth-http"], "network":"tcp", "ip":["127.0.0.1/32"], "port":48571, "outboundTag":"bond" },'
  fi
  cat > "$ETC/config.next.json" <<EOF
{
  "log": { "loglevel": "warning", "access": "none" },
  $fleet_api
  "inbounds": [
    $bond_in
    {
      "tag": "stealth",
      "listen": "$LISTEN",
      "port": $PORT,
      "protocol": "vless",
      "settings": {
        "clients": [$vless],
        "decryption": "none",
        "fallbacks": [{ "dest": "$XHTTP_SOCKET" }]
      },
      "streamSettings": {
        "network": "raw",
        $queue
        "security": "reality",
        "realitySettings": {
          "target": "${UMBRA_TARGET_ADDR:-$TARGET:443}",
          "serverNames": ["$TARGET"],
          "privateKey": "$PRIVATE_KEY",
          "shortIds": [$sids]
        }
      },
      "sniffing": { "enabled": true, "destOverride": ["http", "tls", "quic"], "routeOnly": $route_only }
    },
    {
      "tag": "stealth-http",
      "listen": "$XHTTP_SOCKET",
      "protocol": "vless",
      "settings": { "clients": [$xhttp], "decryption": "none" },
      "streamSettings": { "network": "xhttp", "xhttpSettings": { "path": "$XHTTP_PATH", "mode": "auto" } },
      "sniffing": { "enabled": true, "destOverride": ["http", "tls", "quic"], "routeOnly": $route_only }
    },
    {
      "tag": "turbo",
      "listen": "$LISTEN",
      "port": $PORT,
      "protocol": "hysteria",
      "settings": { "version": 2, "clients": [$hy2] },
      "streamSettings": {
        "network": "hysteria",
        "security": "tls",
        "tlsSettings": {
          "alpn": ["h3"],
          "certificates": [{ "certificateFile": "$ETC/hy2.crt", "keyFile": "$ETC/hy2.key" }]
        },
        "hysteriaSettings": { "version": 2 },
        "finalmask": { "udp": [{ "type": "salamander", "settings": { "password": "$HY2_OBFS" } }] }
      },
      "sniffing": { "enabled": true, "destOverride": ["http", "tls", "quic"], "routeOnly": $route_only }
    }$relay
  ],
  "outbounds": [
    { "tag": "direct", "protocol": "freedom", "settings": { "finalRules": [$final_rules] }, "streamSettings": { "sockopt": { "domainStrategy": "UseIPv4v6" } } },
    $bond_out
    { "tag": "block", "protocol": "blackhole", "settings": {} }
  ],
  "routing": {
    "domainStrategy": "IPIfNonMatch",
    "rules": [
      $bond_rule
      { "ip": ["geoip:private"], "outboundTag": "block" },
      { "ip": ["geoip:cn"], "outboundTag": "block" },
      { "protocol": ["bittorrent"], "outboundTag": "block" }$onboarding_rules
    ]
  },
  "policy": {
    "levels": { "0": { "handshake": 4, "connIdle": 300$fleet_stats } }
  }
}
EOF
  if ! XRAY_LOCATION_ASSET="$LIB" "$XRAY" run -test -c "$ETC/config.next.json" >/dev/null 2>&1; then
    XRAY_LOCATION_ASSET="$LIB" "$XRAY" run -test -c "$ETC/config.next.json" || true
    die "The generated server config was rejected by Xray (see above)."
  fi
  mv "$ETC/config.next.json" "$CONFIG"
}

# ------------------------------------------------------------------ #
# sharing                                                            #
# ------------------------------------------------------------------ #

links_for() {
  local want="$1" name uuid sid pass host label
  host="$ADDRESS"
  [[ "$host" == *:* ]] && host="[$host]"
  while read -r name uuid sid pass; do
    [[ "$name" == "$want" ]] || continue
    label="$SERVER_NAME"
    [[ "$name" != "me" ]] && label="$SERVER_NAME ($name)"
    printf 'vless://%s@%s:%s?type=tcp&security=reality&encryption=none&flow=xtls-rprx-vision&sni=%s&fp=chrome&pbk=%s&sid=%s&spx=%%2F#%s\n' \
      "$uuid" "$host" "$PORT" "$TARGET" "$PUBLIC_KEY" "$sid" "$(urlencode "$label · Stealth")"
    printf 'vless://%s@%s:%s?type=xhttp&security=reality&encryption=none&path=%s&mode=auto&sni=%s&fp=chrome&pbk=%s&sid=%s#%s\n' \
      "$uuid" "$host" "$PORT" "$(urlencode "$XHTTP_PATH")" "$TARGET" "$PUBLIC_KEY" "$sid" "$(urlencode "$label · Stealth+")"
    printf 'hysteria2://%s@%s:%s/?sni=%s&obfs=salamander&obfs-password=%s&insecure=1&pinSHA256=%s#%s\n' \
      "$pass" "$host" "$PORT" "$TARGET" "$HY2_OBFS" "$HY2_PIN" "$(urlencode "$label · Turbo")"
    # Same server, hopping across the port range (mport is the usual name for it in links)
    [[ -n "${HOP_PORTS:-}" ]] &&
      printf 'hysteria2://%s@%s:%s/?sni=%s&obfs=salamander&obfs-password=%s&insecure=1&pinSHA256=%s&mport=%s#%s\n' \
        "$pass" "$host" "$PORT" "$TARGET" "$HY2_OBFS" "$HY2_PIN" "$HOP_PORTS" "$(urlencode "$label · Turbo Hop")"
    # Through the CDN: its name, its certificate, packet-up (what every CDN passes through)
    [[ -n "${CDN_HOST:-}" && -n "${CDN_PORT:-}" ]] &&
      printf 'vless://%s@%s:%s?type=xhttp&security=tls&encryption=none&path=%s&host=%s&mode=packet-up&sni=%s&fp=chrome&alpn=h2%%2Chttp%%2F1.1#%s\n' \
        "$uuid" "$CDN_HOST" "$CDN_PORT" "$(urlencode "$CDN_PATH")" "$CDN_HOST" "$CDN_HOST" "$(urlencode "$label · Relay")"
    return 0
  done < "$USERS"
  return 1
}

cmd_share() {
  need_root share
  load_state
  local name="${1:-me}" links
  links="$(links_for "$name")" || die "No device called \"$name\". See them all with: sudo umbra list"
  mkdir -p "$ETC/links"
  ( umask 077; printf '%s\n' "$links" > "$ETC/links/$name.txt" )

  say ""
  say "  ${B}Connection for \"$name\"${R}"
  say "  ${D}Open the Umbra app → Add your server → Paste from clipboard. Copy ALL the lines below, in one go;${R}"
  say "  ${D}the app uses whichever works best and switches automatically if one gets blocked.${R}"
  say ""
  printf '%s\n' "$links" | sed 's/^/    /'
  say ""
  if command -v qrencode >/dev/null; then
    say "  ${D}…or scan this with your phone's camera, then share the text to Umbra:${R}"
    printf '%s' "$links" | qrencode -t ansiutf8 -m 2 | sed 's/^/  /'
  fi
  say "  ${D}Saved to $ETC/links/$name.txt. Treat these links like a password.${R}"
  say ""
}

# ------------------------------------------------------------------ #
# commands                                                           #
# ------------------------------------------------------------------ #

banner() {
  say ""
  say "  ${CLAY}${B}◐ umbra${R}  ${D}server installer $UMBRA_VERSION${R}"
  say "  ${D}Your own private VPN server. Takes about two minutes.${R}"
}

cmd_install() {
  need_root install
  banner

  step "1/6  Checking this computer"
  detect_system
  check_port_free

  step "2/6  Installing"
  install_packages
  install_xray
  install_self
  ensure_user

  step "3/6  Creating your keys"
  mkdir -p "$ETC"
  if [[ -f "$STATE" ]]; then
    # shellcheck disable=SC1090
    . "$STATE"
    ok "Keeping your existing keys and devices"
  else
    SERVER_NAME="$(ask "Give this server a name (shown in the app)" "${UMBRA_NAME:-Home}")"
    SERVER_NAME="${SERVER_NAME//\'/}"
    generate_state
    add_user_record "me"
    ok "Keys created"
  fi

  step "4/6  Finding your address"
  if [[ -z "${ADDRESS:-}" ]]; then
    local ip=""
    ip="${UMBRA_ADDRESS:-$(public_ip || true)}"
    [[ -n "$ip" ]] && info "Your public IP address is $ip"
    say "  ${D}If you have a domain name for this server (e.g. home.example.com), enter it."
    say "  Otherwise just press Enter to use the IP address.${R}"
    ADDRESS="$(ask "Address" "$ip")"
    [[ -n "$ADDRESS" ]] || die "Couldn't detect your public IP. Run again with UMBRA_ADDRESS=your.ip.or.domain"
    valid_address "$ADDRESS" || die "\"$ADDRESS\" isn't an IP address or a domain name (like 203.0.113.7 or home.example.com)."
  fi
  ok "Apps will connect to $ADDRESS:$PORT"
  [[ -n "${UMBRA_HOP_PORTS:-}" ]] && HOP_PORTS="$UMBRA_HOP_PORTS"
  if [[ -n "$HOP_PORTS" ]] && ! valid_hop_range "$HOP_PORTS"; then
    die "UMBRA_HOP_PORTS should be a range like $HOP_DEFAULT (ports 1024 to 65535, not including $PORT)."
  fi
  save_state

  step "5/6  Starting the VPN service"
  render_config
  fix_permissions
  write_service
  tune_network
  open_firewall
  restart_service
  hop_enable
  ok "Umbra is running and starts automatically after a reboot"
  [[ -n "$HOP_PORTS" ]] && ok "Port hopping is on: Turbo also answers on UDP $HOP_PORTS"

  step "6/6  Done"
  home_network_hint
  [[ -n "$HOP_PORTS" ]] && hop_hint
  cmd_share me
  say "  ${B}Useful commands${R}"
  say "    sudo umbra share         show this link and QR code again"
  say "    sudo umbra add phone2    make a link for another device or a friend"
  say "    sudo umbra doctor        check that everything is reachable"
  say "    sudo umbra help          everything else"
  say ""
}

home_network_hint() {
  local lan pub
  lan="$(lan_ip || true)"
  pub="$(public_ip || true)"
  if [[ -n "$lan" && "$lan" != "$pub" ]]; then
    say ""
    warn "${B}This computer is behind a router.${R} One more step on your router:"
    say "      forward ${B}TCP $PORT${R} and ${B}UDP $PORT${R} to ${B}$lan${R}"
    say "      ${D}(Router settings → \"Port forwarding\" / \"Virtual server\". The guide has pictures:"
    say "      https://swiftakira.github.io/umbra/setup/#s4)${R}"
    say "      ${D}On a cloud server instead? Open TCP $PORT and UDP $PORT in your provider's firewall.${R}"
  fi
}

cmd_add() {
  need_root add
  load_state
  [[ -n "${1:-}" ]] || die "Give the new device a name, e.g.:  sudo umbra add phone"
  add_user_record "$1"
  render_config
  fix_permissions
  restart_service
  ok "Added \"$1\""
  cmd_share "$1"
}

cmd_remove() {
  need_root remove
  load_state
  local name="${1:-}"
  [[ -n "$name" ]] || die "Which device? e.g.:  sudo umbra remove phone"
  user_exists "$name" || die "No device called \"$name\"."
  [[ "$(grep -cv '^\s*$' "$USERS")" -gt 1 ]] || die "That's the last device. Add another one first."
  awk -v n="$name" '$1 != n' "$USERS" > "$USERS.tmp" && mv "$USERS.tmp" "$USERS"
  rm -f "$ETC/links/$name.txt"
  render_config
  fix_permissions
  restart_service
  ok "Removed \"$name\". Its links stop working right away."
}

cmd_list() {
  need_root list
  load_state
  say ""
  say "  ${B}Devices on $SERVER_NAME${R}"
  awk '{print "    • " $1}' "$USERS"
  say ""
}

cmd_status() {
  need_root status
  load_state
  say ""
  if [[ "$NO_SYSTEM" != "1" ]] && systemctl is-active --quiet umbra; then
    say "  ${OK}●${R} ${B}Umbra is running${R}  ${D}since $(systemctl show umbra -p ActiveEnterTimestamp --value)${R}"
  else
    say "  ${ERR}●${R} ${B}Umbra is not running${R}  ${D}(sudo umbra restart, or sudo umbra logs)${R}"
  fi
  say "    Address   $ADDRESS:$PORT"
  say "    Cover     $TARGET"
  say "    Devices   $(grep -cv '^\s*$' "$USERS")"
  if [[ -n "$HOP_PORTS" ]]; then say "    Hopping   UDP $HOP_PORTS"; else say "    Hopping   off  ${D}(sudo umbra hop on)${R}"; fi
  say "    Core      Xray $(xray_version)"
  queue_status
  say ""
}

cmd_doctor() {
  need_root doctor
  load_state
  local pub lan problems=0
  step "Checking your Umbra server"
  if [[ "$NO_SYSTEM" == "1" ]] || systemctl is-active --quiet umbra; then ok "Service is running"; else warn "Service is NOT running → sudo umbra restart"; problems=1; fi
  if ss -H -ltn "sport = :$PORT" 2>/dev/null | grep -q .; then ok "Listening on TCP $PORT"; else warn "Nothing listening on TCP $PORT"; problems=1; fi
  if ss -H -lun "sport = :$PORT" 2>/dev/null | grep -q .; then ok "Listening on UDP $PORT"; else warn "Nothing listening on UDP $PORT"; problems=1; fi
  if [[ -n "$HOP_PORTS" && "$NO_SYSTEM" != "1" ]]; then
    if hop_rules_present; then ok "Port hopping: UDP $HOP_PORTS goes to $PORT"; else warn "Port hopping is on, but its firewall rule is missing → sudo umbra repair"; problems=1; fi
  fi
  if [[ -n "$CDN_PORT" ]]; then
    if ss -H -ltn "sport = :$CDN_PORT" 2>/dev/null | grep -q .; then ok "Relay listening on TCP $CDN_PORT${CDN_HOST:+ (through $CDN_HOST)}"; else warn "The relay isn't listening on TCP $CDN_PORT → sudo umbra repair"; problems=1; fi
    if [[ "$NO_SYSTEM" != "1" ]]; then
      if cdn_rules_present; then ok "Relay port only open to the CDN"; else warn "The relay's port is open to everyone (its firewall rule is missing) → sudo umbra repair"; problems=1; fi
    fi
  fi
  if XRAY_LOCATION_ASSET="$LIB" "$XRAY" run -test -c "$CONFIG" >/dev/null 2>&1; then ok "Config is valid"; else warn "Config has a problem → sudo umbra repair"; problems=1; fi
  local core
  core="$(xray_version || true)"
  if [[ "$core" == "${XRAY_VERSION#v}" ]]; then
    ok "Xray $core"
  elif [[ -z "$core" ]]; then
    warn "Xray isn't installed → sudo umbra update"
    problems=1
  else
    warn "Xray $core, but this tool comes with ${XRAY_VERSION#v} → sudo umbra update"
    problems=1
  fi
  if risky_target "$TARGET"; then
    if [[ -n "$FLEET_API$ONBOARDING_HOSTS" ]]; then
      warn "Cover website $TARGET: Xray warns it makes a block more likely → replace this server"
    else
      warn "Cover website $TARGET: Xray warns it makes a block more likely → sudo umbra cover (then re-import the links)"
    fi
    problems=1
  else
    ok "Cover website $TARGET"
  fi
  if [[ -n "$FLEET_API" ]]; then
    local last="" age token=""
    if [[ "$NO_SYSTEM" == "1" ]] || systemctl is-active --quiet umbra-fleet.timer; then
      ok "Fleet: the sync timer is running"
    else
      warn "Fleet: the sync timer isn't running → sudo umbra fleet join … again"
      problems=1
    fi
    last="$(cat "$ETC/fleet-last-sync" 2>/dev/null || true)"
    if [[ -n "$last" ]]; then
      age=$(($(date -u +%s) - $(date -u -d "$last" +%s 2>/dev/null || printf 0)))
      if ((age < 300)); then
        ok "Fleet: last sync ${age}s ago"
      else
        warn "Fleet: the last successful sync was $((age / 60)) min ago → sudo umbra fleet sync"
        problems=1
      fi
    else
      warn "Fleet: never synced → sudo umbra fleet sync"
      problems=1
    fi
    token="$(cat "$FLEET_TOKEN" 2>/dev/null || true)"
    if [[ -n "$token" ]] && curl_auth "$token" -fsS -m 15 -o /dev/null "$FLEET_API/agent/users"; then
      ok "Fleet: the account API accepts this server ($FLEET_API)"
    else
      warn "Fleet: the account API didn't accept this server's token, or can't be reached"
      problems=1
    fi
    if "$XRAY" api inbounduser --server="$XRAY_API" -tag=stealth >/dev/null 2>&1; then
      ok "Fleet: Xray's API answers on $XRAY_API"
    else
      warn "Fleet: Xray's API doesn't answer on $XRAY_API → sudo umbra restart"
      problems=1
    fi
    if [[ -s "$FLEET_USAGE" ]]; then
      warn "Fleet: data use for $(jq length "$FLEET_USAGE" 2>/dev/null || printf some) devices is waiting to be reported"
    fi
  fi
  if [[ -n "$ONBOARDING_HOSTS" ]]; then
    info "Onboarding mode: only $ONBOARDING_HOSTS (ports $ONBOARDING_PORTS) can be reached through this server"
  fi
  pub="$(public_ip || true)"
  if [[ -z "$pub" ]]; then
    warn "Couldn't reach the internet to check your public IP"
    problems=1
  elif [[ "$ADDRESS" =~ ^[0-9.]+$ && "$ADDRESS" != "$pub" ]]; then
    warn "Your public IP changed: links use $ADDRESS but it is now $pub"
    info "Fix: sudo umbra address $pub   (then re-import the link in the app)"
    info "To stop this from happening, give the server a domain name (see the guide: 'Dynamic IP')"
    problems=1
  else
    ok "Public address matches ($pub)"
  fi
  lan="$(lan_ip || true)"
  if [[ -n "$lan" && "$lan" != "$pub" ]]; then
    info "Behind a router: make sure TCP+UDP $PORT${HOP_PORTS:+ and UDP $HOP_PORTS} are forwarded to $lan (cloud server: open them in its firewall)"
    local hop=""
    if ! command -v tracepath >/dev/null && ! command -v traceroute >/dev/null; then
      info "Can't check for CGNAT (no tracepath). Install it with: sudo apt install iputils-tracepath"
    else
      hop="$(cgnat_hop || true)"
      if [[ -n "$hop" ]]; then
        warn "Looks like your internet provider uses CGNAT (a shared address, seen at $hop)."
        info "Port forwarding can't work behind CGNAT. Fix: ask your provider for a public IPv4 address."
        info "(On a cloud server you can ignore this: cloud networks use these addresses inside.)"
        problems=1
      else
        ok "No CGNAT: your router has its own public IP"
      fi
    fi
  fi
  say ""
  if [[ "$problems" == "0" ]]; then
    say "  ${OK}${B}All good.${R} If the app still can't connect, check the port forwarding on your router."
  else
    say "  ${WARN}${B}Some things need attention (see above).${R}"
  fi
  say ""
}

cmd_address() {
  need_root address
  load_state
  local new="${1:-}"
  [[ -n "$new" ]] || die "Usage: sudo umbra address <ip-or-domain>   (or: sudo umbra address auto)"
  if [[ "$new" == "auto" ]]; then
    new="$(public_ip || true)"
    [[ -n "$new" ]] || die "Couldn't detect your public IP. Give it directly, e.g.:  sudo umbra address 203.0.113.7"
  fi
  valid_address "$new" || die "\"$new\" isn't an IP address or a domain name (like 203.0.113.7 or home.example.com)."
  ADDRESS="$new"
  save_state
  if [[ -n "$FLEET_API" ]]; then
    need_jq
    fleet_report_address
    return 0
  fi
  ok "Links now use $ADDRESS. In the app, remove this server, then paste the new links:"
  cmd_share me
  if [[ "$(grep -cv '^\s*$' "$USERS")" -gt 1 ]]; then
    info "Other devices need their new link too: sudo umbra share <device>   (sudo umbra list shows them)"
  fi
}

cmd_cover() {
  need_root cover
  load_state
  [[ -z "$FLEET_API$ONBOARDING_HOSTS" ]] || die "This server's links are handed out by the account API or built into the apps, so its cover website stays. Replace the server instead."
  local new="${1:-${UMBRA_TARGET:-}}"
  if [[ -n "$new" ]]; then
    new="${new,,}"
    # (at most 64 characters: the most a certificate's name can hold)
    [[ ${#new} -le 64 && "$new" =~ ^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$ ]] || die "\"$new\" isn't a website name (like www.example.com). Nothing changed."
    risky_target "$new" && die "Xray warns that $new makes a block more likely. Pick another, or run sudo umbra cover to have one chosen. Nothing changed."
    if [[ "$new" == "$TARGET" ]] && grep -qF "\"serverNames\": [\"$TARGET\"]" "$CONFIG" 2>/dev/null; then
      ok "The cover website is already $TARGET"
      return 0
    fi
    if [[ -z "${UMBRA_TARGET:-}" ]]; then # as at install, UMBRA_TARGET is taken as it is
      info "Checking $new…"
      target_ok "$new" || die "$new doesn't work as a cover website from here (it needs TLS 1.3 and HTTP/2). Nothing changed."
    fi
  else
    info "Choosing another cover website (this takes a few seconds)…"
    new="$(first_working_target "$TARGET")"
    [[ -n "$new" ]] || die "None of the cover websites answered as expected. Check this computer's internet connection and try again. Nothing changed."
  fi
  TARGET="$new"
  # Turbo's certificate carries the cover website's name, so it's new too. It's made aside and put
  # in place (and the state saved) only once Xray has accepted the new config: if anything fails
  # before that, the server stays as it was.
  make_hy2_cert "$ETC/hy2.next"
  render_config
  mv "$ETC/hy2.next.key" "$ETC/hy2.key"
  mv "$ETC/hy2.next.crt" "$ETC/hy2.crt"
  save_state
  fix_permissions
  restart_service
  ok "Your traffic now looks like a visit to ${B}$TARGET${R}. The links changed."
  # The app would take the new links for copies of the old ones (same server and password)
  info "In the app on every device: remove this server first, then paste the new links."
  cmd_share me
  if [[ "$(grep -cv '^\s*$' "$USERS")" -gt 1 ]]; then
    info "Other devices need their new link too: sudo umbra share <device>   (sudo umbra list shows them)"
  fi
}

# Both Stealth transports enter through the outer TCP socket. Only backpressure
# unsent data there. Leave the host sysctl, in-flight window, UDP and CDN alone.
queue_enabled() {
  [[ "$LOW_LATENCY" == on && -e /proc/sys/net/ipv4/tcp_notsent_lowat ]]
}

queue_status() {
  if grep -Fq '"opt":"25","type":"int","value":"65536"' "$CONFIG"; then
    say "    TCP queue 64 KiB unsent threshold"
  else
    say "    TCP queue system default"
  fi
}

# Replace one file at a time without truncating an executing binary. The
# installed management script has already updated itself before this step.
apply_server_change() (
  local action="$1" work f
  exec 8>"$ETC/change.lock"
  flock -n 8 || die "Another Umbra update is running."
  work="$(mktemp -d "$ETC/.change.XXXXXXXX")"
  cleanup_change() {
    local rc=$?
    trap - EXIT HUP INT TERM ERR
    if [[ -e "$work/armed" ]]; then
      warn "Restoring the previous configuration and engine."
      for f in xray geoip.dat geosite.dat; do
        if [[ -f "$work/$f" ]]; then
          cp -p "$work/$f" "$LIB/$f.restore" && mv -f "$LIB/$f.restore" "$LIB/$f" || die "Recovery files remain in $work"
        fi
      done
      cp -p "$work/config.json" "$CONFIG" && cp -p "$work/server.env" "$STATE" || die "Recovery files remain in $work"
      # Older server.env files predate the optional relay.
      BOND=off
      BOND_IN=""
      BOND_OUT=""
      load_state
      if [[ "$NO_SYSTEM" != 1 ]]; then
        systemctl restart umbra || die "Check sudo umbra logs"
        if [[ "$action" == bond-* || "$BOND" == on ]]; then bond_service; fi
      fi
      rc=1
    fi
    rm -rf -- "$work"
    exit "$rc"
  }
  trap cleanup_change EXIT
  trap 'exit 1' HUP INT TERM
  cp -p "$CONFIG" "$STATE" "$work/"
  if [[ "$action" == update ]]; then
    # Download and verify before touching the active engine.
    ( LIB="$work/new"; XRAY="$LIB/xray"; install_xray )
    for f in xray geoip.dat geosite.dat; do
      if [[ -f "$LIB/$f" ]]; then cp -p "$LIB/$f" "$work/"; fi
    done
    touch "$work/armed"
    for f in geoip.dat geosite.dat xray; do
      mv -f "$work/new/$f" "$LIB/$f"
    done
  else
    touch "$work/armed"
    case "$action" in
      bond-on)
        BOND=on
        BOND_IN="$("$XRAY" uuid)"
        BOND_OUT="$("$XRAY" uuid)"
        ;;
      bond-off) BOND=off; BOND_IN=""; BOND_OUT="" ;;
      *) LOW_LATENCY="$action" ;;
    esac
    save_state
  fi
  render_config
  fix_permissions
  if [[ "$action" == bond-off ]]; then bond_service; fi
  restart_service
  if [[ "$NO_SYSTEM" != 1 ]]; then
    local pid
    pid="$(systemctl show umbra -p MainPID --value)"
    [[ "$pid" =~ ^[1-9][0-9]*$ && /proc/$pid/exe -ef "$XRAY" ]] || die "Unexpected engine process."
    ss -H -ltnp "sport = :$PORT" | grep -F "pid=$pid," >/dev/null || die "TCP listener not ready."
    ss -H -lunp "sport = :$PORT" | grep -F "pid=$pid," >/dev/null || die "UDP listener not ready."
  fi
  if [[ "$BOND" == on ]]; then
    bond_service
    if [[ "$NO_SYSTEM" != 1 ]]; then
      ss -H -ltnp 'sport = :48572' | grep -F "pid=$pid," >/dev/null || die "Bonding egress not ready."
    fi
  fi
  rm "$work/armed"
  queue_status
)

# Passive, finite samples of public TCP sockets. No addresses leave the process.
watch_latency() {
  command -v python3 >/dev/null || die "Install python3 to use the optional monitor."
  python3 -I -u - "$PORT" <<'PYTHON'
#!/usr/bin/env python3
"""Sample server-side TCP state for 10 minutes. No addresses, requests or credentials in output."""

import datetime, re, statistics, subprocess, time, sys


def field(s, key):
    m = re.search(r"\b" + key + r":([\d.]+)", s)
    return float(m[1]) if m else 0


print(
    "UTC  sockets  srtt_med/max_ms  max_unsent_KiB  max_unacked_pkts  sockets_retransmitting  max_rto_ms  CPU_busy/steal_pct",
    flush=True,
)


def cpu():
    with open("/proc/stat") as f:
        v = list(map(int, f.readline().split()[1:9]))
        return sum(v), v[3] + v[4], v[7]


prev = cpu()
try:
    for i in range(300):
        time.sleep(2)
        now = cpu()
        dt, idle, steal = [a - b for a, b in zip(now, prev)]
        prev = now
        out = subprocess.check_output(
            ["ss", "-tinHpO", "state", "established", "sport = :" + sys.argv[1]], text=True
        )
        rows = [s for s in out.splitlines() if '"xray",' in s and "rtt:" in s]

        def high(k):
            return max((field(s, k) for s in rows), default=0)

        rtts = [field(s, "rtt") for s in rows]
        print(
            datetime.datetime.now(datetime.timezone.utc).strftime("%H:%M:%S"),
            len(rows),
            ("%.1f/%.1f" % (statistics.median(rtts), max(rtts))) if rows else "-",
            round(high("notsent") / 1024),
            int(high("unacked")),
            sum(field(s, "retrans") > 0 for s in rows),
            int(high("rto")),
            "%d/%d" % (100 * (dt - idle - steal) / max(dt, 1), 100 * steal / max(dt, 1)),
            flush=True,
        )
except KeyboardInterrupt:
    pass
PYTHON
}

# The rendezvous runs as the existing unprivileged user. No new public
# listener, firewall exception, downloaded dependency or client secret.
bond_service() {
  [[ "$NO_SYSTEM" == 1 ]] && return 0
  if [[ "$BOND" != on ]]; then
    if [[ -f "$BOND_UNIT" ]]; then
      systemctl disable --now umbra-bond
      rm -f "$BOND_UNIT"
      systemctl daemon-reload
    fi
    return 0
  fi
  cat > "$BOND_UNIT" <<UNIT
[Unit]
Description=Umbra experimental Stealth+ bonding
After=umbra.service
PartOf=umbra.service
[Service]
User=umbra
Group=umbra
ExecStart=$BIN _bond
Restart=on-failure
RestartSec=3
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
NoNewPrivileges=true
RestrictAddressFamilies=AF_INET AF_UNIX
IPAddressDeny=any
IPAddressAllow=localhost
MemoryMax=160M
LimitNOFILE=512
[Install]
WantedBy=umbra.service
UNIT
  systemctl daemon-reload
  systemctl enable umbra-bond
  systemctl restart umbra-bond
  sleep 1
  local pid
  pid="$(systemctl show umbra-bond -p MainPID --value)"
  ss -H -ltnp 'sport = :48571' | grep -F "pid=$pid," >/dev/null || die "Bonding helper failed to start."
}

cmd_bond() {
  need_root bond
  load_state
  case "$1" in
    on)
      [[ -z "$FLEET_API$ONBOARDING_HOSTS" ]] || die "Bonding is only available on a personal server."
      /usr/bin/python3 -I -c 'import sys; sys.exit(sys.version_info < (3,9))' || die "Install Python 3.9 or newer first."
      if [[ "$BOND" == off && "$NO_SYSTEM" != 1 ]]; then
        [[ -z "$(ss -H -ltn '( sport = :48571 or sport = :48572 )')" ]] || die "Local bonding ports already in use."
      fi
      apply_server_change bond-on
      ok "Experimental bonding enabled for Stealth+. Enable it in the app and reconnect."
      ;;
    off) apply_server_change bond-off; ok "Bonding disabled" ;;
    status)
      if [[ "$BOND" == on && "$NO_SYSTEM" != 1 ]]; then
        systemctl is-active --quiet umbra-bond && systemctl is-active --quiet umbra || die "Bonding service down."
      fi
      info "Experimental Stealth+ bonding: $BOND"
      ;;
    *) die "Use sudo umbra bond on, off or status." ;;
  esac
}

bond_relay() {
  exec /usr/bin/python3 -I - "$CONFIG" <<'PY'
"""UB01. Both ends are loopback-only VLESS. Only Xray resolves or dials a destination."""

import asyncio as a
import hmac
import json
import struct
import sys
import uuid

ACK, WINDOW, CHUNK = 0xFFFFFFFF, 32, 16384
FRAME = struct.Struct("!II")
sessions = {}
peers = 0


def require(condition):
    if not condition:
        raise ValueError()


def prefix(key):
    return b"\x00" + uuid.UUID(key).bytes + b"\x00\x01"


class Session:
    def __init__(self):
        self.started = False
        self.lanes = {}
        self.done = a.Event()
        self.events = a.Queue(WINDOW)
        self.pending = {}
        self.cursor = self.control = self.sent = self.next = 0
        self.room = a.Event()
        self.room.set()

    def send(self, packet, control=False):
        writers = list(self.lanes.values())
        require(writers)
        if control:
            writer = writers[self.control % len(writers)][1]
            self.control += 1
        else:
            writer = writers[self.cursor % len(writers)][1]
            self.cursor += 1
        # The sliding window bounds normal buffering. Stop a stalled peer
        # before its unconsumed acknowledgements can fill the machine.
        require(writer.transport.get_write_buffer_size() < 2**21)
        writer.write(packet)

    def acknowledge(self):
        self.send(FRAME.pack(self.next, ACK), True)

    async def receive(self, index, reader):
        try:
            while True:
                seq, length = FRAME.unpack(await reader.readexactly(8))
                require(length == ACK or length <= CHUNK)
                payload = None if length == ACK else await reader.readexactly(length)
                await self.events.put((index, seq, payload))
        except (OSError, EOFError, ValueError):
            await self.events.put((index, None, None))

    async def download(self, source):
        require(await source.readexactly(2) == b"\0\0")
        while True:
            await self.room.wait()
            block = await source.read(CHUNK)
            require(self.sent < ACK)
            packet = FRAME.pack(self.sent, len(block)) + block
            self.pending[self.sent] = packet
            self.sent += 1
            if len(self.pending) == WINDOW:
                self.room.clear()
            self.send(packet)
            if not block:
                return

    async def run(self, outbound):
        tasks = []
        upstream = None
        try:
            for index, (reader, writer) in self.lanes.items():
                writer.write(b"UBOK")
                tasks.append(a.create_task(self.receive(index, reader)))
            buffered = {}
            finished = False
            while True:
                index, seq, data = await a.wait_for(
                    self.events.get(), 310 if upstream else 6
                )
                if seq is None:
                    self.lanes.pop(index)[1].close()
                    if not self.lanes:
                        return
                    self.acknowledge()
                    for packet in self.pending.values():
                        self.send(packet)
                elif data is None:
                    require(seq <= self.sent)
                    for key in list(self.pending):
                        if key < seq:
                            del self.pending[key]
                    if len(self.pending) < WINDOW:
                        self.room.set()
                else:
                    if seq >= self.next:
                        require(not finished and seq < min(self.next + WINDOW, ACK))
                        buffered[seq] = data
                    while self.next in buffered:
                        payload = buffered.pop(self.next)
                        require(not finished)
                        if self.next == 0:
                            # Exactly one VLESS TCP address. Cannot select a
                            # different command or an internal Xray service.
                            require(len(payload) >= 4 and payload[:2] != b"\0\0")
                            size = {1: 7, 2: 4 + payload[3], 3: 19}.get(payload[2])
                            require(
                                len(payload) == size and (payload[2] != 2 or payload[3])
                            )
                            source, upstream = await a.wait_for(
                                a.open_connection("127.0.0.1", 48572), 3
                            )
                            upstream.write(outbound + payload)
                            download = a.create_task(self.download(source))
                            download.add_done_callback(self.abort_on_error)
                            tasks.append(download)
                        elif not payload:
                            finished = True
                            upstream.write_eof()
                        else:
                            upstream.write(payload)
                        await a.wait_for(upstream.drain(), 30)
                        self.next += 1
                    self.acknowledge()
        finally:
            if upstream:
                upstream.close()
            for task in tasks:
                task.cancel()
            await a.gather(*tasks, return_exceptions=True)

    def abort_on_error(self, task):
        if not task.cancelled() and task.exception() is not None:
            self.done.set()


async def handle(reader, writer):
    global peers
    peers += 1
    key = group = task = None
    joined = False
    try:
        require(peers <= 128)
        header = await a.wait_for(reader.readexactly(len(inbound) + 37), 5)
        require(
            hmac.compare_digest(inbound, header[:-37]) and header[-37:-33] == b"UB01"
        )
        writer.write(b"\0\0")
        index = header[-1]
        require(index < 3)
        key = header[-33:-1]
        group = sessions.setdefault(key, Session())
        require(index not in group.lanes and not group.started)
        group.lanes[index] = (reader, writer)
        joined = True
        if len(group.lanes) == 3:
            group.started = True
            task = a.create_task(group.run(outbound))
            task.add_done_callback(lambda _: group.done.set())
        # A partial join expires even if the other two tunnels never reach us.
        if not task:
            try:
                await a.wait_for(group.done.wait(), 5)
            except a.TimeoutError:
                if not group.started:
                    return
        await group.done.wait()
    except (OSError, EOFError, ValueError, a.TimeoutError):
        pass
    finally:
        if joined:
            group.done.set()
            sessions.pop(key, None)
        if task:
            task.cancel()
            await a.gather(task, return_exceptions=True)
        writer.close()
        peers -= 1


async def main():
    global inbound, outbound
    with open(sys.argv[1], encoding="utf-8") as file:
        config = json.load(file)
    route = next(o for o in config["outbounds"] if o["tag"] == "bond")
    local = next(i for i in config["inbounds"] if i["tag"] == "bond-egress")
    inbound = prefix(route["settings"]["id"]) + struct.pack(
        "!HB4s", 48571, 1, b"\x7f\0\0\1"
    )
    outbound = prefix(local["settings"]["clients"][0]["id"])
    server = await a.start_server(handle, "127.0.0.1", 48571, limit=65536)
    async with server:
        await server.serve_forever()


a.run(main())
PY
}

cmd_latency() {
  need_root latency
  load_state
  case "$1" in
    on|off) apply_server_change "$1" ;;
    status) queue_status ;;
    watch) watch_latency ;;
    *) die "Use sudo umbra latency on, off, status or watch." ;;
  esac
}

cmd_update() {
  need_root update
  load_state
  # The new tool comes first and does the rest: it knows which Xray to install and how the config
  # looks. (Before 0.1.7 this copy installed its own Xray first, so a new Xray took two updates.)
  # A downloaded installer run with "update" is itself the new tool, as with a first install.
  if [[ "$NO_SYSTEM" != "1" && -z "${UMBRA_UPDATE_SELF_DONE:-}" ]]; then
    step "Updating Umbra"
    local new_version
    if [[ -n "$SELF_FILE" && "$SELF_FILE" != "$(readlink -f "$BIN" 2>/dev/null || true)" ]]; then
      cp "$SELF_FILE" "$BIN.new"
    else
      fetch_self "$BIN.new"
    fi
    # Never back to an older tool (and its older Xray) without being asked, e.g. when this one came
    # from a downloaded copy and the website hasn't caught up yet
    new_version="$(tool_version "$BIN.new")"
    if [[ -n "$new_version" ]] && version_older "$new_version" "$UMBRA_VERSION" && [[ "${UMBRA_ALLOW_DOWNGRADE:-0}" != "1" ]]; then
      rm -f "$BIN.new"
      die "The Umbra tool at $SELF_URL is $new_version, older than this one ($UMBRA_VERSION). Nothing changed.
  To go back to it anyway: sudo UMBRA_ALLOW_DOWNGRADE=1 umbra update"
    fi
    chmod 755 "$BIN.new"
    mv "$BIN.new" "$BIN"
    UMBRA_UPDATE_SELF_DONE=1 exec "$BIN" update
  fi
  [[ -n "${UMBRA_UPDATE_SELF_DONE:-}" ]] || step "Updating Umbra"
  apply_server_change update
  hop_enable
  ok "Up to date: umbra $UMBRA_VERSION, Xray $(xray_version || true)"
}

cmd_repair() {
  need_root repair
  load_state
  render_config
  fix_permissions
  write_service
  restart_service
  hop_enable
  cdn_enable
  if [[ "$BOND" == on ]]; then bond_service; fi
  ok "Config rebuilt and service restarted"
}

cmd_uninstall() {
  need_root uninstall
  confirm "Remove Umbra and all its keys from this computer? Existing links will stop working." n || { info "Nothing changed."; return; }
  hop_disable
  cdn_disable
  BOND=off
  bond_service
  if [[ "$NO_SYSTEM" != "1" ]]; then
    systemctl disable --now umbra-fleet.timer >/dev/null 2>&1 || true
    systemctl disable --now umbra >/dev/null 2>&1 || true
    rm -f "$UNIT" "$SYSCTL" "$FLEET_UNIT" "$FLEET_TIMER"
    systemctl daemon-reload
    if command -v ufw >/dev/null && ufw status 2>/dev/null | grep -q "Status: active"; then
      ufw delete allow "$PORT/tcp" >/dev/null 2>&1 || true
      ufw delete allow "$PORT/udp" >/dev/null 2>&1 || true
    fi
    userdel umbra >/dev/null 2>&1 || true
  fi
  rm -rf "$ETC" "$LIB" "$BIN"
  ok "Umbra removed"
}

# ------------------------------------------------------------------ #
# fleet: an Umbra Cloud server, run from the account API             #
# ------------------------------------------------------------------ #
#
#   sudo umbra fleet enroll <api> <token>   register and connect it in one go, with a single-use
#                                        enrollment token (POST /internal/enrollments, admin token;
#                                        servers that rotation orders run this on first boot).
#                                        The token can come in UMBRA_ENROLL_TOKEN instead.
#   sudo umbra fleet info [group]        this server's settings as JSON, to register it with
#                                        the account API (PUT /internal/servers/<id>, admin token)
#   sudo umbra fleet join <api> <id> <token>   connect it, with the agent token that returned
#   sudo umbra fleet sync                apply the customer list now and report data used
#                                        (a timer does this every 30 seconds)
#   sudo umbra fleet status | leave

need_jq() {
  command -v jq >/dev/null && return 0
  [[ "$NO_SYSTEM" == "1" ]] && die "jq is needed for fleet mode."
  apt-get install -y -qq jq >/dev/null || die "Couldn't install jq."
}

# Emails (Xray's word for a user's tag) of the users on one inbound, one per line
xray_inbound_users() {
  local out
  out="$("$XRAY" api inbounduser --server="$XRAY_API" -tag="$1" 2>/dev/null)" || return 1
  jq -r '[.. | objects | .email? // empty] | unique | .[]' <<<"$out"
}

lines_json() { jq -R -s 'split("\n") | map(select(length > 0))'; }

fleet_info() {
  need_root fleet info
  load_state
  need_jq
  if [[ -z "$FLEET_SID" ]]; then
    FLEET_SID="$(openssl rand -hex 8)"
    save_state
  fi
  jq -n --arg group "${1:-}" --arg name "$SERVER_NAME" --arg host "$ADDRESS" --argjson port "$PORT" \
    --arg sni "$TARGET" --arg pbk "$PUBLIC_KEY" --arg sid "$FLEET_SID" --arg path "$XHTTP_PATH" \
    --arg obfs "$HY2_OBFS" --arg pin "$HY2_PIN" --arg hop "$HOP_PORTS" --arg cport "$CDN_PORT" --arg cpath "$CDN_PATH" '
    {name: $name, host: $host, port: $port, reality_sni: $sni, reality_pbk: $pbk, reality_sid: $sid,
     xhttp_path: $path, hy2_obfs: $obfs, hy2_pin: $pin, hop_ports: (if $hop == "" then null else $hop end),
     cdn_port: (if $cport == "" then null else ($cport | tonumber) end), cdn_path: (if $cpath == "" then null else $cpath end)}
    + (if $group == "" then {} else {group_id: $group} end)'
  {
    say ""
    say "  Register it with the account API (from your own computer, with the admin token):"
    say "    sudo umbra fleet info <group> | curl -X PUT -H \"Authorization: Bearer \$UMBRA_ADMIN_TOKEN\" \\"
    say "      -H 'content-type: application/json' -d @- https://<api>/internal/servers/<server-id>"
    say "  Then, here:  sudo umbra fleet join https://<api> <server-id> <agent_token from the answer>"
  } >&2
}

fleet_join() {
  need_root fleet join
  load_state
  need_jq
  local api="${1:-}" id="${2:-}" token="${3:-}"
  [[ -n "$api" && "$id" =~ ^[A-Za-z0-9_-]{1,64}$ && "$token" =~ ^umbs_[A-Za-z0-9_-]{16,90}$ ]] ||
    die "Usage: sudo umbra fleet join <api url> <server id> <agent token>"
  valid_api_url "$api" || die "The account API must be an https:// address."
  [[ -n "$FLEET_SID" ]] || die "Run \"sudo umbra fleet info\" first and register this server with what it prints."
  [[ -z "$ONBOARDING_HOSTS" ]] || die "This is an onboarding server. Run \"sudo umbra onboarding off\" first."
  api="${api%/}"
  curl_auth "$token" -fsS -m 20 --retry 3 --retry-delay 5 --retry-connrefused -o /dev/null "$api/agent/users" ||
    die "The account API didn't accept that token (or isn't reachable from here)."
  umask 077
  printf '%s\n' "$token" > "$FLEET_TOKEN"
  umask 022
  FLEET_API="$api"
  FLEET_SERVER="$id"
  save_state
  render_config
  fix_permissions
  if [[ "$NO_SYSTEM" != "1" ]]; then
    cat > "$FLEET_UNIT" <<EOF
[Unit]
Description=Umbra fleet sync: customers in, data used out
After=umbra.service

[Service]
Type=oneshot
ExecStart=$BIN fleet sync
EOF
    cat > "$FLEET_TIMER" <<EOF
[Unit]
Description=Sync Umbra fleet customers every 30 seconds

[Timer]
OnBootSec=20s
OnUnitActiveSec=30s
AccuracySec=5s

[Install]
WantedBy=timers.target
EOF
    systemctl daemon-reload
    systemctl enable --now umbra-fleet.timer >/dev/null 2>&1
  fi
  restart_service
  ok "Joined the fleet as \"$id\": customers now come from $api"
}

# Registers this server with a single-use enrollment token (its keys and address go to the API,
# the API answers with the server's id and agent token), then joins.
fleet_enroll() {
  need_root fleet enroll
  load_state
  [[ "$BOND" == off ]] || die "Run sudo umbra bond off first."
  need_jq
  # The token can also come in UMBRA_ENROLL_TOKEN, which keeps it off the command line
  local api="${1:-}" token="${2:-${UMBRA_ENROLL_TOKEN:-}}" info out code="" id agent
  [[ -n "$api" && "$token" =~ ^umbe_[A-Za-z0-9_-]{16,90}$ ]] || die "Usage: sudo umbra fleet enroll <api url> <enrollment token>"
  valid_api_url "$api" || die "The account API must be an https:// address."
  [[ -z "$FLEET_API" ]] || die "This server is already in the fleet as \"$FLEET_SERVER\". Run \"sudo umbra fleet leave\" first."
  [[ -z "$ONBOARDING_HOSTS" ]] || die "This is an onboarding server. Run \"sudo umbra onboarding off\" first."
  api="${api%/}"
  info="$(fleet_info 2>/dev/null)" || die "Couldn't read this server's settings."
  out="$(mktemp)"
  # Retry only when the API wasn't reached or had a hiccup: an answer means the token is used up
  for _ in 1 2 3 4 5 6; do
    code="$(curl_auth "$token" -sS -m 30 -o "$out" -w '%{http_code}' -X POST \
      -H 'content-type: application/json' --data-binary @- "$api/agent/enroll" <<<"$info" 2>/dev/null || true)"
    [[ "$code" == 000 || "$code" == 429 || "$code" == 5* ]] || break
    sleep 10
  done
  case "$code" in
    201) ;;
    409) rm -f "$out"; die "The account API refused this server's address ($ADDRESS): one of its servers in the same range was blocked recently. Get a new IP (or another server) and a new enrollment token." ;;
    403) rm -f "$out"; die "The account API didn't accept that enrollment token (already used, or expired)." ;;
    *) local why; why="$(head -c 300 "$out" | tr -cd '[:print:]')"; rm -f "$out"; die "Enrolling failed (HTTP ${code:-no answer}) ${why}" ;;
  esac
  id="$(jq -r '.server_id // empty' "$out")"
  agent="$(jq -r '.agent_token // empty' "$out")"
  rm -f "$out"
  [[ "$id" =~ ^[A-Za-z0-9_-]{1,64}$ && "$agent" =~ ^umbs_[A-Za-z0-9_-]{16,90}$ ]] || die "Unexpected answer from the account API."
  ok "Enrolled as \"$id\""
  fleet_join "$api" "$id" "$agent"
}

# Tells the account API this server's new address (after `umbra address` on a fleet server)
fleet_report_address() {
  local token out
  token="$(cat "$FLEET_TOKEN" 2>/dev/null || true)"
  [[ -n "$token" ]] || { warn "No fleet token here: the account API still has the old address."; return 0; }
  if out="$(curl_auth "$token" -fsS -m 20 --retry 3 --retry-delay 3 -X POST -H 'content-type: application/json' \
    --data-binary @- "$FLEET_API/agent/address" <<<"$(jq -n --arg host "$ADDRESS" '{host: $host}')")"; then
    ok "The account API now hands out $ADDRESS: apps switch at their next refresh (within 30 minutes)"
    if [[ "$(jq -r '.blocked_range' <<<"$out" 2>/dev/null)" == true ]]; then
      warn "One of the fleet's servers in this address's range was blocked lately; this address may be blocked too."
    fi
  else
    warn "Couldn't tell the account API about the new address. Run this again once it's reachable."
  fi
}

# Applies the account API's customer list to the running Xray, then reports data used.
# Every step checks its own result: this also runs inside other commands (where set -e is off),
# and a failure must never take customers off a server, only leave it as it was.
fleet_sync() {
  need_root fleet sync
  load_state
  [[ -n "$FLEET_API" ]] || { warn "This server isn't part of a fleet."; return 1; }
  need_jq
  local token resp
  token="$(cat "$FLEET_TOKEN" 2>/dev/null)" || { warn "No fleet token; join again."; return 1; }
  if ! resp="$(curl_auth "$token" -fsS -m 20 "$FLEET_API/agent/users")"; then
    warn "Couldn't reach the account API; keeping the current customers."
    return 1
  fi
  # Only well-formed entries ever reach Xray's command line (\z: the very end, where $ would
  # also take a line break)
  if ! jq -e '(.users | type == "array") and all(.users[]; (.email | test("^dev_[0-9a-f]{8,64}\\z"))
        and (.uuid | test("^[0-9a-f-]{36}\\z")) and (.hy2_password | test("^[0-9a-f]{16,64}\\z")))' >/dev/null <<<"$resp"; then
    warn "The account API sent something unexpected; keeping the current customers."
    return 1
  fi

  local want local_users tag cur added=0 removed=0 recycle=0
  want="$(jq -r '.users[].email' <<<"$resp" | LC_ALL=C sort -u)"
  local_users="$(awk 'NF && $1 !~ /^#/ { print $1 }' "$USERS" | LC_ALL=C sort -u)"
  declare -A add=() drop=()
  local -a tags=(stealth stealth-http turbo)
  if [[ -n "$CDN_PORT" ]]; then tags+=(cdn); fi
  add[cdn]="" drop[cdn]=""
  for tag in "${tags[@]}"; do
    cur="$(xray_inbound_users "$tag")" || { warn "Xray isn't answering on $XRAY_API; is it running?"; return 1; }
    cur="$(LC_ALL=C sort -u <<<"$cur")"
    # Remove fleet customers no longer on the list; never the server's own devices
    drop[$tag]="$(LC_ALL=C comm -23 <(printf '%s\n' "$cur" | sed '/^$/d') <(printf '%s\n' "$want" | sed '/^$/d') |
      LC_ALL=C comm -23 - <(printf '%s\n' "$local_users" | sed '/^$/d'))"
    add[$tag]="$(LC_ALL=C comm -13 <(printf '%s\n' "$cur" | sed '/^$/d') <(printf '%s\n' "$want" | sed '/^$/d'))"
  done

  local -a gone
  for tag in "${tags[@]}"; do
    [[ -n "${drop[$tag]}" ]] || continue
    mapfile -t gone <<<"${drop[$tag]}"
    if ! "$XRAY" api rmu --server="$XRAY_API" -tag="$tag" "${gone[@]}" >/dev/null 2>&1; then
      warn "Couldn't remove customers from $tag"
      return 1
    fi
    removed=$((removed + ${#gone[@]}))
    if [[ "$tag" == turbo ]]; then recycle=1; fi
  done
  # An open Turbo (Hysteria2) session outlives its user's removal, so restart that inbound:
  # every Turbo session on this server drops for a moment and reconnects, minus whoever left.
  if [[ "$recycle" == 1 ]]; then
    umask 077
    jq '{inbounds: [.inbounds[] | select(.tag == "turbo")]}' "$CONFIG" > "$ETC/turbo.json"
    umask 022
    if ! "$XRAY" api rmi --server="$XRAY_API" turbo >/dev/null 2>&1 ||
      ! "$XRAY" api adi --server="$XRAY_API" "$ETC/turbo.json" >/dev/null 2>&1; then
      rm -f "$ETC/turbo.json"
      warn "Couldn't restart Turbo"
      return 1
    fi
    rm -f "$ETC/turbo.json"
    add[turbo]="$want" # the restarted inbound only has this server's own devices
  fi

  if [[ -n "${add[stealth]}${add[stealth-http]}${add[turbo]}${add[cdn]}" ]]; then
    umask 077 # customers' credentials: never readable by others, not even for a moment
    jq --argjson s "$(lines_json <<<"${add[stealth]}")" --argjson h "$(lines_json <<<"${add[stealth-http]}")" \
      --argjson t "$(lines_json <<<"${add[turbo]}")" --argjson c "$(lines_json <<<"${add[cdn]}")" '
      .users as $u | def pick($l): [$u[] | select(.email as $e | $l | index($e))];
      {inbounds: [
        {tag: "stealth", listen: "127.0.0.1", port: 1, protocol: "vless",
         settings: {decryption: "none", clients: [pick($s)[] | {id: .uuid, flow: "xtls-rprx-vision", email}]}},
        {tag: "stealth-http", listen: "127.0.0.1", port: 1, protocol: "vless",
         settings: {decryption: "none", clients: [pick($h)[] | {id: .uuid, email}]}},
        {tag: "turbo", listen: "127.0.0.1", port: 1, protocol: "hysteria",
         settings: {version: 2, clients: [pick($t)[] | {auth: .hy2_password, email}]}},
        {tag: "cdn", listen: "127.0.0.1", port: 1, protocol: "vless",
         settings: {decryption: "none", clients: [pick($c)[] | {id: .uuid, email}]}}
      ] | map(select(.settings.clients | length > 0))}' <<<"$resp" > "$ETC/fleet-add.json"
    umask 022
    "$XRAY" api adu --server="$XRAY_API" "$ETC/fleet-add.json" >/dev/null 2>&1 || { rm -f "$ETC/fleet-add.json"; warn "Couldn't add customers"; return 1; }
    rm -f "$ETC/fleet-add.json"
    added=$(( $(lines_json <<<"${add[stealth]}" | jq length) + $(lines_json <<<"${add[stealth-http]}" | jq length) + $(lines_json <<<"${add[turbo]}" | jq length) + $(lines_json <<<"${add[cdn]}" | jq length) ))
  fi

  fleet_report_usage "$token"
  local note=""
  if [[ "$recycle" == 1 ]]; then note="; Turbo restarted"; fi
  say "fleet: $(wc -w <<<"$want") on the list; +$added −$removed user entries$note"
  date -u +%Y-%m-%dT%H:%M:%SZ > "$ETC/fleet-last-sync"
}

# Reads and resets the per-customer counters, adds them to what's still waiting to be reported,
# and sends it all. If the API can't be reached, the counts wait for the next sync.
fleet_report_usage() {
  local token="$1" stats now pending
  stats="$("$XRAY" api statsquery --server="$XRAY_API" -pattern 'user>>>dev_' -reset 2>/dev/null)" || return 0
  now="$(jq '[.stat[]? | select(.name | test("^user>>>dev_[0-9a-f]+>>>traffic>>>(up|down)link\\z"))
    | {key: (.name | split(">>>")[1]), value: (.value | tonumber? // 0)}]
    | group_by(.key) | map({key: .[0].key, value: (map(.value) | add)}) | map(select(.value > 0)) | from_entries' <<<"$stats")" || return 0
  pending="$(cat "$FLEET_USAGE" 2>/dev/null || printf '{}')"
  pending="$(jq -n --argjson a "$pending" --argjson b "$now" 'reduce ($b | to_entries[]) as $e ($a; .[$e.key] = ((.[$e.key] // 0) + $e.value))')" || return 0
  if [[ "$pending" == "{}" ]]; then
    rm -f "$FLEET_USAGE"
    return 0
  fi
  umask 077
  printf '%s\n' "$pending" > "$FLEET_USAGE"
  umask 022
  if curl_auth "$token" -fsS -m 20 -o /dev/null -X POST -H 'content-type: application/json' \
    --data-binary @- "$FLEET_API/agent/usage" <<<"{\"devices\": $pending}"; then
    rm -f "$FLEET_USAGE"
  fi
  return 0
}

fleet_status() {
  need_root fleet status
  load_state
  if [[ -z "$FLEET_API" ]]; then say "  Not part of a fleet. Customers come from \"umbra add\"."; return 0; fi
  say ""
  say "  ${B}Fleet server \"$FLEET_SERVER\"${R}"
  say "    Account API   $FLEET_API"
  say "    Last sync     $(cat "$ETC/fleet-last-sync" 2>/dev/null || printf 'never')"
  say "    Customers     $( (xray_inbound_users stealth 2>/dev/null || true) | grep -c '^dev_' || true)"
  say "    Unreported    $(jq 'length' "$FLEET_USAGE" 2>/dev/null || printf 0) devices' data waiting"
  say ""
}

fleet_leave() {
  need_root fleet leave
  load_state
  [[ -n "$FLEET_API" ]] || { info "This server isn't part of a fleet."; return 0; }
  confirm "Leave the fleet? Customers from the account API can no longer connect here." n || { info "Nothing changed."; return 0; }
  if [[ "$NO_SYSTEM" != "1" ]]; then
    systemctl disable --now umbra-fleet.timer >/dev/null 2>&1 || true
    rm -f "$FLEET_UNIT" "$FLEET_TIMER"
    systemctl daemon-reload
  fi
  rm -f "$FLEET_TOKEN" "$FLEET_USAGE" "$ETC/fleet-last-sync"
  FLEET_API="" FLEET_SERVER=""
  save_state
  render_config
  fix_permissions
  restart_service
  ok "Left the fleet"
}

cmd_fleet() {
  local sub="${1:-status}"
  shift || true
  case "$sub" in
    enroll) fleet_enroll "$@" ;;
    info) fleet_info "$@" ;;
    join) fleet_join "$@" ;;
    sync) fleet_sync ;;
    status) fleet_status ;;
    leave) fleet_leave ;;
    *) die "Unknown fleet command. Try: sudo umbra fleet enroll|info|join|sync|status|leave" ;;
  esac
}

# ------------------------------------------------------------------ #
# onboarding: a server that only reaches the account API             #
# ------------------------------------------------------------------ #
#
#   sudo umbra onboarding on <host> [host…]   only these hosts (and ports UMBRA_ONBOARDING_PORTS,
#                                             default 443) are reachable; "*.example.com" for
#                                             a domain and everything under it
#   sudo umbra onboarding info                name, address and links as JSON, to register the
#                                             server (PUT /internal/onboarding/<id>, admin token)
#   sudo umbra onboarding off | status

valid_host() { [[ "$1" =~ ^(\*\.)?([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}$ ]]; }

onboarding_on() {
  need_root onboarding on
  load_state
  [[ "$BOND" == off ]] || die "Run sudo umbra bond off first."
  [[ -z "$FLEET_API" ]] || die "This is a fleet server for customers. Run \"sudo umbra fleet leave\" first."
  [[ $# -gt 0 ]] || die "Which hosts? e.g.:  sudo umbra onboarding on api.example.com swiftakira.github.io '*.paddle.com'"
  local h
  for h in "$@"; do valid_host "$h" || die "\"$h\" isn't a host name."; done
  # Ports given now win over the ones saved before (the state file always holds some)
  if [[ -n "${UMBRA_ONBOARDING_PORTS:-}" ]]; then ONBOARDING_PORTS="$UMBRA_ONBOARDING_PORTS"; fi
  [[ "$ONBOARDING_PORTS" =~ ^[0-9]{1,5}(,[0-9]{1,5})*$ ]] || die "UMBRA_ONBOARDING_PORTS should look like 443 or 443,8443."
  ONBOARDING_HOSTS="$*"
  save_state
  render_config
  fix_permissions
  restart_service
  ok "Onboarding mode: this server only reaches $ONBOARDING_HOSTS (ports $ONBOARDING_PORTS)"
  info "Register it:  sudo umbra onboarding info | curl -X PUT -H \"Authorization: Bearer \$UMBRA_ADMIN_TOKEN\" -H 'content-type: application/json' -d @- https://<api>/internal/onboarding/<id>"
}

onboarding_off() {
  need_root onboarding off
  load_state
  [[ -n "$ONBOARDING_HOSTS" ]] || { info "Onboarding mode is already off."; return 0; }
  ONBOARDING_HOSTS=""
  save_state
  render_config
  fix_permissions
  restart_service
  ok "Onboarding mode is off: this is a normal server again"
}

onboarding_info() {
  need_root onboarding info
  load_state
  need_jq
  [[ -n "$ONBOARDING_HOSTS" ]] || die "Turn onboarding mode on first:  sudo umbra onboarding on <api host> …"
  links_for me | jq -R -s --arg name "$SERVER_NAME" --arg host "$ADDRESS" \
    '{name: $name, host: $host, links: (split("\n") | map(select(length > 0)))}'
}

onboarding_status() {
  need_root onboarding status
  load_state
  if [[ -n "$ONBOARDING_HOSTS" ]]; then
    say "  Onboarding mode: only reaches $ONBOARDING_HOSTS (ports $ONBOARDING_PORTS)"
  else
    say "  Onboarding mode is off."
  fi
}

cmd_onboarding() {
  local sub="${1:-status}"
  shift || true
  case "$sub" in
    on) onboarding_on "$@" ;;
    off) onboarding_off ;;
    info) onboarding_info ;;
    status) onboarding_status ;;
    *) die "Unknown onboarding command. Try: sudo umbra onboarding on|off|info|status" ;;
  esac
}

# ------------------------------------------------------------------ #
# cdn: a relay through a CDN, for when this server's address is blocked #
# ------------------------------------------------------------------ #
#
#   sudo umbra cdn on [name] [port]   add the relay: VLESS + XHTTP + TLS on a Cloudflare HTTPS port
#                                     (default 2053); `name` is the CDN name pointing here (in
#                                     Cloudflare: an A record with the orange cloud, SSL mode Full).
#                                     Fleet servers leave it out: the account API names them.
#   sudo umbra cdn off | status

make_cdn_cert() {
  openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -days 3650 -nodes \
    -subj "/CN=${CDN_HOST:-umbra-relay}" -keyout "$ETC/cdn.key" -out "$ETC/cdn.crt" >/dev/null 2>&1
}

# The CDN's current ranges, or the ones built in. A downloaded list only counts if every entry
# is a range of a believable size: "everyone" (0.0.0.0/0) would open the port to all.
cdn_ranges() {
  local v="$1" got r good=1
  local -a list=()
  got="$(curl -fsS -m 10 "https://www.cloudflare.com/ips-$v" 2>/dev/null | tr -s ' \r\n' ' ' || true)"
  read -ra list <<<"$got"
  [[ ${#list[@]} -gt 0 && ${#list[@]} -le 200 ]] || good=0
  for r in "${list[@]}"; do
    if [[ "$v" == v4 ]]; then
      [[ "$r" =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}/([89]|[12][0-9]|3[0-2])$ ]] || good=0
    else
      [[ "$r" =~ ^[0-9a-f:]{2,39}/(1[6-9]|[2-9][0-9]|1[01][0-9]|12[0-8])$ ]] || good=0
    fi
  done
  if [[ "$good" == 1 ]]; then
    printf '%s' "${list[*]}"
  elif [[ "$v" == v4 ]]; then printf '%s' "$CF_RANGES_V4"; else printf '%s' "$CF_RANGES_V6"; fi
}

# Only the CDN reaches the relay's port: anyone else probing it gets nothing
cdn_rules_clear() {
  local ipt rule args
  for ipt in iptables ip6tables; do
    command -v "$ipt" >/dev/null || continue
    while read -r rule; do
      [[ -n "$rule" ]] || continue
      read -ra args <<<"${rule/#-A /-D }"
      "$ipt" "${args[@]}" 2>/dev/null || true
    done < <("$ipt" -S INPUT 2>/dev/null | grep -- '--comment umbra-cdn' || true)
    "$ipt" -F UMBRA-CDN 2>/dev/null || true
    "$ipt" -X UMBRA-CDN 2>/dev/null || true
  done
}

# cdn_rules_apply <IPv4 ranges> <IPv6 ranges>. The port is shut for everyone first and then
# opened range by range, so whatever goes wrong on the way, it's never left open to all.
cdn_rules_apply() {
  [[ -n "$CDN_PORT" ]] || return 0
  local ipt ranges r opened
  for ipt in iptables ip6tables; do
    command -v "$ipt" >/dev/null || continue
    if [[ "$ipt" == iptables ]]; then ranges="$1"; else ranges="$2"; fi
    if ! { "$ipt" -N UMBRA-CDN 2>/dev/null || "$ipt" -F UMBRA-CDN; } || ! "$ipt" -A UMBRA-CDN -j DROP ||
      ! "$ipt" -I INPUT -p tcp --dport "$CDN_PORT" -m comment --comment umbra-cdn -j UMBRA-CDN; then
      # A machine without an IPv6 firewall: fine as long as the relay only listens on IPv4
      if [[ "$ipt" == ip6tables && "$LISTEN" != *:* ]]; then continue; fi
      warn "Couldn't set up the relay's firewall rules ($ipt)"
      return 1
    fi
    opened=0
    for r in $ranges; do
      if "$ipt" -I UMBRA-CDN -s "$r" -j RETURN; then opened=$((opened + 1)); else warn "Couldn't allow the CDN's range $r"; fi
    done
    if [[ "$ipt" == iptables && "$opened" == 0 ]]; then
      warn "None of the CDN's ranges could be allowed: the relay's port is shut for everyone"
      return 1
    fi
  done
}

# Puts the rules in place (again). The ranges are fetched first, so the port is only without
# its rules for the instant between clearing and adding.
cdn_rules_refresh() {
  local v4 v6
  v4="$(cdn_ranges v4)"
  v6="$(cdn_ranges v6)"
  cdn_rules_clear
  cdn_rules_apply "$v4" "$v6"
}

cdn_rules_present() { iptables -S INPUT 2>/dev/null | grep -q -- "--dport $CDN_PORT .*--comment umbra-cdn"; }

# A small service puts the rules back after every reboot (and refreshes the ranges)
cdn_enable() {
  [[ "$NO_SYSTEM" == "1" || -z "$CDN_PORT" ]] && return 0
  if ! command -v iptables >/dev/null; then
    info "Installing iptables…"
    DEBIAN_FRONTEND=noninteractive apt-get install -y -qq iptables >/dev/null
  fi
  if command -v ufw >/dev/null && ufw status 2>/dev/null | grep -q "Status: active"; then
    ufw allow "$CDN_PORT/tcp" >/dev/null
  elif command -v firewall-cmd >/dev/null && firewall-cmd --state >/dev/null 2>&1; then
    firewall-cmd --permanent --add-port="$CDN_PORT/tcp" >/dev/null && firewall-cmd --reload >/dev/null
  fi
  cat > "$CDN_UNIT" <<EOF
[Unit]
Description=Umbra CDN relay (TCP $CDN_PORT only from the CDN)
Documentation=https://swiftakira.github.io/umbra/
After=network-online.target
Wants=network-online.target
Before=umbra.service

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=$BIN _cdn up
ExecStop=$BIN _cdn down

[Install]
WantedBy=multi-user.target
EOF
  systemctl daemon-reload
  systemctl enable umbra-cdn >/dev/null 2>&1
  if ! systemctl restart umbra-cdn || ! cdn_rules_present; then
    journalctl -u umbra-cdn -n 10 --no-pager || true
    die "Couldn't limit the relay's port to the CDN (see above). Turn it off again with: sudo umbra cdn off"
  fi
}

cdn_disable() {
  [[ "$NO_SYSTEM" == "1" ]] && return 0
  systemctl disable --now umbra-cdn >/dev/null 2>&1 || true
  rm -f "$CDN_UNIT"
  systemctl daemon-reload
  cdn_rules_clear
}

cmd_cdn() {
  case "${1:-status}" in
    on)
      need_root cdn on
      load_state
      [[ -z "$ONBOARDING_HOSTS" ]] || die "This is an onboarding server: it doesn't need a relay."
      local name="" port="${UMBRA_CDN_PORT:-${CDN_PORT:-2053}}" a
      for a in "${@:2}"; do
        if [[ "$a" =~ ^[0-9]+$ ]]; then port="$a"; else name="$a"; fi
      done
      [[ -z "$name" ]] || { valid_host "$name" && [[ "$name" != \** ]]; } || die "\"$name\" isn't a host name."
      [[ " $CDN_PORTS " == *" $port "* || "${UMBRA_CDN_ANY_PORT:-0}" == 1 ]] || die "Use one of Cloudflare's HTTPS ports: $CDN_PORTS"
      [[ "$port" != "$PORT" ]] || die "Port $port is already the main port."
      CDN_PORT="$port"
      CDN_HOST="${name:-$CDN_HOST}"
      [[ -n "$CDN_PATH" ]] || CDN_PATH="/$(openssl rand -hex 6)"
      [[ -s "$ETC/cdn.crt" ]] || make_cdn_cert
      save_state
      render_config
      fix_permissions
      cdn_enable
      restart_service
      ok "Relay on: VLESS + XHTTP + TLS on TCP $CDN_PORT, only for the CDN's addresses"
      if [[ -n "$FLEET_API" ]]; then
        info "The account API gives it a CDN name once it knows (sudo umbra fleet info shows the relay)."
      elif [[ -n "$CDN_HOST" ]]; then
        info "In Cloudflare: $CDN_HOST → this server's address, proxied (orange cloud), SSL/TLS mode Full."
        cmd_share me
      else
        info "Add the CDN name to get a link:  sudo umbra cdn on <name.example.com>"
      fi
      ;;
    off)
      need_root cdn off
      load_state
      [[ -n "$CDN_PORT" ]] || { info "The relay is already off."; return 0; }
      cdn_disable
      CDN_PORT="" CDN_HOST=""
      save_state
      render_config
      fix_permissions
      restart_service
      ok "Relay off. In the app, you can remove the Relay server."
      ;;
    status)
      need_root cdn
      load_state
      if [[ -n "$CDN_PORT" ]]; then
        ok "Relay on: TCP $CDN_PORT${CDN_HOST:+, through $CDN_HOST}"
      else
        info "The relay is off. Turn it on with: sudo umbra cdn on <name.example.com>"
      fi
      ;;
    _up) load_state; cdn_rules_refresh ;;
    _down) cdn_rules_clear ;;
    *) die "Usage: sudo umbra cdn on [name] [port] | off | status" ;;
  esac
}

cmd_help() {
  banner
  cat <<EOF

  ${B}Usage:${R} sudo umbra <command>

    share [device]     show the connection link + QR code (default device: me)
    add <device>       create a link for a new device or person
    remove <device>    revoke a device's access
    list               list devices
    status             is it running? which address?
    doctor             check everything and explain any problems
    address <host>     change the address used in links (IP or domain, or "auto")
    cover [website]    choose another cover website (changes the links)
    hop on|off        port hopping: Turbo also answers on a UDP port range (on: $HOP_DEFAULT)
    cdn on|off         a relay through a CDN (Cloudflare), for when this address gets blocked
    fleet …            run as an Umbra Cloud server: enroll, info, join, sync, status, leave
    onboarding …       only reach the account API (for signing up from blocked places): on, off, info
    logs               live server log (Ctrl+C to stop)
    restart            restart the VPN service
    latency on|off     toggle the TCP unsent threshold (latency status to inspect)
    bond on|off|status experimental three-tunnel Stealth+ (personal servers only)
    latency watch      sample TCP queues, RTT and CPU for 10 minutes
    update             update Xray and this tool
    repair             rebuild the config and restart
    uninstall          remove Umbra from this computer

  Guide: https://swiftakira.github.io/umbra/setup/

EOF
}

main() {
  local cmd="${1:-}"
  # Running the downloaded installer with no arguments = install
  if [[ -z "$cmd" ]]; then
    if [[ "$(basename "${BASH_SOURCE[0]:-install.sh}")" == "umbra" ]]; then cmd="help"; else cmd="install"; fi
  fi
  shift || true
  case "$cmd" in
    install) cmd_install "$@" ;;
    share | link | links | qr) cmd_share "$@" ;;
    add) cmd_add "$@" ;;
    remove | rm | revoke) cmd_remove "$@" ;;
    list | ls) cmd_list ;;
    status) cmd_status ;;
    doctor | check) cmd_doctor ;;
    address) cmd_address "$@" ;;
    cover) cmd_cover "$@" ;;
    hop | hopping) cmd_hop "$@" ;;
    cdn | relay) cmd_cdn "$@" ;;
    _cdn) cmd_cdn "_${1:-}" ;; # used by the umbra-cdn service
    fleet) cmd_fleet "$@" ;;
    onboarding) cmd_onboarding "$@" ;;
    _hop) cmd_hop "_${1:-}" ;; # used by the umbra-hop service
    logs | log) need_root logs; journalctl -u umbra -f -n 100 ;;
    restart) need_root restart; restart_service; ok "Restarted" ;;
    bond) cmd_bond "${1:-status}" ;;
    _bond) bond_relay ;;
    latency) cmd_latency "${1:-status}" ;;
    update | upgrade) cmd_update ;;
    repair) cmd_repair ;;
    uninstall) cmd_uninstall ;;
    version | --version | -v) say "umbra $UMBRA_VERSION (comes with Xray ${XRAY_VERSION#v}, installed: $(xray_version || true))" ;;
    help | --help | -h) cmd_help ;;
    *) die "Unknown command \"$cmd\". Try: sudo umbra help" ;;
  esac
}

main "$@"
