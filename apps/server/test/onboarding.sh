#!/usr/bin/env bash
# Onboarding test: a real server in onboarding mode, the account API behind it.
#
# Through every protocol, an app can reach the account API (and sign up) and the checkout host,
# and nothing else: not another name on the same machine, not a bare IP, not an allowed name on
# another port, and not "domain fronting" (an allowed name on a connection to another address).
# The public DoH resolvers are reachable by their bare address only (a made-up name pointing at
# one isn't), and no UDP gets out (one UDP session could otherwise send to any address).
# Sign-ups through it count as a shared address, so many of them aren't rate-limited per address.
#
#   apps/server/test/onboarding.sh   (needs: curl, jq, python3, openssl, node 22.18+ and pnpm install)
set -Eeuo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../../.." && pwd)"
work="$(mktemp -d)"
pids=()
cleanup() { for p in "${pids[@]}"; do kill "$p" 2>/dev/null || true; done; rm -rf "$work"; }
trap cleanup EXIT

PORT=28443 API_PORT=28180 WWW=29090 OTHER_PORT=29091 UDP_PORT=29092
HOP_FIRST=28500 HOP_LAST=28504
ADMIN="$(openssl rand -hex 24)"
fail() { echo "✗ $*"; echo "--- server log"; tail -20 "$work/server.log" 2>/dev/null || true; exit 1; }

# REALITY's stand-in cover site, for every installer run here: each one writes the config again,
# and without it the target becomes the real www.example.com (only reachable with internet)
export UMBRA_TARGET_ADDR=127.0.0.1:29443
echo "▸ installing a server into $work"
UMBRA_PREFIX="$work/root" UMBRA_NO_SYSTEM=1 UMBRA_NONINTERACTIVE=1 \
UMBRA_TARGET=www.example.com UMBRA_TARGET_ADDR=127.0.0.1:29443 UMBRA_ADDRESS=127.0.0.1 \
UMBRA_LISTEN=127.0.0.1 UMBRA_PORT=$PORT UMBRA_XHTTP_SOCKET=@umbra-onboarding-$$ UMBRA_NAME="E2E Test" \
UMBRA_HOP_PORTS=$HOP_FIRST-$HOP_LAST \
  bash "$here/../install.sh" install > "$work/install.log" || { cat "$work/install.log"; exit 1; }
etc="$work/root/usr/local/etc/umbra"; lib="$work/root/usr/local/lib/umbra"
umbra() { UMBRA_PREFIX="$work/root" UMBRA_NO_SYSTEM=1 bash "$work/root/usr/local/bin/umbra" "$@"; }
# Everything from here is local (curl applies NO_PROXY even to an explicit --socks5)
unset http_proxy https_proxy HTTP_PROXY HTTPS_PROXY ALL_PROXY all_proxy NO_PROXY no_proxy

echo "▸ onboarding mode: only api.umbra.test and checkout.umbra.test, ports $API_PORT and $WWW"
UMBRA_ONBOARDING_PORTS="$API_PORT,$WWW" umbra onboarding on api.umbra.test checkout.umbra.test > "$work/on.log" ||
  { cat "$work/on.log"; fail "onboarding on failed"; }
grep -q '"routeOnly": false' "$etc/config.json" || fail "sniffing still only routes; fronting would get through"
# Test-only: the .test names point at this machine (Xray's own DNS), and loopback is allowed.
# 127.0.0.3 on the checkout's port stands in for a public DoH resolver (the real ones can't be
# reached from every test machine); front.umbra.test is a made-up name pointing at it.
python3 - "$etc/config.json" "$WWW" <<'PY'
import json, sys
p = sys.argv[1]; c = json.load(open(p))
resolvers = [r for r in c["routing"]["rules"] if "1.1.1.1" in r.get("ip", [])]
assert len(resolvers) == 1, "expected one rule for the DoH resolvers"
resolvers[0]["ip"].append("127.0.0.3"); resolvers[0]["port"] = "443," + sys.argv[2]
c["routing"]["rules"] = [r for r in c["routing"]["rules"] if "geoip:private" not in r.get("ip", [])]
c["outbounds"][0]["settings"]["finalRules"].insert(0, {"action": "allow", "ip": ["127.0.0.0/8"]})  # the rest stays as generated
c["dns"] = {"hosts": {"api.umbra.test": "127.0.0.1", "checkout.umbra.test": "127.0.0.1", "other.umbra.test": "127.0.0.1",
                      "front.umbra.test": "127.0.0.3"}}
json.dump(c, open(p, "w"))
PY

echo "▸ starting the account API, the websites and the server"
(cd "$repo/apps/api" && UMBRA_PEPPER="$(openssl rand -hex 24)" UMBRA_ADMIN_TOKEN="$ADMIN" \
  PADDLE_WEBHOOK_SECRET="$(openssl rand -hex 16)" UMBRA_DB="$work/api.db" PORT=$API_PORT \
  exec node --disable-warning=ExperimentalWarning src/main.ts) > "$work/api.log" 2>&1 & pids+=($!)
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -days 1 -nodes -subj "/CN=www.example.com" \
  -keyout "$work/t.key" -out "$work/t.crt" 2>/dev/null
