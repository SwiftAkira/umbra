#!/usr/bin/env bash
# End-to-end test: run the real installer in a sandbox, start the server it
# generated, import its share links with the app's own parser/config builder,
# and download a file through every protocol (and through automatic mode).
#
#   apps/server/test/e2e.sh            (needs: curl, python3, openssl, node + pnpm install)
set -Eeuo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../../.." && pwd)"
work="$(mktemp -d)"
pids=()
cleanup() { for p in "${pids[@]}"; do kill "$p" 2>/dev/null || true; done; rm -rf "$work"; }
trap cleanup EXIT

PORT=28443
HOP_FIRST=28500 HOP_LAST=28504 # port hopping range (a relay stands in for the router + iptables rule)
CDN_PORT=28453                 # the relay's port; a stand-in CDN edge listens on 127.0.0.2 (same port)
CDN_NAME=relay.example.test
echo "▸ installing into $work"
UMBRA_PREFIX="$work/root" UMBRA_NO_SYSTEM=1 UMBRA_NONINTERACTIVE=1 \
UMBRA_TARGET=www.example.com UMBRA_TARGET_ADDR=127.0.0.1:29443 UMBRA_ADDRESS=127.0.0.1 \
UMBRA_LISTEN=127.0.0.1 UMBRA_PORT=$PORT UMBRA_XHTTP_SOCKET=@umbra-e2e-$$ UMBRA_NAME="E2E Test" \
UMBRA_HOP_PORTS=$HOP_FIRST-$HOP_LAST \
  bash "$here/../install.sh" install > "$work/install.log"
etc="$work/root/usr/local/etc/umbra"; lib="$work/root/usr/local/lib/umbra"
test -s "$etc/links/me.txt" || { cat "$work/install.log"; echo "no links written"; exit 1; }
echo "✓ installer finished, $(wc -l < "$etc/links/me.txt") links"
# Confirm the default and
# verify that disabling it survives configuration regeneration.
queue_command() {
  UMBRA_PREFIX="$work/root" UMBRA_NO_SYSTEM=1 UMBRA_NONINTERACTIVE=1 \
    UMBRA_TARGET_ADDR=127.0.0.1:29443 UMBRA_LISTEN=127.0.0.1 UMBRA_XHTTP_SOCKET=@umbra-e2e-$$ \
    bash "$here/../install.sh" "$@"
}
check_queue() {
  python3 - "$etc/config.json" "$1" <<'PY'
import json, sys
with open(sys.argv[1]) as f:
    inbounds = json.load(f)["inbounds"]
found = [(i["tag"], opt) for i in inbounds
         for opt in i.get("streamSettings", {}).get("sockopt", {}).get("customSockopt", [])]
queue = dict(system="linux", network="tcp", level="6", opt="25", type="int", value="65536")
assert found == ([("stealth", queue)] if sys.argv[2] == "on" else []), found
PY
}
if [[ -e /proc/sys/net/ipv4/tcp_notsent_lowat ]]; then
  check_queue on
  cp "$etc/users" "$work/users.orig"
  cp "$etc/links/me.txt" "$work/links.orig"
  queue_command latency off >/dev/null
  check_queue off
  queue_command repair >/dev/null
  check_queue off
  queue_command latency on >/dev/null
  check_queue on
  cmp "$work/users.orig" "$etc/users"
  cmp "$work/links.orig" "$etc/links/me.txt"
  echo "✓ TCP queue threshold applies only to the outer listener and survives repair"
fi


# The only way into the helper is an authenticated Stealth+ stream to
# the exact reserved tuple. Reassembled traffic re-enters normal routing.
cp "$etc/users" "$work/bond.users"
cp "$etc/links/me.txt" "$work/bond.links"
check_bond() {
  python3 - "$etc/config.json" "$1" <<'PY'
import json, sys
with open(sys.argv[1]) as f:
    c = json.load(f)
ins = [x for x in c["inbounds"] if x["tag"] == "bond-egress"]
outs = [x for x in c["outbounds"] if x["tag"] == "bond"]
rules = c["routing"]["rules"]
assert c["outbounds"][0]["tag"] == "direct"
if sys.argv[2] == "on":
    assert len(ins) == len(outs) == 1
    assert ins[0]["listen"] == outs[0]["settings"]["address"] == "127.0.0.1"
    assert ins[0]["port"] == 48572 and outs[0]["settings"]["port"] == 48571
    assert ins[0]["settings"]["clients"][0]["id"] != outs[0]["settings"]["id"]
    assert rules.pop(0) == dict(inboundTag=["stealth-http"], ip=["127.0.0.1/32"],
                                network="tcp", port=48571, outboundTag="bond")
else:
    assert not ins and not outs
assert rules[0] == {"ip":["geoip:private"], "outboundTag":"block"}
PY
}
check_bond off
queue_command bond on >/dev/null
check_bond on
queue_command repair >/dev/null
check_bond on
queue_command bond off >/dev/null
check_bond off
cmp "$work/bond.users" "$etc/users"
cmp "$work/bond.links" "$etc/links/me.txt"
echo "✓ bonding is opt-in, loopback-only, reversible and preserves links"

