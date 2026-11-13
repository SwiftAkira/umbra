#!/usr/bin/env bash
# Fleet test: the account API (apps/api) plus a real Umbra server in fleet mode.
#
# A customer signs up, pays (a signed Paddle webhook), gets their links from the API, and the
# server's agent (`umbra fleet sync`) lets them in: a file downloads through every protocol, and
# the data used is reported back to the account. When the subscription is canceled the agent
# takes them off again, including an open Turbo session, while the server's own device stays.
#
#   apps/server/test/fleet.sh   (needs: curl, jq, python3, openssl, node 22.18+ and pnpm install)
set -Eeuo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../../.." && pwd)"
work="$(mktemp -d)"
pids=()
cleanup() { for p in "${pids[@]}"; do kill "$p" 2>/dev/null || true; done; rm -rf "$work"; }
trap cleanup EXIT

PORT=28443 API_PORT=28180 XRAY_API=127.0.0.1:28085
HOP_FIRST=28500 HOP_LAST=28504
API="http://127.0.0.1:$API_PORT"
ADMIN="$(openssl rand -hex 24)" PADDLE_SECRET="$(openssl rand -hex 16)"
fail() { echo "✗ $*"; echo "--- API log"; tail -20 "$work/api.log" 2>/dev/null || true; echo "--- server log"; tail -20 "$work/server.log" 2>/dev/null || true; exit 1; }

echo "▸ installing a server into $work"
UMBRA_PREFIX="$work/root" UMBRA_NO_SYSTEM=1 UMBRA_NONINTERACTIVE=1 \
UMBRA_TARGET=www.example.com UMBRA_TARGET_ADDR=127.0.0.1:29443 UMBRA_ADDRESS=127.0.0.1 \
UMBRA_LISTEN=127.0.0.1 UMBRA_PORT=$PORT UMBRA_XHTTP_SOCKET=@umbra-fleet-$$ UMBRA_NAME="E2E Test" \
UMBRA_HOP_PORTS=$HOP_FIRST-$HOP_LAST UMBRA_XRAY_API=$XRAY_API \
  bash "$here/../install.sh" install > "$work/install.log" || { cat "$work/install.log"; exit 1; }
etc="$work/root/usr/local/etc/umbra"; lib="$work/root/usr/local/lib/umbra"
umbra() { UMBRA_PREFIX="$work/root" UMBRA_NO_SYSTEM=1 UMBRA_XRAY_API="$XRAY_API" bash "$work/root/usr/local/bin/umbra" "$@"; }
# Everything from here is local: never let a proxy get in the way (curl applies NO_PROXY even
# to an explicit --socks5, so that has to go too)
unset http_proxy https_proxy HTTP_PROXY HTTPS_PROXY ALL_PROXY all_proxy NO_PROXY no_proxy

echo "▸ starting the account API"
(cd "$repo/apps/api" && UMBRA_PEPPER="$(openssl rand -hex 24)" UMBRA_ADMIN_TOKEN="$ADMIN" \
  PADDLE_WEBHOOK_SECRET="$PADDLE_SECRET" UMBRA_PADDLE_PRICES='{"pri_test": "umbra:month"}' \
  UMBRA_DB="$work/api.db" PORT=$API_PORT exec node --disable-warning=ExperimentalWarning src/main.ts) > "$work/api.log" 2>&1 & pids+=($!)
for _ in $(seq 50); do curl -fsS "$API/health" >/dev/null 2>&1 && break; sleep 0.2; done
curl -fsS "$API/health" >/dev/null || fail "the API didn't start"

echo "▸ registering the server and joining the fleet"
umbra fleet info g1 2>/dev/null > "$work/info.json"
agent="$(curl -fsS -X PUT -H "Authorization: Bearer $ADMIN" -H 'content-type: application/json' \
  --data @"$work/info.json" "$API/internal/servers/s1" | jq -r '.agent_token')"