sed -n '/^cat > "\$work\/target.py"/,/^PY$/p' "$here/e2e.sh" | sed '1d;$d' > "$work/target.py"
sed -n '/^cat > "\$work\/hop.py"/,/^PY$/p' "$here/e2e.sh" | sed '1d;$d' > "$work/hop.py"
python3 -I "$work/target.py" "$work/t.crt" "$work/t.key" & pids+=($!)
python3 -I "$work/hop.py" "$HOP_FIRST" "$HOP_LAST" "$PORT" & pids+=($!)
# The checkout host's site, a hidden site on another address, and another port on this machine
mkdir -p "$work/www" "$work/hidden" && head -c 1000000 /dev/urandom > "$work/www/page.bin"
printf 'secret' > "$work/hidden/secret.txt"
(cd "$work/www" && exec python3 -m http.server "$WWW" --bind 127.0.0.1 >/dev/null 2>&1) & pids+=($!)
(cd "$work/www" && exec python3 -m http.server "$OTHER_PORT" --bind 127.0.0.1 >/dev/null 2>&1) & pids+=($!)
(cd "$work/hidden" && exec python3 -m http.server "$WWW" --bind 127.0.0.2 >/dev/null 2>&1) & pids+=($!)
# The stand-in resolver (HTTPS, like DoH), and something listening for UDP on another address
mkdir -p "$work/resolver" && printf 'resolver' > "$work/resolver/r.txt"
cat > "$work/resolver.py" <<'PY'
import functools, http.server, ssl, sys
ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER); ctx.load_cert_chain(sys.argv[1], sys.argv[2])
class H(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a): pass
srv = http.server.ThreadingHTTPServer(("127.0.0.3", int(sys.argv[3])), functools.partial(H, directory=sys.argv[4]))
srv.socket = ctx.wrap_socket(srv.socket, server_side=True); srv.serve_forever()
PY
python3 -I "$work/resolver.py" "$work/t.crt" "$work/t.key" "$WWW" "$work/resolver" & pids+=($!)
cat > "$work/udp-listen.py" <<'PY'
import socket, sys
s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); s.bind(("127.0.0.2", int(sys.argv[1])))
while True:
    data, _ = s.recvfrom(2048)
    open(sys.argv[2], "a").write(data.decode(errors="replace") + "\n")
PY
: > "$work/udp.log"
python3 -I "$work/udp-listen.py" "$UDP_PORT" "$work/udp.log" & pids+=($!)
# One SOCKS5 UDP session through a client: a few datagrams to each address given, in order
cat > "$work/udp-send.py" <<'PY'
import socket, struct, sys, time
t = socket.create_connection(("127.0.0.1", int(sys.argv[1])), timeout=5)
t.sendall(b"\x05\x01\x00"); assert t.recv(2) == b"\x05\x00", "no SOCKS5"
t.sendall(b"\x05\x03\x00\x01" + bytes(6)); r = t.recv(10); assert r[1] == 0, "no UDP session"
relay = ("127.0.0.1", struct.unpack(">H", r[8:10])[0])
u = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
for target in sys.argv[2:]:
    host, port = target.rsplit(":", 1)
    for _ in range(3):
        u.sendto(bytes(3) + b"\x01" + socket.inet_aton(host) + struct.pack(">H", int(port)) + b"to " + target.encode(), relay)
        time.sleep(0.3)
time.sleep(1)
PY
XRAY_LOCATION_ASSET="$lib" "$lib/xray" run -c "$etc/config.json" > "$work/server.log" 2>&1 & pids+=($!)
for _ in $(seq 50); do curl -fsS "http://127.0.0.1:$API_PORT/health" >/dev/null 2>&1 && break; sleep 0.2; done
sleep 1

echo "▸ registering it as an onboarding server"
umbra onboarding info > "$work/info.json"
[[ "$(jq '.links | length' "$work/info.json")" == 4 ]] || fail "expected 4 onboarding links, got: $(cat "$work/info.json")"
curl -fsS -X PUT -H "Authorization: Bearer $ADMIN" -H 'content-type: application/json' --data @"$work/info.json" \
  "http://127.0.0.1:$API_PORT/internal/onboarding/ob1" >/dev/null || fail "registering the onboarding server failed"
jq -r '.links[]' "$work/info.json" > "$work/links.txt"
(cd "$repo/packages/xray-config" &&
  UMBRA_E2E_LINKS="$work/links.txt" UMBRA_E2E_OUT="$work" npx vitest run test/installer-links.e2e.test.ts >/dev/null) ||
  fail "the app couldn't build configs from the onboarding links"
for f in "$work"/client-*.json; do
  XRAY_LOCATION_ASSET="$lib" "$lib/xray" run -c "$f" > "$f.log" 2>&1 & pids+=($!)
done
sleep 4

