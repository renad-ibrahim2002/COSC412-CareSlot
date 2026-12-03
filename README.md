# CareSlot – Clinic Appointment System

CareSlot is a MongoDB-backed appointment system for small clinics, built for COSC 412 (Implementation of Database Systems) by Renad Ibrahim and Talal AlHamer.

It has three parts, all in this folder:

| Part | Where | What it does |
|---|---|---|
| Database | MongoDB 8.0 replica set (local or Atlas) | 7 collections with `$jsonSchema` validators, indexes, transactions, encrypted diagnoses |
| API / back end | `src/` | Node.js + Express REST API: login (JWT), role-based access control, CRUD, booking transactions |
| Demo interface | `public/` | Simple HTML/JavaScript web page served by the API at `http://localhost:3000` |

---

## 1. Tools and versions

| Tool | Version used | Download |
|---|---|---|
| Node.js (includes npm) | 22 LTS (22.x; 20.x also works) | https://nodejs.org/en/download |
| MongoDB Community Server | 8.0 | https://www.mongodb.com/try/download/community |
| MongoDB Shell (mongosh) | 2.x | https://www.mongodb.com/try/download/shell |
| MongoDB Database Tools (mongodump / mongorestore) | 100.x | https://www.mongodb.com/try/download/database-tools |
| MongoDB Compass (optional, to browse the data) | 1.x (latest) | https://www.mongodb.com/try/download/compass |
| Git for Windows (Windows only, provides Git Bash for the backup scripts) | 2.x (latest) | https://git-scm.com/download/win |
| A web browser | Chrome, Edge or Firefox (latest) | – |
| MongoDB Atlas (optional, instead of a local replica set) | M0 free tier or higher | https://www.mongodb.com/cloud/atlas/register |

npm packages (installed automatically by `npm install`, exact versions are locked in `package-lock.json`):

| Package | Version | Used for |
|---|---|---|
| express | 5.3.0 | Web server and routing |
| mongodb | 7.9.0 | Official MongoDB Node.js driver |
| mongodb-client-encryption | 7.2.2 | Client-Side Field Level Encryption of the diagnosis |
| jsonwebtoken | 9.0.3 | Login tokens (JWT, HS256) |
| bcryptjs | 3.0.3 | Password hashing (cost 12) |
| joi | 18.3.2 | Input validation |
| helmet | 8.3.0 | Security headers |
| express-rate-limit | 8.7.4 | Request rate limiting |
| dotenv | 18.0.10 | Loads settings from `.env` |

> Check your versions with `node -v`, `npm -v`, `mongod --version`, `mongosh --version` and `mongodump --version`.
> On Windows, make sure the MongoDB `bin` folders (for example `C:\Program Files\MongoDB\Server\8.0\bin` and the Database Tools `bin` folder) are on your **PATH**, then open a new terminal.

---

## Quick start on macOS / Linux (one command)

If Node.js, MongoDB 8.0, mongosh and the Database Tools are installed (step 1), this script creates a local replica set, writes `.env` with random passwords, sets up encryption, users and seed data, and runs every test:

```bash
bash scripts/mac-setup-and-test.sh          # results are saved in test-results/ (summary in test-results/SUMMARY.txt)
npm start                                   # then open http://localhost:3000
bash scripts/mac-setup-and-test.sh stop     # stop the API and the replica set
```

On a Mac with Homebrew, the tools can be installed with `brew install node@22` and `brew tap mongodb/brew && brew install mongodb-community@8.0 mongosh mongodb-database-tools`. The steps below do the same setup by hand (and are needed on Windows).

## 2. Install the project

```bash
# in the project folder
npm install
```

Create your settings file from the template:

```bash
# macOS / Linux / Git Bash
cp .env.example .env
```
```powershell
# Windows PowerShell
Copy-Item .env.example .env
```

Open `.env` and fill in every `CHANGE_ME`:

- `APP_DB_PASSWORD`, `BACKUP_DB_PASSWORD` – passwords you choose for the two restricted database users (put the same values inside `MONGODB_URI` and `BACKUP_URI`).
- `MONGODB_ADMIN_URI` – the admin connection (password you choose in step 3).
- `JWT_SECRET` – at least 32 random characters. Generate one with:
  `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"`

The `.env` file and the `keys/` folder are in `.gitignore` and must never be committed.

---

## 3. Start the database

Transactions need a **replica set**, so use **one** of the two options below.

### Option A – Local 3-member replica set (needed for the failover test)

**Windows (PowerShell):**

