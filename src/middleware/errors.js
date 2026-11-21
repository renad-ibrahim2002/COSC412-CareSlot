const { HttpError } = require('../utils/httpError');

function notFoundHandler(_req, _res, next) {
  next(new HttpError(404, 'Route not found'));
}

// Central error handler: known errors get a clean message, database errors are
// translated, and internal details (stack traces, query text) are never sent
// to the client.
// eslint-disable-next-line no-unused-vars
function errorHandler(err, _req, res, _next) {
  if (err instanceof HttpError) {
    return res.status(err.status).json({ error: err.message, ...(err.details ? { details: err.details } : {}) });
  }
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Malformed JSON body' });
  if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Request body too large' });
  // Still conflicting after all transaction retries (very heavy contention on one slot)
  if (err.hasErrorLabel?.('TransientTransactionError')) {
    return res.status(409).json({ error: 'Someone else is booking this slot right now. Please try again.' });
  }
  if (err.code === 11000) return res.status(409).json({ error: 'Duplicate value - this record already exists' });
  if (err.code === 121) return res.status(400).json({ error: 'Document failed database validation' });
  if (err.code === 13) return res.status(403).json({ error: 'Database permission denied' });

  console.error('[error]', err);
  res.status(500).json({ error: 'Internal server error' });
}

module.exports = { notFoundHandler, errorHandler };
