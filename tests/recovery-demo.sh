#!/usr/bin/env bash
# Backup & recovery test: back up, cause a "disaster", restore, verify.
set -euo pipefail
cd "$(dirname "$0")/.."
# load .env safely (values contain '&', so it must not be sourced as shell code)
while IFS='=' read -r k v; do [[ $k =~ ^[A-Z_]+$ ]] && export "$k=$v"; done < .env
B='\033[1m'; R='\033[31m'; G='\033[32m'; C='\033[36m'; N='\033[0m'

echo -e "${B}CareSlot - backup & recovery test${N}"
echo -e "\n${C}${B}1. Database before the backup${N}"
node tests/counts.js --details

echo -e "\n${C}${B}2. Nightly backup (careslot_backup user, read-only role)${N}"
./scripts/backup.sh
ARCHIVE=$(ls -t backups/careslot-*.archive.gz | head -1)

echo -e "\n${C}${B}3. Disaster: an admin script deletes all appointments and drops prescriptions${N}"
node -e "
require('dotenv').config({quiet:true});const {MongoClient}=require('mongodb');(async()=>{const c=new MongoClient(process.env.MONGODB_ADMIN_URI);await c.connect();const db=c.db(process.env.DB_NAME);
const d=await db.collection('appointments').deleteMany({});await db.collection('prescriptions').drop();
console.log('  deleted '+d.deletedCount+' appointments, dropped prescriptions');await c.close()})()"
echo -e "  ${R}After the incident:${N}"
node tests/counts.js --details

echo -e "\n${C}${B}4. Restore from $(basename "$ARCHIVE")${N}"
START=$(date +%s.%N)
./scripts/restore.sh "$ARCHIVE"
END=$(date +%s.%N)
printf "  restore time: %.1f s\n" "$(echo "$END - $START" | bc)"

echo -e "\n${C}${B}5. Verify${N}"
node tests/counts.js --details
echo -e "  ${G}All collections, validators and indexes are back.${N}"