```powershell
# 1. Folders for the three members
mkdir $HOME\rs\db1, $HOME\rs\db2, $HOME\rs\db3

# 2. Shared keyfile for authentication between members
node -e "require('fs').writeFileSync(process.env.USERPROFILE+'\\rs\\keyfile', require('crypto').randomBytes(756).toString('base64'))"

# 3. Start the three members WITHOUT authentication first (each in its own window, or with Start-Process)
foreach ($i in 1,2,3) { Start-Process mongod -ArgumentList "--replSet rs0 --port 2701$i --dbpath $HOME\rs\db$i --bind_ip 127.0.0.1" }

# 4. Create the replica set and the admin user (wait a few seconds after step 3)
mongosh --port 27011 --eval "rs.initiate({_id:'rs0',members:[{_id:0,host:'127.0.0.1:27011'},{_id:1,host:'127.0.0.1:27012'},{_id:2,host:'127.0.0.1:27013'}]})"
mongosh --port 27011 --eval "db.getSiblingDB('admin').createUser({user:'clinicAdmin',pwd:'<your admin password>',roles:['root']})"
```

Then **close the three `mongod` windows** and restart them **with authentication**:

```powershell
foreach ($i in 1,2,3) { Start-Process mongod -ArgumentList "--replSet rs0 --port 2701$i --dbpath $HOME\rs\db$i --bind_ip 127.0.0.1 --keyFile $HOME\rs\keyfile" }
```

**macOS / Linux:**

```bash
mkdir -p ~/rs/db1 ~/rs/db2 ~/rs/db3
openssl rand -base64 756 > ~/rs/keyfile && chmod 400 ~/rs/keyfile
for i in 1 2 3; do mongod --replSet rs0 --port 2701$i --dbpath ~/rs/db$i --bind_ip 127.0.0.1 --fork --logpath ~/rs/db$i.log; done
mongosh --port 27011 --eval 'rs.initiate({_id:"rs0",members:[{_id:0,host:"127.0.0.1:27011"},{_id:1,host:"127.0.0.1:27012"},{_id:2,host:"127.0.0.1:27013"}]})'
mongosh --port 27011 --eval 'db.getSiblingDB("admin").createUser({user:"clinicAdmin",pwd:"<your admin password>",roles:["root"]})'
# stop the three members, then restart each one with:  --keyFile ~/rs/keyfile
```

The default connection strings in `.env.example` already point to `127.0.0.1:27011–27013` with `replicaSet=rs0`.

### Option B – MongoDB Atlas

1. Create a free cluster (M0) in Atlas. Atlas clusters are already replica sets, and TLS is on by default.
2. *Database Access*: create a user `clinicAdmin` with the **Atlas admin** role.
3. *Network Access*: add your current IP address.
4. In `.env`, set `MONGODB_ADMIN_URI` to the `mongodb+srv://clinicAdmin:...` connection string, and set `MONGODB_URI` and `BACKUP_URI` to the same cluster with the `careslot_app` / `careslot_backup` users (see the commented Atlas example in `.env.example`).

---

## 4. Set up the database (run once, in this order)

```bash
npm run setup:encryption   # creates keys/master-key.txt, the key vault and the data key for the diagnosis
npm run setup:db-users     # creates the restricted careslot_app and careslot_backup users and their roles
npm run seed               # recreates the collections, validators, indexes and mock data
```

> **Atlas note:** `setup:db-users` creates custom roles with database commands. If your Atlas tier refuses this, create the same users and custom roles in the Atlas UI (*Database Access → Custom Roles*) using the privileges listed at the top of `db/setup-users.js`.

**Important – the master key:** `keys/master-key.txt` encrypts every diagnosis. Without it, the encrypted diagnoses can never be read again, even from a backup. Keep a copy somewhere safe (outside the project folder and outside Git), and do not delete it after seeding.

---

## 5. Run the API and the demo interface

```bash
npm start
```

- API health check: http://localhost:3000/api/health → `{"status":"ok"}`
- **Demo interface:** http://localhost:3000

All seeded accounts use the password `CareSlot2026!`. The login page has one-click buttons for these four:

| Role | Email | What to try in the demo |
|---|---|---|
| Patient | `sara.al.hashimi@careslot.bh` | Search a doctor, book a free slot, reschedule or cancel it, see own diagnosis and prescriptions |
| Receptionist | `fatema.receptionist@careslot.bh` | Check patients in, mark no-shows, cancel, book for a patient by name – no medical data is shown |
| Doctor | `dr.noor.abdulla@careslot.bh` | See own schedule, complete a checked-in visit with a diagnosis (stored encrypted), write a prescription |
| Admin | `clinic.admin@careslot.bh` | Monthly report (per specialty, status, no-show rate, busiest days and hours), audit log, deactivate staff |

