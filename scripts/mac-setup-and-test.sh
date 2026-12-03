#!/usr/bin/env bash
# CareSlot - one-command local setup and full test run (macOS / Linux).
#
#   bash scripts/mac-setup-and-test.sh
#
# What it does (safe to run again; it reuses what already exists):
#   1. checks that node, mongod, mongosh and mongodump are installed
#   2. creates a local 3-member replica set in ~/careslot-rs (ports 27011-27013) with a keyfile
#   3. creates the admin user and writes a .env with random passwords and a JWT secret
#   4. npm install, encryption setup, database users, seed data
#   5. runs every test file (restarting the API between files) and saves the output
#      in test-results/, plus a summary in test-results/SUMMARY.txt
#
# Stop the database afterwards with:   bash scripts/mac-setup-and-test.sh stop
set -uo pipefail
cd "$(dirname "$0")/.." || exit 1
ROOT="$(pwd)"
RS="${CARESLOT_RS_DIR:-$HOME/careslot-rs}"
PORTS=(27011 27012 27013)
RESULTS="$ROOT/test-results"
B=$'\e[1m'; G=$'\e[32m'; R=$'\e[31m'; N=$'\e[0m'
say() { echo "${B}==> $*${N}"; }
die() { echo "${R}ERROR: $*${N}"; exit 1; }

admin_pwd() { [[ -f "$RS/admin-password" ]] && cat "$RS/admin-password"; }

stop_db() {
  local pwd; pwd="$(admin_pwd)"
  for p in "${PORTS[@]}"; do
    if [[ -n "$pwd" ]]; then
      mongosh --quiet --port "$p" -u clinicAdmin -p "$pwd" --authenticationDatabase admin \
        --eval 'db.getSiblingDB("admin").shutdownServer({force:true})' >/dev/null 2>&1
    fi
    mongosh --quiet --port "$p" --eval 'db.getSiblingDB("admin").shutdownServer({force:true})' >/dev/null 2>&1
  done
  sleep 2
}

if [[ "${1:-}" == "stop" ]]; then
  pkill -f "node src/server.js" 2>/dev/null; stop_db; echo "Stopped the API and the replica set."; exit 0
fi

