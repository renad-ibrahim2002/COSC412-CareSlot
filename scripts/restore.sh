#!/usr/bin/env bash
# CareSlot restore.
#   ./scripts/restore.sh backups/careslot-<stamp>.archive.gz             full restore
#   ./scripts/restore.sh backups/careslot-<stamp>.archive.gz appointments  one collection only (no oplog replay)
# Verifies the checksum, then restores with --drop (replace the damaged data)
# and --oplogReplay (bring the data to the exact moment the dump finished).
# Runs as the clinic administrator - the backup user is deliberately not able to write.
set -euo pipefail
cd "$(dirname "$0")/.."
# load .env safely (values contain '&', so it must not be sourced as shell code)
while IFS='=' read -r k v; do [[ $k =~ ^[A-Z_]+$ ]] && export "$k=$v"; done < .env

FILE="${1:?usage: restore.sh <archive.gz> [collection]}"
COLL="${2:-}"
DB="${DB_NAME:-careslot}"
# Restores run as the clinic administrator (the backup user cannot write).
RESTORE_URI="${RESTORE_URI:-${MONGODB_ADMIN_URI:?MONGODB_ADMIN_URI is not set in .env}}"

echo "[restore] verifying checksum of $(basename "$FILE")"
( cd "$(dirname "$FILE")" && sha256sum -c "$(basename "$FILE").sha256" --quiet ) && echo "[restore] checksum OK"

if [[ -n "$COLL" ]]; then
  echo "[restore] restoring only $DB.$COLL"
  mongorestore --uri="$RESTORE_URI" --gzip --archive="$FILE" --nsInclude="$DB.$COLL" --drop --quiet
else
  # Full disaster recovery: every collection + users/roles, then the oplog
  # captured during the dump is replayed so all collections match one moment.
  # (--oplogReplay cannot be combined with --nsInclude, so this mode is all-or-nothing.)
  echo "[restore] full restore (all collections, users and roles, with oplog replay)"
  mongorestore --uri="$RESTORE_URI" --gzip --archive="$FILE" --drop --oplogReplay --quiet
fi
echo "[restore] finished $(date -u +%FT%TZ)"
