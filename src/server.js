require('dotenv').config({ quiet: true });
const app = require('./app');
const db = require('./db');

for (const key of ['MONGODB_URI', 'JWT_SECRET']) {
  if (!process.env[key]) { console.error(`Missing ${key} in environment (.env)`); process.exit(1); }
}
if (process.env.JWT_SECRET.length < 32) { console.error('JWT_SECRET must be at least 32 characters'); process.exit(1); }

const port = Number(process.env.PORT) || 3000;

db.connect()
  .then(() => {
    const server = app.listen(port, () => console.log(`CareSlot API listening on http://localhost:${port}`));
    const shutdown = () => server.close(() => db.close().then(() => process.exit(0)));
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
  })
  .catch((err) => { console.error('Could not connect to MongoDB:', err.message); process.exit(1); });
