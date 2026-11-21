# CareSlot API

Node.js + Express backend for the CareSlot clinic appointment system (COSC 412, Renad Ibrahim and Talal AlHamer).

## Requirements

| Tool | Version used | Download |
|---|---|---|
| Node.js | 22 LTS (20+ works) | https://nodejs.org |
| MongoDB Community Server | 8.0 | https://www.mongodb.com/try/download/community |
| MongoDB Database Tools (mongodump/mongorestore) | 100.x | https://www.mongodb.com/try/download/database-tools |
| MongoDB Compass (optional) | latest | https://www.mongodb.com/try/download/compass |

Transactions need a **replica set**. Use either a local 3-member replica set or a MongoDB Atlas cluster. Atlas clusters are already replica sets.

## Setup

```bash
npm install
cp .env.example .env        # then fill in the passwords and JWT secret
```

### Option A: MongoDB Atlas
1. In Atlas, create a database user `clinicAdmin` with the *Atlas admin* role. Put its connection string in `MONGODB_ADMIN_URI`.
2. Run `npm run setup:db-users`. This creates `careslot_app` (least-privilege API user) and `careslot_backup`.
   On Atlas you can instead create these users in the UI with a custom role that has the same privileges as `db/setup-users.js`.
3. Put the `careslot_app` connection string in `MONGODB_URI`.

### Option B: local replica set (macOS / Linux)
```bash
mkdir -p ~/rs/db1 ~/rs/db2 ~/rs/db3
openssl rand -base64 756 > ~/rs/keyfile && chmod 400 ~/rs/keyfile
for i in 1 2 3; do mongod --replSet rs0 --port 2701$i --dbpath ~/rs/db$i --bind_ip 127.0.0.1 --fork --logpath ~/rs/db$i.log; done
mongosh --port 27011 --eval 'rs.initiate({_id:"rs0",members:[{_id:0,host:"127.0.0.1:27011"},{_id:1,host:"127.0.0.1:27012"},{_id:2,host:"127.0.0.1:27013"}]})'
mongosh --port 27011 --eval 'db.getSiblingDB("admin").createUser({user:"clinicAdmin",pwd:"<password>",roles:["root"]})'
npm run setup:db-users
# restart all three mongod processes with  --keyFile ~/rs/keyfile  to enforce authentication
```

## Run

```bash
npm run seed     # recreates collections, validators, indexes and mock data
npm start        # http://localhost:3000/api/health
```

All seeded accounts use the password `CareSlot2026!`, for example `clinic.admin@careslot.bh`, `fatema.receptionist@careslot.bh`, `dr.noor.abdulla@careslot.bh` and `sara.al.hashimi@careslot.bh`.

## Tests (the API must be running)

| Command | What it shows |
|---|---|
| `npm run test:crud` | Full appointment life cycle through the API |
| `npm run test:rbac` | 13 operations x 4 roles permission matrix, field-level hiding, escalation attempts |
| `npm run test:concurrency` | 20 simultaneous bookings, burst test, optimistic locking, rollback, unique index |
| `npm run test:security` | NoSQL injection, validation, JWT tampering, brute force, bcrypt, headers |
| `npm run test:db-privileges` | What the API's database account can and cannot do |
| `npm run test:failover` | Primary step-down during bookings (local replica set) |
| `npm run test:recovery` | Backup, simulated data loss, full restore |

Each test re-seeds the database first. Restart the API between test files to reset the in-memory rate limiter.

## Backup and restore

```bash
npm run backup                                              # backups/careslot-<UTC time>.archive.gz + .sha256
./scripts/restore.sh backups/careslot-<time>.archive.gz      # full point-in-time restore
./scripts/restore.sh backups/careslot-<time>.archive.gz appointments   # one collection
```

Nightly schedule (cron): `0 2 * * * cd /path/to/careslot-api && ./scripts/backup.sh >> logs/backup.log 2>&1`

## Project structure

```
src/server.js, src/app.js     start-up and middleware pipeline
src/db.js                     MongoDB connection (majority writes, retryable writes)
src/middleware/               auth (JWT), rbac, sanitize (operator guard), validate (Joi), errors
src/services/booking.js       book / reschedule / cancel transactions
src/utils/transaction.js      transaction runner with retries
src/routes/                   auth, users, doctors, slots, patients, appointments, prescriptions, admin
db/setup-users.js, db/seed.js database roles/users, validators, indexes, mock data
scripts/backup.sh, restore.sh backup and recovery
tests/                        test scripts used for the report screenshots
```