The interface only decides what to *show*; every action is a real API call, so the server still enforces authentication, RBAC, validation, transactions and encryption. The API can also be called directly with Postman (endpoints are listed in the final report).

---

## 6. Run the tests

Start the API in one terminal (`npm start`), then run the tests in another terminal. Each test re-seeds the database first. **Restart the API between test files** to reset the in-memory login rate limiter.

| Command | What it shows |
|---|---|
| `npm run test:crud` | Full appointment life cycle through the API |
| `npm run test:rbac` | 13 operations × 4 roles permission matrix, field-level hiding, escalation attempts |
| `npm run test:concurrency` | 20 simultaneous bookings, burst test, optimistic locking, rollback, unique index |
| `npm run test:security` | NoSQL injection, validation, JWT tampering, brute force, bcrypt, headers |
| `npm run test:db-privileges` | What the API's database account can and cannot do |
| `npm run test:encryption` | Diagnosis stored as ciphertext, who can read it, validator rejects plaintext, key vault permissions |
| `npm run test:failover` | Primary step-down during live bookings (local replica set only) |
| `npm run test:recovery` | Backup, simulated data loss, full restore (needs bash: Git Bash on Windows) |

Last full run: all 8 test files passed (85 checks plus the backup-and-restore test) on MongoDB 8.0.38, Node.js 26 and macOS, using `bash scripts/mac-setup-and-test.sh`.

`npm run test:all` runs them one after another (restart the API first if a test reports HTTP 429).

---

## 7. Backup and restore

The scripts are bash scripts. On **Windows**, run them from **Git Bash** (installed with Git for Windows) in the project folder, or use `npm run backup` from Git Bash.

```bash
npm run backup                                                          # backups/careslot-<UTC time>.archive.gz + .sha256
./scripts/restore.sh backups/careslot-<time>.archive.gz                 # full point-in-time restore
./scripts/restore.sh backups/careslot-<time>.archive.gz appointments    # restore one collection
```

The backup includes the encryption key vault (`encryption.__keyVault`) but **not** the master key file, so a stolen backup cannot be decrypted. Back up `keys/master-key.txt` separately.

Nightly schedule:
- macOS / Linux (cron): `0 2 * * * cd /path/to/careslot && ./scripts/backup.sh >> logs/backup.log 2>&1`
- Windows (Task Scheduler): run `"C:\Program Files\Git\bin\bash.exe" -c "cd /c/path/to/careslot && ./scripts/backup.sh >> logs/backup.log 2>&1"` daily at 02:00.

---

## 8. Project structure

```
public/                       demo interface (index.html, app.js, style.css)
src/server.js, src/app.js     start-up and middleware pipeline (also serves public/)
src/db.js                     MongoDB connection (majority writes, retryable writes, encryption start-up)
src/middleware/               auth (JWT), rbac, sanitize (operator guard), validate (Joi), errors
src/services/booking.js       book / reschedule / cancel transactions
src/utils/transaction.js      transaction runner with retries
src/utils/fieldEncryption.js  Client-Side Field Level Encryption of the diagnosis
src/routes/                   auth, users, doctors, slots, patients, appointments, prescriptions, admin
db/setup-encryption.js        master key, key vault and data key
db/setup-users.js             least-privilege database roles and users
db/seed.js                    collections, validators, indexes and mock data
scripts/backup.sh, restore.sh backup and recovery
scripts/mac-setup-and-test.sh one-command local setup and full test run (macOS / Linux)
tests/                        test scripts used for the report screenshots
```

## 9. Troubleshooting

| Problem | Fix |
|---|---|
| `Encryption master key not found` when starting the API | Run `npm run setup:encryption`, then `npm run seed`. |
| `Data key "careslot-diagnosis-key" not found` | Run `npm run setup:encryption` with the same `MONGODB_ADMIN_URI` as the API's database. |
| `Transaction numbers are only allowed on a replica set member` | MongoDB is running as a single server. Start the replica set (step 3) or use Atlas. |
| `Authentication failed` | The password in `MONGODB_URI` must match `APP_DB_PASSWORD` that was used in `setup:db-users`. |
| `TooManyFilesOpen` or `read ECONNRESET` during the tests (macOS) | macOS allows only 256 open files per program. Run `ulimit -n 10240` before starting `mongod`; `scripts/mac-setup-and-test.sh` does this for you. |
| HTTP 429 in the tests | Restart the API (`Ctrl+C`, then `npm start`) to reset the rate limiter. |
| `mongod` / `mongodump` is not recognised (Windows) | Add the MongoDB `bin` folders to PATH and open a new terminal. |
