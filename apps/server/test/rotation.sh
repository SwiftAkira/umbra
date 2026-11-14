#!/usr/bin/env bash
# Rotation test: replacing a server with a fresh one, make-before-break, with real servers.
#
# Server A joins the fleet with an enrollment token (`umbra fleet enroll`) and carries a paying
# customer. Then the account API's own rotation engine replaces it: its stand-in provider boots
# server B on this machine from the exact cloud-init script the API generates (installer + enroll).
# B joins and gets the customer; A leaves the lists but keeps the customer's open connections
# while it drains; then A is retired and "deleted", and the customer carries on through B.
#
#   apps/server/test/rotation.sh   (needs: curl, jq, python3, openssl, node 22.18+ and pnpm install)
set -Eeuo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../../.." && pwd)"
work="$(mktemp -d)"
pids=()
cleanup() {
  for p in "${pids[@]}"; do kill "$p" 2>/dev/null || true; done
  for f in "$work"/*.pid; do [[ -f "$f" ]] && kill "$(cat "$f")" 2>/dev/null || true; done
  [[ -n "${KEEP:-}" ]] || rm -rf "$work"
}
trap cleanup EXIT

API_PORT=28180
API="http://127.0.0.1:$API_PORT"
ADMIN="$(openssl rand -hex 24)" PADDLE_SECRET="$(openssl rand -hex 16)"
fail() {
  echo "✗ $*"
  for f in api a/server b/server b/boot; do echo "--- $f"; tail -15 "$work/$f.log" 2>/dev/null || true; done
  exit 1
}

# Settings of the two servers: same machine, their own ports, directories and Xray APIs
server_env() { # server_env <a|b> → the variables a server of that name is installed with
  local n="$1" port=28443 api=127.0.0.1:28085
  [[ "$n" == b ]] && port=28444 api=127.0.0.1:28086
  printf '%s\n' "UMBRA_PREFIX=$work/$n/root" UMBRA_NO_SYSTEM=1 UMBRA_TARGET=www.example.com \
    UMBRA_TARGET_ADDR=127.0.0.1:29443 UMBRA_ADDRESS=127.0.0.1 UMBRA_LISTEN=127.0.0.1 "UMBRA_PORT=$port" \
    "UMBRA_XHTTP_SOCKET=@umbra-rot-$n-$$" "UMBRA_XRAY_API=$api"
}
umbra() { # umbra <a|b> <command…>
  local n="$1" e
  shift
  mapfile -t e < <(server_env "$n")
  env "${e[@]}" bash "$work/$n/root/usr/local/bin/umbra" "$@"
}
# Test-only, as in e2e.sh: loopback destinations are allowed (the test website is on 127.0.0.1);
# then start the server's Xray in the background
start_xray() { # start_xray <a|b>
  local n="$1" etc="$work/$1/root/usr/local/etc/umbra" lib="$work/$1/root/usr/local/lib/umbra"
  python3 - "$etc/config.json" <<'PY'
import json, sys
p = sys.argv[1]; c = json.load(open(p))
c["routing"]["rules"] = [r for r in c["routing"]["rules"] if "geoip:private" not in r.get("ip", [])]
c["outbounds"][0]["settings"]["finalRules"].insert(0, {"action": "allow", "ip": ["127.0.0.1/32"]})  # the rest stays as generated
json.dump(c, open(p, "w"))
PY
  XRAY_LOCATION_ASSET="$lib" setsid "$lib/xray" run -c "$etc/config.json" > "$work/$n/server.log" 2>&1 < /dev/null &
  echo $! > "$work/xray-$n.pid"
  sleep 2
}
mkdir -p "$work/a" "$work/b"

echo "▸ installing server A"
mapfile -t a_env < <(server_env a)
env "${a_env[@]}" UMBRA_NONINTERACTIVE=1 UMBRA_NAME="E2E Test" bash "$here/../install.sh" install > "$work/a/install.log" ||
  { cat "$work/a/install.log"; exit 1; }
unset http_proxy https_proxy HTTP_PROXY HTTPS_PROXY ALL_PROXY all_proxy NO_PROXY no_proxy

echo "▸ starting the account API and the test websites"
(cd "$repo/apps/api" && UMBRA_PEPPER="$(openssl rand -hex 24)" UMBRA_ADMIN_TOKEN="$ADMIN" \
  PADDLE_WEBHOOK_SECRET="$PADDLE_SECRET" UMBRA_PADDLE_PRICES='{"pri_test": "umbra:month"}' \
  UMBRA_DB="$work/api.db" PORT=$API_PORT exec node --disable-warning=ExperimentalWarning src/main.ts) > "$work/api.log" 2>&1 & pids+=($!)
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -days 1 -nodes -subj "/CN=www.example.com" \
  -keyout "$work/t.key" -out "$work/t.crt" 2>/dev/null
sed -n '/^cat > "\$work\/target.py"/,/^PY$/p' "$here/e2e.sh" | sed '1d;$d' > "$work/target.py"
python3 -I "$work/target.py" "$work/t.crt" "$work/t.key" & pids+=($!)
mkdir -p "$work/www" && head -c 2000000 /dev/urandom > "$work/www/blob.bin"
(cd "$work/www" && exec python3 -m http.server 29090 --bind 127.0.0.1 >/dev/null 2>&1) & pids+=($!)
for _ in $(seq 50); do curl -fsS "$API/health" >/dev/null 2>&1 && break; sleep 0.2; done
curl -fsS "$API/health" >/dev/null || fail "the API didn't start"
admin() { curl -fsS -H "Authorization: Bearer $ADMIN" -H 'content-type: application/json' "$@"; }

echo "▸ A joins with an enrollment token"
enroll="$(admin -X POST --data '{"server_id": "tokyo-1", "group_id": "g1"}' "$API/internal/enrollments" | jq -r .enroll_token)"
# The token through the environment (it stays off the command line); B's comes from the API's script
UMBRA_ENROLL_TOKEN="$enroll" umbra a fleet enroll "$API" > "$work/a/enroll.log" 2>&1 || { cat "$work/a/enroll.log"; fail "enrolling A failed"; }
grep -q 'Enrolled as "tokyo-1"' "$work/a/enroll.log" || fail "A didn't enroll as tokyo-1"
umbra a fleet enroll "$API" "$enroll" > /dev/null 2>&1 && fail "A enrolled twice"
start_xray a
admin -X PATCH --data '{"placement": {"provider": "hetzner", "provider_id": "local-a", "region": "test", "size": "test"}}' \
  "$API/internal/servers/tokyo-1" > /dev/null
echo "✓ A enrolled as tokyo-1"

echo "▸ a customer pays and connects through A"
number="$(curl -fsS -X POST "$API/v1/accounts" | jq -r '.account_number')"
login="$(curl -fsS -X POST -H 'content-type: application/json' \
  --data "{\"account_number\": \"$number\", \"device_name\": \"Test\", \"platform\": \"linux\"}" "$API/v1/login")"
token="$(jq -r '.device_token' <<<"$login")"; account="$(jq -r '.account.account_id' <<<"$login")"
at="$(date -u +%Y-%m-%dT%H:%M:%SZ)"; end="$(date -u -d '+30 days' +%Y-%m-%dT%H:%M:%SZ)"
body="$(jq -nc --arg acc "$account" --arg at "$at" --arg end "$end" '{event_id: "evt_1", event_type: "subscription.created",
  occurred_at: $at, data: {id: "sub_1", status: "active", customer_id: "ctm_1", custom_data: {account_id: $acc},
  items: [{price: {id: "pri_test"}}], current_billing_period: {starts_at: $at, ends_at: $end}}}')"
ts="$(date +%s)"; sig="$(printf '%s:%s' "$ts" "$body" | openssl dgst -sha256 -hmac "$PADDLE_SECRET" | awk '{print $NF}')"
curl -fsS -o /dev/null -X POST -H 'content-type: application/json' -H "Paddle-Signature: ts=$ts;h1=$sig" --data "$body" "$API/webhooks/paddle" ||
  fail "the Paddle webhook was refused"
# The first server list puts the account in a group (g1, A's); then A's agent lets it in
curl -fsS -H "Authorization: Bearer $token" "$API/v1/servers" > /dev/null || fail "no server list for the customer"
umbra a fleet sync | sed "s/^/  /"

clients() { # clients <dir> <port base>: the app's own code turns the API's current links into configs, and runs them
  local dir="$1" base="$2"
  mkdir -p "$dir"
  curl -fsS -H "Authorization: Bearer $token" "$API/v1/servers" | jq -r '.servers[0].links[]' > "$dir/links.txt"
  (cd "$repo/packages/xray-config" && UMBRA_E2E_LINKS="$dir/links.txt" UMBRA_E2E_OUT="$dir" UMBRA_E2E_PORT_BASE="$base" \
    UMBRA_E2E_PROFILES="E2E Test · Stealth|E2E Test · Stealth+|E2E Test · Turbo" \
    npx vitest run test/installer-links.e2e.test.ts >/dev/null) || fail "the app couldn't build configs from the links"
  for f in "$dir"/client-*.json; do
    XRAY_LOCATION_ASSET="$work/a/root/usr/local/lib/umbra" "$work/a/root/usr/local/lib/umbra/xray" run -c "$f" > "$f.log" 2>&1 & pids+=($!)
  done
  sleep 3
}
download() { curl -s -m 20 --socks5-hostname "127.0.0.1:$1" http://127.0.0.1:29090/blob.bin -o /dev/null -w '%{size_download}' || true; }
works() { # works <dir> <label>: every protocol downloads the file
  local port name got
  while read -r port name; do
    got="$(download "$port")"
    [[ "$got" == 2000000 ]] || fail "$2, $name: got ${got:-nothing}"
  done < "$1/ports.txt"
}
clients "$work/old" 29180
works "$work/old" "through A"
echo "✓ the customer gets through A on every protocol"

echo "▸ the rotation engine replaces A"
cat > "$work/boot.sh" <<BOOT
# The stand-in provider's "new server": runs the cloud-init script it was given, here
set -euo pipefail
mapfile -t e < "$work/b.env"
env "\${e[@]}" bash "\$1" > "$work/b/boot.log" 2>&1
echo local-b
BOOT
cat > "$work/destroy.sh" <<DESTROY
# The stand-in provider deleting a server: stop its Xray
case "\$1" in local-a) n=a ;; local-b) n=b ;; *) exit 0 ;; esac
kill "\$(cat "$work/xray-\$n.pid")" 2>/dev/null || true
echo "\$1" >> "$work/destroyed.txt"
DESTROY
server_env b > "$work/b.env"
driver() { # driver start|tick [server id]
  local cmd="$1"
  shift
  (cd "$repo/apps/api" && ROT_BOOT="$work/boot.sh" ROT_DESTROY="$work/destroy.sh" ROT_API="$API" ROT_WORK="$work" \
    ROT_INSTALLER="file://$here/../install.sh" ROT_DRAIN_MINUTES=1 \
    node --disable-warning=ExperimentalWarning "$here/rotation-driver.mts" "$cmd" "$work/api.db" "$@")
}
state="$(driver start tokyo-1)" || fail "the rotation didn't start"
[[ "$(jq -r .state <<<"$state")" == waiting ]] || fail "expected waiting after ordering B: $state"
new="$(jq -r .newServer <<<"$state")"
grep -q "Enrolled as \"$new\"" "$work/b/boot.log" || fail "B didn't enroll from its cloud-init script"
echo "✓ B booted from the API's cloud-init script and enrolled as $new"
start_xray b
umbra b fleet sync > /dev/null

state="$(driver tick)"
[[ "$(jq -r .state <<<"$state")" == draining ]] || fail "expected draining once B is live: $state"
listed="$(curl -fsS -H "Authorization: Bearer $token" "$API/v1/servers" | jq -r '[.servers[].id] | join(" ")')"
[[ "$listed" == "$new" ]] || fail "the customer should only be handed B now, got: $listed"
umbra a fleet sync | sed "s/^/  /"
works "$work/old" "through A while it drains"
clients "$work/new" 29600
works "$work/new" "through B"
echo "✓ make-before-break: only B in the list, A keeps the customer while draining, B works"

echo "▸ A's time is up (1 minute)"
sleep 61
umbra a fleet sync | sed "s/^/  /"
state="$(driver tick)"
[[ "$(jq -r .state <<<"$state")" == "done" ]] || fail "expected done: $state"
grep -qx local-a "$work/destroyed.txt" || fail "A wasn't deleted at the provider"
active="$(admin "$API/internal/servers" | jq -r '.servers[] | select(.id == "tokyo-1") | .active')"
[[ "$active" == false ]] || fail "A is still active"
placement="$(admin "$API/internal/servers" | jq -c --arg id "$new" '.servers[] | select(.id == $id) | .placement')"
[[ "$placement" == '{"provider":"hetzner","provider_id":"local-b","region":"test","size":"test"}' ]] ||
  fail "B didn't take over A's placement: $placement"
sleep 1
got="$(download "$(awk '$2 == "Stealth" { print $1 }' "$work/old/ports.txt")")"
[[ "${got:-0}" == 0 ]] || fail "A still works after it was deleted"
works "$work/new" "through B after A is gone"
echo "✓ A retired and deleted; the customer carries on through B"

echo "✓ rotation: a fresh server took over, make-before-break, from the API's own cloud-init script"
