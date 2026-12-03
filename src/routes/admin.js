// Admin-only reporting and audit endpoints.
const express = require('express');
const { getDb } = require('../db');
const { authenticate } = require('../middleware/auth');
const { authorize } = require('../middleware/rbac');
const { validate, schemas, Joi } = require('../middleware/validate');

const router = express.Router();
const adminOnly = [authenticate, authorize('admin')];
const CLINIC_TZ = process.env.CLINIC_TIMEZONE || 'Asia/Bahrain';
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

// GET /api/reports/monthly?year=2026&month=11
// One aggregation with $facet: appointments per specialty, per status, the
// no-show rate per doctor, and the busiest days and hours (clinic local time).
// No medical fields are touched.
router.get('/reports/monthly', adminOnly, validate('query', schemas.reportQuery), async (req, res) => {
  const { year, month } = req.valid.query;
  const from = new Date(Date.UTC(year, month - 1, 1));
  const to = new Date(Date.UTC(year, month, 1));
  const [result] = await getDb().collection('appointments').aggregate([
    { $match: { start: { $gte: from, $lt: to } } },
    { $facet: {
      bySpecialty: [{ $group: { _id: '$snapshot.specialty', appointments: { $sum: 1 } } }, { $sort: { appointments: -1 } }],
      byStatus: [{ $group: { _id: '$status', count: { $sum: 1 } } }, { $sort: { count: -1 } }],
      noShowRateByDoctor: [
        { $match: { status: { $in: ['completed', 'no-show'] } } },
        { $group: { _id: '$snapshot.doctorName', finished: { $sum: 1 }, noShows: { $sum: { $cond: [{ $eq: ['$status', 'no-show'] }, 1, 0] } } } },
        { $project: { _id: 0, doctor: '$_id', finished: 1, noShows: 1, noShowRate: { $round: [{ $divide: ['$noShows', '$finished'] }, 2] } } },
        { $sort: { noShowRate: -1 } },
      ],
      // Cancelled appointments did not use clinic time, so they are left out of the busy-time stats.
      busiestDays: [
        { $match: { status: { $ne: 'cancelled' } } },
        { $group: { _id: { $dayOfWeek: { date: '$start', timezone: CLINIC_TZ } }, appointments: { $sum: 1 } } },
        { $project: { _id: 0, day: { $arrayElemAt: [DAY_NAMES, { $subtract: ['$_id', 1] }] }, appointments: 1 } },
        { $sort: { appointments: -1, day: 1 } },
      ],
      busiestHours: [
        { $match: { status: { $ne: 'cancelled' } } },
        { $group: { _id: { $hour: { date: '$start', timezone: CLINIC_TZ } }, appointments: { $sum: 1 } } },
        { $project: { _id: 0, hour: { $concat: [{ $cond: [{ $lt: ['$_id', 10] }, '0', ''] }, { $toString: '$_id' }, ':00'] }, appointments: 1 } },
        { $sort: { appointments: -1, hour: 1 } },
      ],
    } },
  ]).toArray();
  res.json({ period: `${year}-${String(month).padStart(2, '0')}`, ...result });
});

// GET /api/audit-logs?action=ACCESS_DENIED&limit=20
router.get('/audit-logs', adminOnly, validate('query', Joi.object({
  action: Joi.string().pattern(/^[A-Z_]{3,30}$/),
  limit: Joi.number().integer().min(1).max(200).default(50),
})), async (req, res) => {
  const { action, limit } = req.valid.query;
  const rows = await getDb().collection('audit_logs')
    .find(action ? { action } : {}).sort({ timestamp: -1 }).limit(limit).toArray();
  res.json(rows);
});

module.exports = router;
