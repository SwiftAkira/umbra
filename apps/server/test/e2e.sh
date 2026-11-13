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
echo "▸ installing into $work"
UMBRA_PREFIX="$work/root" UMBRA_NO_SYSTEM=1 UMBRA_NONINTERACTIVE=1 \
UMBRA_TARGET=www.example.com UMBRA_TARGET_ADDR=127.0.0.1:29443 UMBRA_ADDRESS=127.0.0.1 \
UMBRA_LISTEN=127.0.0.1 UMBRA_PORT=$PORT UMBRA_XHTTP_SOCKET=@umbra-e2e-$$ UMBRA_NAME="E2E Test" \
UMBRA_HOP_PORTS=$HOP_FIRST-$HOP_LAST \
  bash "$here/../install.sh" install > "$work/install.log"
etc="$work/root/usr/local/etc/umbra"; lib="$work/root/usr/local/lib/umbra"
test -s "$etc/links/me.txt" || { cat "$work/install.log"; echo "no links written"; exit 1; }
echo "✓ installer finished, $(wc -l < "$etc/links/me.txt") links"
# Never let a proxy get in the way of local test traffic (curl applies NO_PROXY even to an
# explicit --socks5, so that goes too). After the install: it may need a proxy to download Xray.
unset http_proxy https_proxy HTTP_PROXY HTTPS_PROXY ALL_PROXY all_proxy NO_PROXY no_proxy

# Test-only: the server refuses private/loopback destinations by default (good!),
# but our test website lives on 127.0.0.1.
python3 - "$etc/config.json" <<'PY'
import json, sys
p = sys.argv[1]; c = json.load(open(p))
c["routing"]["rules"] = [r for r in c["routing"]["rules"] if "geoip:private" not in r.get("ip", [])]
c["outbounds"][0]["settings"]["finalRules"] = [{"action": "allow", "ip": ["127.0.0.1/32"]}]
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
sleep 2

# Client side: the app's own code turns the links into Xray configs
cd "$repo/packages/xray-config"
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

[[ "$fail" == 0 ]] || { echo "--- server log"; tail -20 "$work/server.log"; exit 1; }
echo "✓ all protocols work end to end"
