// Runs `work(session)` inside a multi-document ACID transaction.
// Retries the whole transaction up to MAX_ATTEMPTS times when MongoDB labels
// the error as transient (e.g. a WriteConflict because another request touched
// the same slot at the same moment), and retries the commit when its result is
// unknown (e.g. a network blip during failover).
const { getClient } = require('../db');

const MAX_ATTEMPTS = 3;
const TXN_OPTIONS = {
  readConcern: { level: 'snapshot' },
  writeConcern: { w: 'majority' },
  readPreference: 'primary',
};

// Simple counters so the concurrency test can report what happened.
const stats = { transientRetries: 0, commitRetries: 0 };

async function runTransaction(work) {
  const session = getClient().startSession();
  try {
    for (let attempt = 1; ; attempt++) {
      session.startTransaction(TXN_OPTIONS);
      let result;
      try {
        result = await work(session);
      } catch (err) {
        if (session.inTransaction()) await session.abortTransaction();
        if (err.hasErrorLabel?.('TransientTransactionError') && attempt < MAX_ATTEMPTS) {
          stats.transientRetries++;
          await sleep(20 * attempt + Math.random() * 30); // small jittered back-off
          continue;
        }
        throw err;
      }
      await commitWithRetry(session);
      return result;
    }
  } finally {
    await session.endSession();
  }
}

async function commitWithRetry(session) {
  for (let attempt = 1; ; attempt++) {
    try {
      await session.commitTransaction();
      return;
    } catch (err) {
      if (err.hasErrorLabel?.('UnknownTransactionCommitResult') && attempt < MAX_ATTEMPTS) {
        stats.commitRetries++;
        continue;
      }
      throw err;
    }
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

module.exports = { runTransaction, stats, MAX_ATTEMPTS };