[[ "$agent" == umbs_* ]] || fail "no agent token"
umbra fleet join "$API" s1 "$agent" > "$work/join.log" || { cat "$work/join.log"; fail "join failed"; }
grep -q '"api"' "$etc/config.json" || fail "the config has no API after joining"
echo "✓ joined as s1"

# Test-only, as in e2e.sh: allow loopback destinations (the test website is on 127.0.0.1)
python3 - "$etc/config.json" <<'PY'
import json, sys
p = sys.argv[1]; c = json.load(open(p))
c["routing"]["rules"] = [r for r in c["routing"]["rules"] if "geoip:private" not in r.get("ip", [])]
c["outbounds"][0]["settings"]["finalRules"] = [{"action": "allow", "ip": ["127.0.0.1/32"]}]
json.dump(c, open(p, "w"))
PY

# The same stand-ins as e2e.sh: a cover website for REALITY, a file to download, the port-hopping relay
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -days 1 -nodes -subj "/CN=www.example.com" \
  -keyout "$work/t.key" -out "$work/t.crt" 2>/dev/null
sed -n '/^cat > "\$work\/target.py"/,/^PY$/p' "$here/e2e.sh" | sed '1d;$d' > "$work/target.py"
sed -n '/^cat > "\$work\/hop.py"/,/^PY$/p' "$here/e2e.sh" | sed '1d;$d' > "$work/hop.py"
python3 -I "$work/target.py" "$work/t.crt" "$work/t.key" & pids+=($!)
mkdir -p "$work/www" && head -c 3000000 /dev/urandom > "$work/www/blob.bin"
(cd "$work/www" && exec python3 -m http.server 29090 --bind 127.0.0.1 >/dev/null 2>&1) & pids+=($!)
python3 -I "$work/hop.py" "$HOP_FIRST" "$HOP_LAST" "$PORT" & pids+=($!)
XRAY_LOCATION_ASSET="$lib" "$lib/xray" run -c "$etc/config.json" > "$work/server.log" 2>&1 & pids+=($!)
sleep 2

echo "▸ a customer signs up and pays"
number="$(curl -fsS -X POST "$API/v1/accounts" | jq -r '.account_number')"
login="$(curl -fsS -X POST -H 'content-type: application/json' \
  --data "{\"account_number\": \"$number\", \"device_name\": \"Test\", \"platform\": \"linux\"}" "$API/v1/login")"
token="$(jq -r '.device_token' <<<"$login")"; account="$(jq -r '.account.account_id' <<<"$login")"
paddle() { # paddle <event id> <type> <status> <occurred unix>
  local body ts sig
  body="$(jq -nc --arg id "$1" --arg type "$2" --arg status "$3" --arg acc "$account" \
    --arg at "$(date -u -d "@$4" +%Y-%m-%dT%H:%M:%SZ)" --arg end "$(date -u -d "@$(($4 + 30 * 86400))" +%Y-%m-%dT%H:%M:%SZ)" \
    '{event_id: $id, event_type: $type, occurred_at: $at, data: {id: "sub_1", status: $status, customer_id: "ctm_1",
      custom_data: {account_id: $acc}, items: [{price: {id: "pri_test"}}],
      current_billing_period: {starts_at: $at, ends_at: $end}}}')"
  ts="$(date +%s)"
  sig="$(printf '%s:%s' "$ts" "$body" | openssl dgst -sha256 -hmac "$PADDLE_SECRET" | awk '{print $NF}')"
  curl -fsS -o /dev/null -X POST -H 'content-type: application/json' -H "Paddle-Signature: ts=$ts;h1=$sig" --data "$body" "$API/webhooks/paddle"
}
paid_at="$(date +%s)"
paddle evt_1 subscription.created active "$paid_at" || fail "the Paddle webhook was refused"
curl -fsS -H "Authorization: Bearer $token" "$API/v1/servers" | jq -r '.servers[0].links[]' > "$work/links.txt"
[[ "$(wc -l < "$work/links.txt")" == 4 ]] || fail "expected 4 links from the API, got: $(cat "$work/links.txt")"
echo "✓ paid, and the API handed out 4 links"