# The installer only accepts the Xray download whose SHA-256 is written in it. This machine's
# was just checked by installing; the others (Raspberry Pi) are compared with the release here,
# so a wrong one can't slip in when XRAY_VERSION changes.
xray_version="$(sed -n 's/^XRAY_VERSION="\(.*\)"$/\1/p' "$here/../install.sh")"
while read -r var asset; do
  pinned="$(sed -n "s/^$var=\"\([0-9a-f]\{64\}\)\"\$/\1/p" "$here/../install.sh")"
  theirs="$(curl -fsSL --retry 3 "https://github.com/XTLS/Xray-core/releases/download/$xray_version/$asset.dgst" |
    grep -m1 -iE '^SHA2?-?256' | sed -E 's/.*= *//' | tr -d '[:space:]' | tr 'A-F' 'a-f' || true)"
  [[ -n "$pinned" && "$pinned" == "$theirs" ]] || { echo "✗ $asset: the checksum in install.sh ($var) isn't the release's"; exit 1; }
done <<'EOF'
XRAY_SHA256_64 Xray-linux-64.zip
XRAY_SHA256_ARM64 Xray-linux-arm64-v8a.zip
XRAY_SHA256_ARM32 Xray-linux-arm32-v7a.zip
EOF
echo "✓ the Xray checksums in install.sh are the release's, for all three processors"

# The CDN relay, with a CDN name (as on a server of your own). This writes the config again, so
# it needs the stand-in cover site's address too: without it REALITY's target became the real
# www.example.com, and Stealth and Stealth+ only passed on machines that could reach it.
UMBRA_PREFIX="$work/root" UMBRA_NO_SYSTEM=1 UMBRA_NONINTERACTIVE=1 UMBRA_LISTEN=127.0.0.1 UMBRA_XHTTP_SOCKET=@umbra-e2e-$$ \
UMBRA_TARGET_ADDR=127.0.0.1:29443 UMBRA_CDN_ANY_PORT=1 bash "$here/../install.sh" cdn on "$CDN_NAME" "$CDN_PORT" > "$work/cdn.log"
grep -q '"target": "127.0.0.1:29443"' "$etc/config.json" || { echo "✗ REALITY's target isn't the stand-in cover site"; exit 1; }
grep -q "%20Relay$" "$etc/links/me.txt" || { cat "$work/cdn.log"; echo "no Relay link"; exit 1; }
echo "✓ relay on: $(wc -l < "$etc/links/me.txt") links"

# Another cover website: new links (REALITY's name, Turbo's certificate and pin), the relay kept.
# Every protocol below runs on these links.
old_pin="$(sed -n 's/.*pinSHA256=\([0-9a-f]*\).*/\1/p' "$etc/links/me.txt" | head -1)"
UMBRA_PREFIX="$work/root" UMBRA_NO_SYSTEM=1 UMBRA_NONINTERACTIVE=1 UMBRA_LISTEN=127.0.0.1 UMBRA_XHTTP_SOCKET=@umbra-e2e-$$ \
UMBRA_TARGET_ADDR=127.0.0.1:29443 UMBRA_TARGET=www.example.org bash "$here/../install.sh" cover > "$work/cover.log"
new_pin="$(sed -n 's/.*pinSHA256=\([0-9a-f]*\).*/\1/p' "$etc/links/me.txt" | head -1)"
if [[ "$(grep -c 'sni=www.example.org' "$etc/links/me.txt")" -ge 4 && "$(grep -c 'sni=www.example.com' "$etc/links/me.txt")" == 0 ]] &&
  [[ -n "$new_pin" && "$new_pin" != "$old_pin" ]] && grep -q "%20Relay$" "$etc/links/me.txt" && grep -q '"serverNames": \["www.example.org"\]' "$etc/config.json"; then
  echo "✓ another cover website: new links, the relay kept"
else
  cat "$work/cover.log"; echo "✗ umbra cover didn't change the links as expected"; exit 1
fi
UMBRA_PREFIX="$work/root" UMBRA_NO_SYSTEM=1 UMBRA_NONINTERACTIVE=1 bash "$here/../install.sh" cover www.microsoft.com > "$work/cover2.log" 2>&1 &&
  { echo "✗ umbra cover took a cover website Xray warns about"; exit 1; }
