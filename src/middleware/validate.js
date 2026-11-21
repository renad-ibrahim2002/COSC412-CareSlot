// Joi request validation: every endpoint declares exactly which fields and types
// it accepts. Unknown fields are rejected, strings are trimmed and length-limited,
// so nothing unexpected ever reaches a MongoDB query.
const Joi = require('joi');
const { ObjectId } = require('mongodb');
const { badRequest } = require('../utils/httpError');

const objectId = () =>
  Joi.string().custom((v, h) => (ObjectId.isValid(v) && String(new ObjectId(v)) === v ? v : h.error('any.invalid')), 'ObjectId')
    .messages({ 'any.invalid': '{{#label}} must be a valid id' });

const password = Joi.string().min(8).max(72) // bcrypt only uses the first 72 bytes
  .pattern(/[A-Z]/, 'uppercase').pattern(/[a-z]/, 'lowercase').pattern(/[0-9]/, 'digit');

const name = Joi.string().trim().min(2).max(80).pattern(/^[\p{L} .'-]+$/u, 'letters');
const phone = Joi.string().trim().pattern(/^\+?[0-9 ]{7,16}$/, 'phone');

const schemas = {
  login: Joi.object({
    email: Joi.string().trim().lowercase().email().max(120).required(),
    password: Joi.string().max(72).required(),
  }),
  registerPatient: Joi.object({
    name: name.required(),
    email: Joi.string().trim().lowercase().email().max(120).required(),
    phone: phone.required(),
    password: password.required(),
    dateOfBirth: Joi.date().iso().max('now').required(),
    gender: Joi.string().valid('female', 'male').required(),
  }),
  createStaff: Joi.object({
    name: name.required(),
    email: Joi.string().trim().lowercase().email().max(120).required(),
    phone: phone.required(),
    password: password.required(),
    role: Joi.string().valid('receptionist', 'admin').required(),
  }),
  idParam: Joi.object({ id: objectId().required() }),
  doctorSearch: Joi.object({
    q: Joi.string().trim().max(60),
    specialty: Joi.string().trim().max(60),
  }),
  slotQuery: Joi.object({
    date: Joi.date().iso().required(),
  }),
  workingHours: Joi.object({
    workingHours: Joi.array().max(7).items(Joi.object({
      day: Joi.string().valid('Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat').required(),
      start: Joi.string().pattern(/^([01]\d|2[0-3]):[0-5]\d$/).required(),
      end: Joi.string().pattern(/^([01]\d|2[0-3]):[0-5]\d$/).required(),
    })).unique('day').required(),
    slotLength: Joi.number().integer().valid(15, 20, 30, 45, 60).required(),
  }),
  slotStatus: Joi.object({
    status: Joi.string().valid('available', 'blocked').required(),
    version: Joi.number().integer().min(0).required(), // optimistic lock
  }),
  book: Joi.object({
    slotId: objectId().required(),
    patientId: objectId(), // required for receptionists, ignored for patients
    reason: Joi.string().trim().min(3).max(300).required(),
  }),
  reschedule: Joi.object({
    newSlotId: objectId().required(),
  }),
  appointmentList: Joi.object({
    date: Joi.date().iso(),
    status: Joi.string().valid('booked', 'checked-in', 'completed', 'cancelled', 'no-show'),
  }),
  complete: Joi.object({
    diagnosis: Joi.string().trim().min(2).max(500).required(),
    notes: Joi.string().trim().max(2000).allow(''),
  }),
  prescription: Joi.object({
    medications: Joi.array().min(1).max(10).items(Joi.object({
      name: Joi.string().trim().min(2).max(80).required(),
      dosage: Joi.string().trim().min(1).max(40).required(),
      frequency: Joi.string().trim().min(2).max(60).required(),
      durationDays: Joi.number().integer().min(1).max(365).required(),
    })).required(),
  }),
  reportQuery: Joi.object({
    year: Joi.number().integer().min(2020).max(2100).required(),
    month: Joi.number().integer().min(1).max(12).required(),
  }),
};

const PATTERN_HINTS = {
  uppercase: 'must contain an uppercase letter',
  lowercase: 'must contain a lowercase letter',
  digit: 'must contain a digit',
  letters: 'may only contain letters, spaces, apostrophes and hyphens',
  phone: 'must be a valid phone number',
};

// validate('body', schemas.login) - replaces req.body with the cleaned value.
// For query/params (read-only getters in Express 5) the cleaned value goes to req.valid.
function validate(part, schema) {
  return (req, _res, next) => {
    const { value, error } = schema.validate(req[part] ?? {}, {
      abortEarly: false,
      stripUnknown: false,
      convert: true,
    });
    if (error) {
      // Never echo the submitted value back (it could be a password).
      const details = error.details.map((d) => (d.type === 'string.pattern.name'
        ? `${d.context.label} ${PATTERN_HINTS[d.context.name] || 'has an invalid format'}`
        : d.message.replace(/"/g, '')));
      return next(badRequest('Validation failed', [...new Set(details)]));
    }
    req.valid = { ...(req.valid || {}), [part]: value };
    if (part === 'body') req.body = value;
    next();
  };
}

module.exports = { validate, schemas, Joi };
