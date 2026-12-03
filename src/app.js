const path = require('path');
const express = require('express');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const { rejectMongoOperators } = require('./middleware/sanitize');
const { notFoundHandler, errorHandler } = require('./middleware/errors');

const app = express();

app.disable('x-powered-by');
app.set('trust proxy', 1);                    // correct client IP behind a reverse proxy
app.set('query parser', 'simple');            // ?a[b]=c stays a string, never a nested object
app.use(helmet());                            // security headers (HSTS, no-sniff, frame-deny...)
app.use(express.json({ limit: '20kb' }));     // small bodies only
app.use(rateLimit({ windowMs: 60_000, limit: 300, standardHeaders: 'draft-7', legacyHeaders: false }));
app.use(rejectMongoOperators);                // NoSQL-injection guard on body/query/params

// Demo interface (public/): static HTML/CSS/JS that only talks to the API below.
app.use(express.static(path.join(__dirname, '..', 'public'), { index: 'index.html' }));

app.get('/api/health', (_req, res) => res.json({ status: 'ok' }));
app.use('/api/auth', require('./routes/auth'));
app.use('/api/users', require('./routes/users'));
app.use('/api/doctors', require('./routes/doctors'));
app.use('/api/slots', require('./routes/slots'));
app.use('/api/patients', require('./routes/patients'));
app.use('/api/appointments', require('./routes/appointments'));
app.use('/api/prescriptions', require('./routes/prescriptions'));
app.use('/api', require('./routes/admin'));

app.use(notFoundHandler);
app.use(errorHandler);

module.exports = app;