get() { # get <socks port> <url> [extra curl args…] → "<http code> <bytes>"
  local port="$1" url="$2"
  shift 2
  curl -s -m 15 --socks5-hostname "127.0.0.1:$port" "$@" "$url" -o "$work/body" -w '%{http_code} %{size_download}' || true
}
while read -r port name; do
  r="$(get "$port" "http://api.umbra.test:$API_PORT/health")"
  [[ "$r" == 200* ]] || fail "$name: the account API wasn't reachable ($r)"
  r="$(get "$port" "http://checkout.umbra.test:$WWW/page.bin")"
  [[ "$r" == "200 1000000" ]] || fail "$name: the checkout host wasn't reachable ($r)"
  r="$(get "$port" "http://other.umbra.test:$WWW/page.bin")"
  [[ "$r" != 200* ]] || fail "$name: another name on the same machine got through"
  r="$(get "$port" "http://127.0.0.1:$WWW/page.bin")"
  [[ "$r" != 200* ]] || fail "$name: a bare IP address got through"
  r="$(get "$port" "http://checkout.umbra.test:$OTHER_PORT/page.bin")"
  [[ "$r" != 200* ]] || fail "$name: an allowed name on another port got through"
  r="$(get "$port" "https://127.0.0.3:$WWW/r.txt" -k)"
  [[ "$r" == 200* ]] || fail "$name: the stand-in DoH resolver wasn't reachable by its address ($r)"
  r="$(get "$port" "https://front.umbra.test:$WWW/r.txt" -k)"
  [[ "$r" != 200* ]] || fail "$name: a made-up name pointing at a resolver's address got through"
  echo "✓ $name: API, checkout and resolver reachable; other names (also one pointing at a resolver), bare IPs and other ports blocked"
done < "$work/ports.txt"

# UDP: routing only sees the first address of a UDP session, so after a datagram to an allowed
# address (the resolver) the same session could send anywhere. So no UDP gets out at all.
for proto in Stealth Turbo; do
  port="$(awk -v n="$proto" '$2 == n { print $1 }' "$work/ports.txt")"
  python3 -I "$work/udp-send.py" "$port" "127.0.0.3:$WWW" "127.0.0.2:$UDP_PORT" || fail "$proto: couldn't open a UDP session through the client"
  [[ ! -s "$work/udp.log" ]] || fail "$proto: a UDP session to an allowed address reached another one ($(head -1 "$work/udp.log"))"
  echo "✓ $proto: UDP to an allowed address doesn't open the way to others"
done

# "Domain fronting": an allowed name on a connection to another address. The app's own client
# already rewrites connections to the name it sees, so use an attacker's client instead: the
# app's config with that switched off, so the made-up name reaches the server as it is.
for proto in Stealth Turbo; do
  jq '.inbounds |= map((if .sniffing then .sniffing.enabled = false else . end) | (if .port then .port += 50 else . end))
      | if .metrics.listen then .metrics.listen |= sub(":(?<p>[0-9]+)$"; ":\((.p | tonumber) + 50)") else . end' \
    "$work/client-$proto.json" > "$work/attacker-$proto.json"
  XRAY_LOCATION_ASSET="$lib" "$lib/xray" run -c "$work/attacker-$proto.json" > "$work/attacker-$proto.log" 2>&1 & pids+=($!)
done
sleep 3
for proto in Stealth Turbo; do
  port="$(( $(awk -v n="$proto" '$2 == n { print $1 }' "$work/ports.txt") + 50 ))"
  # first make sure the attacker's client works at all (or a broken client would look like a pass)
  r="$(curl -s -m 15 --socks5-hostname "127.0.0.1:$port" "http://checkout.umbra.test:$WWW/page.bin" -o /dev/null -w '%{http_code} %{size_download}' || true)"
  [[ "$r" == "200 1000000" ]] || fail "$proto: the attacker's client doesn't work ($r): $(tail -3 "$work/attacker-$proto.log")"
  # the hidden site really is there, on another address (an allowed name must not lead to it)
  r="$(curl -s -m 15 --socks5 "127.0.0.1:$port" -H "Host: checkout.umbra.test" "http://127.0.0.2:$WWW/secret.txt" -o "$work/body" -w '%{http_code}' || true)"
  if [[ "$r" == 200 ]] && grep -q secret "$work/body"; then fail "$proto: fronting reached the hidden site"; fi
  echo "✓ $proto: fronting (allowed name, other address) doesn't reach the other address ($r)"
done

echo "▸ signing up through it"
stealth_port="$(awk '$2 == "Stealth" { print $1 }' "$work/ports.txt")"
for i in $(seq 8); do
  r="$(get "$stealth_port" "http://api.umbra.test:$API_PORT/v1/accounts" -X POST)"
  [[ "$r" == 201* ]] || fail "sign-up $i through the onboarding server: $r"
done
grep -qE '"account_number":"[0-9]{4} [0-9]{4} [0-9]{4} [0-9]{4}"' "$work/body" || fail "no account number in the answer"
echo "✓ 8 sign-ups through one onboarding server (shared address, no per-address limit)"

echo "✓ onboarding: only the account API and the checkout get through"