grep -q "makes a block more likely" "$work/cover2.log" || { cat "$work/cover2.log"; echo "✗ umbra cover gave the wrong reason"; exit 1; }
echo "✓ umbra cover refuses a cover website Xray warns about"

# Never let a proxy get in the way of local test traffic (curl applies NO_PROXY even to an
# explicit --socks5, so that goes too). After the install: it may need a proxy to download Xray.
unset http_proxy https_proxy HTTP_PROXY HTTPS_PROXY ALL_PROXY all_proxy NO_PROXY no_proxy

# Test-only: the server refuses private/loopback destinations by default (good!),
# but our test website lives on 127.0.0.1.
python3 - "$etc/config.json" <<'PY'
import json, sys
p = sys.argv[1]; c = json.load(open(p))
c["routing"]["rules"] = [r for r in c["routing"]["rules"] if "geoip:private" not in r.get("ip", [])]
c["outbounds"][0]["settings"]["finalRules"].insert(0, {"action": "allow", "ip": ["127.0.0.1/32"]})  # the rest stays as generated
json.dump(c, open(p, "w"))
PY

# A stand-in "cover website" for REALITY and a test file to download
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -days 1 -nodes -subj "/CN=www.example.com" \
  -keyout "$work/t.key" -out "$work/t.crt" 2>/dev/null
cat > "$work/target.py" <<'PY'
import ssl, http.server, socketserver, sys
class S(socketserver.ThreadingMixIn, http.server.HTTPServer): daemon_threads = True
class H(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a): pass
ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER); ctx.minimum_version = ssl.TLSVersion.TLSv1_3
ctx.load_cert_chain(sys.argv[1], sys.argv[2]); ctx.set_alpn_protocols(["h2", "http/1.1"])
srv = S(("127.0.0.1", 29443), H); srv.socket = ctx.wrap_socket(srv.socket, server_side=True); srv.serve_forever()
PY
python3 -I "$work/target.py" "$work/t.crt" "$work/t.key" & pids+=($!)
mkdir -p "$work/www" && head -c 3000000 /dev/urandom > "$work/www/blob.bin"
(cd "$work/www" && exec python3 -m http.server 29090 --bind 127.0.0.1 >/dev/null 2>&1) & pids+=($!)
XRAY_LOCATION_ASSET="$lib" "$lib/xray" run -c "$etc/config.json" > "$work/server.log" 2>&1 & pids+=($!)

# What the router + `umbra hop on` do on a real server: every port in the range reaches Turbo.
# One upstream socket per (client, port), like NAT, so each hop looks like a new path to Turbo.
cat > "$work/hop.py" <<'PY'
import selectors, socket, sys
first, last, target = int(sys.argv[1]), int(sys.argv[2]), ("127.0.0.1", int(sys.argv[3]))
sel, up = selectors.DefaultSelector(), {}
for port in range(first, last + 1):
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); s.bind(("127.0.0.1", port)); sel.register(s, selectors.EVENT_READ, None)
while True:
    for key, _ in sel.select():
        s, back = key.fileobj, key.data
        data, addr = s.recvfrom(65535)
        if back:  # from Turbo, back to the client through the port it came in on
            back[0].sendto(data, back[1])
            continue
        k = (addr, s.getsockname()[1])
        if k not in up:
            u = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); u.connect(target)
            up[k] = u; sel.register(u, selectors.EVENT_READ, (s, addr))
        up[k].send(data)
PY
python3 -I "$work/hop.py" "$HOP_FIRST" "$HOP_LAST" "$PORT" & pids+=($!)

# What the CDN does: ends the visitor's TLS (HTTP/2) with a certificate for the CDN name, then
# makes its own HTTP/1.1 requests to the server (TLS again, any certificate: Cloudflare's "Full"
# mode), streaming the answers back. Like Cloudflare's edge in front of an origin.
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -days 1 -nodes -subj "/CN=$CDN_NAME" \
  -addext "subjectAltName=DNS:$CDN_NAME" -keyout "$work/edge.key" -out "$work/edge.crt" 2>/dev/null