echo "▸ the agent lets them in"
umbra fleet sync | sed 's/^/  /'
for tag in stealth stealth-http turbo; do
  "$lib/xray" api inbounduser --server="$XRAY_API" -tag="$tag" | grep -q '"dev_' || fail "the customer isn't on $tag"
done
echo "✓ on all three inbounds"

# Client side: the app's own code turns the API's links into Xray configs
(cd "$repo/packages/xray-config" &&
  UMBRA_E2E_LINKS="$work/links.txt" UMBRA_E2E_OUT="$work" npx vitest run test/installer-links.e2e.test.ts >/dev/null) ||
  fail "the app couldn't build configs from the API's links"
for f in "$work"/client-*.json; do
  XRAY_LOCATION_ASSET="$lib" "$lib/xray" run -c "$f" > "$f.log" 2>&1 & pids+=($!)
done
sleep 4
download() { curl -s -m 20 --socks5-hostname "127.0.0.1:$1" http://127.0.0.1:29090/blob.bin -o /dev/null -w '%{size_download}' || true; }
while read -r port name; do
  got="$(download "$port")"
  [[ "$got" == 3000000 ]] || fail "$name: got ${got:-nothing} through the tunnel"
  echo "✓ $name: 3 MB through the tunnel"
done < "$work/ports.txt"

echo "▸ the data used reaches the account"
umbra fleet sync >/dev/null
used="$(curl -fsS -H "Authorization: Bearer $token" "$API/v1/account" | jq '.data.used_bytes')"
(( used >= 5 * 3000000 )) || fail "the account shows $used bytes used, expected at least 15 MB"
echo "✓ the account shows $((used / 1000000)) MB used"

echo "▸ umbra doctor and the API's view of the fleet"
doctor="$(umbra doctor 2>&1 || true)"
for want in "Fleet: last sync" "the account API accepts this server" "Xray's API answers"; do
  [[ "$doctor" == *"$want"* ]] || { echo "$doctor"; fail "umbra doctor didn't report: $want"; }
done
curl -fsS -H "Authorization: Bearer $ADMIN" "$API/internal/servers" |
  jq -e '.servers[] | select(.id == "s1") | .quiet == false and .last_seen_seconds_ago < 60' >/dev/null ||
  fail "the API doesn't show s1 checking in"
echo "✓ umbra doctor sees the fleet working, and the API shows s1 checking in"

echo "▸ the subscription is canceled"
paddle evt_2 subscription.canceled canceled "$((paid_at + 1))" || fail "the cancel webhook was refused"
sync_out="$(umbra fleet sync)"
echo "  $sync_out"
[[ "$sync_out" == *"Turbo restarted"* ]] || fail "the agent didn't restart Turbo after removing the customer"
"$lib/xray" api inbounduser --server="$XRAY_API" -tag=turbo | grep -q '"me"' || fail "the server's own device was removed"
sleep 2
# The clients are still running: even their open Turbo session must be gone now
while read -r port name; do
  got="$(download "$port")"
  [[ "${got:-0}" == 0 ]] || fail "$name still works after canceling (${got} bytes)"
  echo "✓ $name: refused"
done < "$work/ports.txt"

echo "▸ the server gets a new IP in place"
addr_out="$(umbra address 192.0.2.10)"
[[ "$addr_out" == *"now hands out 192.0.2.10"* ]] || { echo "$addr_out"; fail "umbra address didn't tell the API"; }
host="$(curl -fsS -H "Authorization: Bearer $ADMIN" "$API/internal/servers" | jq -r '.servers[] | select(.id == "s1") | .host')"
[[ "$host" == 192.0.2.10 ]] || fail "the API still has $host for s1"
echo "✓ umbra address updated the API's lists"

echo "✓ fleet: sign-up, payment, access, data used and cancellation work end to end"
