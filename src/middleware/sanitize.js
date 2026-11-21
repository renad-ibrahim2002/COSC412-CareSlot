// NoSQL-injection guard.
// Rejects any request whose body, query string or route params contain an
// object key that starts with "$" (MongoDB operators such as $ne, $gt, $where)
// or contains "." (path traversal into nested fields).
//
// Why reject instead of silently strip (like express-mongo-sanitize)?
//  1. express-mongo-sanitize rewrites req.query, which is a read-only getter in
//     Express 5, so it throws on every request.
//  2. A request carrying operators is never legitimate for this API, so a clear
//     400 is better than quietly changing what the client sent.
const { badRequest } = require('../utils/httpError');

const MAX_DEPTH = 10;

function findBadKey(value, path = '', depth = 0) {
  if (depth > MAX_DEPTH) return path || '(root)';
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const hit = findBadKey(value[i], `${path}[${i}]`, depth + 1);
      if (hit) return hit;
    }
  } else if (value && typeof value === 'object') {
    for (const key of Object.keys(value)) {
      if (key.startsWith('$') || key.includes('.')) return path ? `${path}.${key}` : key;
      const hit = findBadKey(value[key], path ? `${path}.${key}` : key, depth + 1);
      if (hit) return hit;
    }
  }
  return null;
}

function rejectMongoOperators(req, _res, next) {
  for (const part of ['body', 'query', 'params']) {
    const bad = findBadKey(req[part]);
    if (bad) return next(badRequest(`Illegal key "${bad}" in request ${part}`));
  }
  next();
}

module.exports = { rejectMongoOperators, findBadKey };