edge_pin="$(openssl x509 -in "$work/edge.crt" -noout -fingerprint -sha256 | cut -d= -f2 | tr -d ':' | tr 'A-F' 'a-f')"
cat > "$work/edge.mjs" <<'JS'
import http2 from "node:http2";
import https from "node:https";
import { readFileSync } from "node:fs";
const [crt, key, port] = process.argv.slice(2);
const HOP = new Set(["connection", "keep-alive", "transfer-encoding", "proxy-connection", "te", "upgrade", "host"]);
const agent = new https.Agent({ keepAlive: true, rejectUnauthorized: false });
let requests = 0;
http2
  .createSecureServer({ cert: readFileSync(crt), key: readFileSync(key), allowHTTP1: true }, (req, res) => {
    requests++;
    const host = req.headers[":authority"] ?? req.headers.host;
    const headers = Object.fromEntries(Object.entries(req.headers).filter(([k]) => !k.startsWith(":") && !HOP.has(k)));
    const up = https.request({ host: "127.0.0.1", port: Number(port), method: req.method, path: req.url, headers: { ...headers, host }, agent, servername: host }, (r) => {
      res.writeHead(r.statusCode ?? 502, Object.fromEntries(Object.entries(r.headers).filter(([k]) => !HOP.has(k))));
      r.pipe(res);
    });
    up.on("error", () => res.destroy());
    req.pipe(up);
  })
  .listen(Number(port), "127.0.0.2");
process.on("SIGTERM", () => { console.log(`edge: ${requests} requests`); process.exit(0); });
JS
node "$work/edge.mjs" "$work/edge.crt" "$work/edge.key" "$CDN_PORT" > "$work/edge.log" 2>&1 & edge_pid=$!; pids+=("$edge_pid")
# Apps reach the CDN by its name; here the name is the stand-in edge, which we pin instead of a CA
sed -i "s#@$CDN_NAME:$CDN_PORT?#@127.0.0.2:$CDN_PORT?#; /%20Relay$/ s#&fp=chrome#\&fp=chrome\&insecure=1\&pcs=$edge_pin#" "$etc/links/me.txt"
sleep 2

# Client side: the app's own code turns the links into Xray configs
cd "$repo/packages/xray-config"
UMBRA_E2E_PROFILES="E2E Test · Stealth|E2E Test · Stealth+|E2E Test · Turbo|E2E Test · Turbo Hop|E2E Test · Relay" \
UMBRA_E2E_LINKS="$etc/links/me.txt" UMBRA_E2E_OUT="$work" npx vitest run test/installer-links.e2e.test.ts >/dev/null
for f in "$work"/client-*.json; do
  XRAY_LOCATION_ASSET="$lib" "$lib/xray" run -c "$f" > "$f.log" 2>&1 & pids+=($!)
done
sleep 4

fail=0
while read -r port name; do
  got="$(curl -s -m 30 --socks5-hostname "127.0.0.1:$port" http://127.0.0.1:29090/blob.bin -o /dev/null -w '%{size_download}' || true)"
  if [[ "$got" == "3000000" ]]; then echo "✓ $name: 3 MB through the tunnel"; else echo "✗ $name: got ${got:-nothing}"; fail=1; fi
done < "$work/ports.txt"
# Turbo Hop again on the same tunnel, after it has hopped to other ports a few times
hop_port="$(awk '$2 == "Turbo-Hop" { print $1 }' "$work/ports.txt")"
sleep 16
got="$(curl -s -m 30 --socks5-hostname "127.0.0.1:$hop_port" http://127.0.0.1:29090/blob.bin -o /dev/null -w '%{size_download}' || true)"
if [[ "$got" == "3000000" ]]; then echo "✓ Turbo Hop: 3 MB again after hopping ports"; else echo "✗ Turbo Hop after hopping: got ${got:-nothing}"; fail=1; fi

# Private addresses are refused where connections are made too, not only by the routing rule
# (which this test switched off, letting just 127.0.0.1 through): that second check is what stops
# a name that shows a public address when routed and a private one when connected to. The
# stand-in CDN edge on 127.0.0.2 would answer if the connection got there.
stealth_port="$(awk '$2 == "Stealth" { print $1 }' "$work/ports.txt")"
got="$(curl -s -k -m 8 --socks5-hostname "127.0.0.1:$stealth_port" "https://127.0.0.2:$CDN_PORT/" -o /dev/null -w '%{http_code}' || true)"
if [[ "$got" == "000" ]]; then echo "✓ a private address other than the test's own is refused where connections are made"; else echo "✗ a private address got through the tunnel (HTTP $got)"; fail=1; fi

# The relay's traffic really went through the stand-in CDN, not around it
kill "$edge_pid" 2>/dev/null; sleep 0.5
edge_requests="$(awk '/^edge:/ { print $2 }' "$work/edge.log")"
if [[ "${edge_requests:-0}" -gt 0 ]]; then echo "✓ Relay: through the stand-in CDN ($edge_requests requests)"; else echo "✗ Relay: nothing went through the CDN"; fail=1; fi

[[ "$fail" == 0 ]] || { echo "--- server log"; tail -20 "$work/server.log"; exit 1; }
echo "✓ all protocols work end to end"
