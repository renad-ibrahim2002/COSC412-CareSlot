#!/usr/bin/env bash
# CareSlot nightly backup.
#   - mongodump of the whole replica set with --oplog, so the dump is a
#     consistent point-in-time snapshot even while the clinic is booking
#   - gzip-compressed single archive file, named with the UTC timestamp
#   - runs as careslot_backup, which has the read-only "backup" role
#   - keeps the last BACKUP_RETENTION_DAYS days of archives
# Schedule (cron, 02:00 every night):
#   0 2 * * * cd /opt/careslot-api && ./scripts/backup.sh >> logs/backup.log 2>&1
set -euo pipefail
cd "$(dirname "$0")/.."
# load .env safely (values contain '&', so it must not be sourced as shell code)
while IFS='=' read -r k v; do [[ $k =~ ^[A-Z_]+$ ]] && export "$k=$v"; done < .env

BACKUP_DIR="${BACKUP_DIR:-./backups}"
RETENTION="${BACKUP_RETENTION_DAYS:-7}"
STAMP="$(date -u +%Y-%m-%dT%H-%M-%SZ)"
FILE="$BACKUP_DIR/careslot-$STAMP.archive.gz"
mkdir -p "$BACKUP_DIR"

echo "[backup] $(date -u +%FT%TZ) starting mongodump -> $FILE"
mongodump --uri="$BACKUP_URI" --oplog --gzip --archive="$FILE" --quiet
chmod 600 "$FILE"   # backups contain medical data: owner-only access

SIZE=$(du -h "$FILE" | cut -f1)
SHA=$(sha256sum "$FILE" | cut -d' ' -f1)
echo "$SHA  $(basename "$FILE")" > "$FILE.sha256"   # integrity check before any restore
echo "[backup] done: $SIZE, sha256 ${SHA:0:16}..."

DELETED=$(find "$BACKUP_DIR" -name 'careslot-*.archive.gz*' -mtime +"$RETENTION" -print -delete | wc -l)
echo "[backup] retention: removed $DELETED file(s) older than $RETENTION days"
