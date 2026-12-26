#!/bin/sh
# Runs every server test, each against its own local server and empty storage.
cd "$(dirname "$0")/.." || exit 1
folder=$(mktemp -d)
stop() { for child in $(pgrep -P "$1"); do stop "$child"; done; kill "$1" 2>/dev/null; }

run() { # name, port, inspector port, command
  WRANGLER_SEND_METRICS=false npx -y wrangler@4.45.0 dev --port "$2" --inspector-port "$3" --ip 127.0.0.1 \
    --persist-to "$folder/$1" > "$folder/$1.log" 2>&1 &
  server=$!
  for _ in $(seq 1 30); do sleep 1; curl -s -m 1 "http://127.0.0.1:$2/api/scores" > /dev/null && break; done
  $4 > "$folder/$1.out" 2>&1 || touch "$folder/failed"
  stop "$server"
}
run input 8811 9311 "node worker/test.mjs http://127.0.0.1:8811 input" &
run ranking 8812 9312 "node worker/test.mjs http://127.0.0.1:8812 ranking" &
run party 8813 9313 "node --no-warnings worker/party.test.mjs http://127.0.0.1:8813" &
wait
for name in input ranking party; do
  echo "== $name: $(grep -c '^pass' "$folder/$name.out") passed"
  grep -v '^pass' "$folder/$name.out"
  grep -i 'error' "$folder/$name.log" | head -5
done
[ ! -e "$folder/failed" ]