# ---------------------------------------------------------------- 1. tools
say "Checking tools"
missing=()
for t in node npm mongod mongosh mongodump mongorestore; do command -v "$t" >/dev/null || missing+=("$t"); done
if ((${#missing[@]})); then
  echo "${R}Missing: ${missing[*]}${N}"
  echo "On a Mac with Homebrew (https://brew.sh), install them with:"
  echo "  brew install node@22"
  echo "  brew tap mongodb/brew && brew install mongodb-community@8.0 mongosh mongodb-database-tools"
  echo "then open a new terminal and run this script again."
  exit 1
fi
echo "node $(node -v) | $(mongod --version | head -1) | mongosh $(mongosh --version) | $(mongodump --version | head -1)"

# macOS lets a process open only 256 files by default. MongoDB keeps one file per collection and
# index, and every test re-seeds the database, so it needs a much higher limit (it recommends 64000).
ulimit -n 64000 2>/dev/null || ulimit -n 10240 2>/dev/null || true
if (( $(ulimit -n) < 4096 )); then
  die "the open-file limit is only $(ulimit -n). Run:  ulimit -n 10240  and then this script again."
fi
echo "open-file limit for MongoDB: $(ulimit -n)"

# ---------------------------------------------------------------- 2. replica set
start_members() { # $1 = extra args (e.g. --keyFile ...)
  for i in 1 2 3; do
    local p="${PORTS[$((i-1))]}"
    if mongosh --quiet --port "$p" --eval 'db.runCommand({ping:1}).ok' >/dev/null 2>&1; then continue; fi
    mongod --replSet rs0 --port "$p" --dbpath "$RS/db$i" --bind_ip 127.0.0.1 --fork --logpath "$RS/db$i.log" $1 >/dev/null \
      || die "mongod on port $p did not start - see $RS/db$i.log"
  done
}
RSURI="mongodb://127.0.0.1:27011,127.0.0.1:27012,127.0.0.1:27013/?replicaSet=rs0&serverSelectionTimeoutMS=2000"
wait_primary() { # $1 = mongosh auth args
  for _ in $(seq 1 60); do
    if mongosh --quiet "$RSURI" $1 --eval 'quit(db.hello().isWritablePrimary?0:1)' >/dev/null 2>&1; then return 0; fi
    sleep 1
  done
  die "the replica set has no primary after 60 s"
}

if [[ ! -f "$RS/admin-password" ]]; then
  say "Creating the replica set in $RS (first run)"
  mkdir -p "$RS/db1" "$RS/db2" "$RS/db3"
  [[ -f "$RS/keyfile" ]] || { openssl rand -base64 756 > "$RS/keyfile"; chmod 400 "$RS/keyfile"; }
  start_members ""
  mongosh --quiet --port 27011 --eval 'try { rs.status() } catch (e) { rs.initiate({_id:"rs0",members:[{_id:0,host:"127.0.0.1:27011"},{_id:1,host:"127.0.0.1:27012"},{_id:2,host:"127.0.0.1:27013"}]}) }' >/dev/null
  wait_primary ""
  PW="$(openssl rand -hex 16)"
  mongosh --quiet "$RSURI" --eval "db.getSiblingDB('admin').createUser({user:'clinicAdmin',pwd:'$PW',roles:['root']})" >/dev/null \
    || die "could not create the admin user"
  echo "$PW" > "$RS/admin-password"; chmod 600 "$RS/admin-password"
  say "Restarting the members with authentication (keyfile)"
  for p in "${PORTS[@]}"; do mongosh --quiet --port "$p" --eval 'db.getSiblingDB("admin").shutdownServer({force:true})' >/dev/null 2>&1; done
  sleep 3
fi
ADMIN_PW="$(admin_pwd)"
# members started earlier with the macOS default limit of 256 open files must be restarted
for p in "${PORTS[@]}"; do
  pid="$(pgrep -f "mongod --replSet rs0 --port $p" | head -1)"
  if [[ -n "$pid" ]] && command -v launchctl >/dev/null; then
    say "Restarting the running replica set so it gets the higher open-file limit"; stop_db; break
  fi
done
say "Starting the replica set with authentication"
start_members "--keyFile $RS/keyfile"
wait_primary "-u clinicAdmin -p $ADMIN_PW --authenticationDatabase admin"
echo "${G}Replica set rs0 is up on ports 27011-27013${N}"

# ---------------------------------------------------------------- 3. .env
HOSTS="127.0.0.1:27011,127.0.0.1:27012,127.0.0.1:27013"
if [[ ! -f .env ]]; then
  say "Writing .env with random passwords"
  APP_PW="$(openssl rand -hex 16)"; BK_PW="$(openssl rand -hex 16)"; JWT="$(openssl rand -hex 48)"
  cat > .env <<EOF
MONGODB_URI=mongodb://careslot_app:$APP_PW@$HOSTS/careslot?replicaSet=rs0&authSource=careslot
DB_NAME=careslot
MONGODB_ADMIN_URI=mongodb://clinicAdmin:$ADMIN_PW@$HOSTS/?replicaSet=rs0&authSource=admin
APP_DB_PASSWORD=$APP_PW
BACKUP_DB_PASSWORD=$BK_PW
BACKUP_URI=mongodb://careslot_backup:$BK_PW@$HOSTS/?replicaSet=rs0&authSource=admin
BACKUP_DIR=./backups
BACKUP_RETENTION_DAYS=7
JWT_SECRET=$JWT
JWT_EXPIRES_IN=1h
CSFLE_MASTER_KEY_PATH=./keys/master-key.txt
PORT=3000
EOF
  chmod 600 .env
else
  echo ".env already exists - keeping it"
fi

# ---------------------------------------------------------------- 4. install + database setup
say "npm install"
npm install --no-audit --no-fund >/dev/null || die "npm install failed"
say "Encryption setup, database users, seed data"
npm run -s setup:encryption || die "setup:encryption failed"
npm run -s setup:db-users   || die "setup:db-users failed"
node db/seed.js             || die "seed failed"

# ---------------------------------------------------------------- 5. tests
mkdir -p "$RESULTS"

start_api() {
  pkill -f "node src/server.js" 2>/dev/null; sleep 1
  node src/server.js > "$RESULTS/api.log" 2>&1 &

  for _ in $(seq 1 30); do curl -s localhost:3000/api/health >/dev/null 2>&1 && return 0; sleep 1; done
  echo "${R}API did not start:${N}"; tail -20 "$RESULTS/api.log"; exit 1
}
TESTS=(crud rbac concurrency security db-privileges encryption failover recovery)
: > "$RESULTS/SUMMARY.txt"
for t in "${TESTS[@]}"; do
  say "Test: $t"
  start_api
  npm run -s "test:$t" 2>&1 | tee "$RESULTS/$t.txt"
  code=${PIPESTATUS[0]}
  line="$(grep -E 'Result:|passed' "$RESULTS/$t.txt" | tail -1 | sed $'s/\e\\[[0-9;]*m//g' | xargs)"
  printf '%-14s %s %s\n' "$t" "$([[ $code == 0 ]] && echo PASS || echo FAIL)" "$line" | tee -a "$RESULTS/SUMMARY.txt"
done
pkill -f "node src/server.js" 2>/dev/null

say "Summary (also in test-results/SUMMARY.txt)"
cat "$RESULTS/SUMMARY.txt"
echo
echo "The replica set is still running. Start the demo with:  npm start   then open http://localhost:3000"
echo "Stop everything with:  bash scripts/mac-setup-and-test.sh stop"
