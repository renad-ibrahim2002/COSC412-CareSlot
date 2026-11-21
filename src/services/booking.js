// Booking, rescheduling and cancelling - every operation that changes a slot
// and an appointment together runs as ONE multi-document transaction.
const { ObjectId } = require('mongodb');
const { getDb } = require('../db');
const { runTransaction } = require('../utils/transaction');
const { audit } = require('../utils/audit');
const { conflict, notFound, badRequest } = require('../utils/httpError');

const ACTIVE = ['booked', 'checked-in'];

/**
 * Book `slotId` for `patientId`.
 * 1. Claim the slot with a CONDITIONAL update: it only matches while the slot
 *    is still "available" and in the future. If two requests race, only one
 *    can match; the other's transaction hits a WriteConflict, is retried, and
 *    on retry finds no available slot -> 409.
 * 2. Insert the appointment (with name snapshot, see Report 1, section 3.3).
 * 3. Write the audit entry.
 * All three commit together or not at all.
 */
async function bookAppointment({ slotId, patientId, reason, actor }) {
  const db = getDb();
  return runTransaction(async (session) => {
    const slot = await db.collection('slots').findOneAndUpdate(
      { _id: new ObjectId(slotId), status: 'available', start: { $gt: new Date() } },
      { $set: { status: 'booked' }, $inc: { version: 1 } },
      { session, returnDocument: 'after' }
    );
    if (!slot) throw conflict('This slot is no longer available. Please choose another time.');

    const [patient, doctor] = await Promise.all([
      db.collection('patients').aggregate([
        { $match: { _id: new ObjectId(patientId) } },
        { $lookup: { from: 'users', localField: 'userId', foreignField: '_id', as: 'u' } },
        { $project: { name: { $first: '$u.name' }, active: { $first: '$u.isActive' } } },
      ], { session }).next(),
      db.collection('doctors').findOne({ _id: slot.doctorId }, { session, projection: { name: 1, specialty: 1 } }),
    ]);
    if (!patient || !patient.active) throw notFound('Patient not found');

    const now = new Date();
    const appointment = {
      patientId: patient._id,
      doctorId: slot.doctorId,
      slotId: slot._id,
      start: slot.start,
      status: 'booked',
      reason,
      snapshot: { patientName: patient.name, doctorName: doctor.name, specialty: doctor.specialty },
      createdBy: actor._id,
      createdAt: now,
      updatedAt: now,
    };
    const { insertedId } = await db.collection('appointments').insertOne(appointment, { session });

    await audit({
      userId: actor._id, action: 'BOOK', collection: 'appointments', documentId: insertedId,
      details: { slotId: slot._id, patientId: patient._id, byRole: actor.role }, session,
    });
    return { _id: insertedId, ...appointment };
  });
}

/**
 * Move an appointment to a new slot. Claiming the new slot, releasing the old
 * one and updating the appointment happen in one transaction: if the new slot
 * is taken, the patient keeps the old one.
 */
async function rescheduleAppointment({ appointmentId, newSlotId, actor, ownershipFilter = {} }) {
  const db = getDb();
  return runTransaction(async (session) => {
    const appt = await db.collection('appointments').findOne(
      { _id: new ObjectId(appointmentId), status: 'booked', ...ownershipFilter }, { session }
    );
    if (!appt) throw notFound('Active appointment not found');
    if (String(appt.slotId) === String(newSlotId)) throw badRequest('The new slot is the same as the current slot');

    const newSlot = await db.collection('slots').findOneAndUpdate(
      { _id: new ObjectId(newSlotId), doctorId: appt.doctorId, status: 'available', start: { $gt: new Date() } },
      { $set: { status: 'booked' }, $inc: { version: 1 } },
      { session, returnDocument: 'after' }
    );
    if (!newSlot) throw conflict('The new slot is not available (taken, blocked, in the past, or another doctor). Your original appointment is unchanged.');

    await db.collection('slots').updateOne(
      { _id: appt.slotId, status: 'booked' },
      { $set: { status: 'available' }, $inc: { version: 1 } },
      { session }
    );
    const updated = await db.collection('appointments').findOneAndUpdate(
      { _id: appt._id },
      { $set: { slotId: newSlot._id, start: newSlot.start, updatedAt: new Date() } },
      { session, returnDocument: 'after', projection: { visitNotes: 0 } }
    );
    await audit({
      userId: actor._id, action: 'RESCHEDULE', collection: 'appointments', documentId: appt._id,
      details: { fromSlot: appt.slotId, toSlot: newSlot._id }, session,
    });
    return updated;
  });
}

/** Cancel = soft delete: status changes, the record is kept, the slot is freed. */
async function cancelAppointment({ appointmentId, actor, ownershipFilter = {} }) {
  const db = getDb();
  return runTransaction(async (session) => {
    const appt = await db.collection('appointments').findOneAndUpdate(
      { _id: new ObjectId(appointmentId), status: 'booked', ...ownershipFilter },
      { $set: { status: 'cancelled', cancelledBy: actor._id, updatedAt: new Date() } },
      { session, returnDocument: 'after', projection: { visitNotes: 0 } }
    );
    if (!appt) throw notFound('Active appointment not found');
    await db.collection('slots').updateOne(
      { _id: appt.slotId, status: 'booked' },
      { $set: { status: 'available' }, $inc: { version: 1 } },
      { session }
    );
    await audit({
      userId: actor._id, action: 'CANCEL', collection: 'appointments', documentId: appt._id,
      details: { slotId: appt.slotId }, session,
    });
    return appt;
  });
}

module.exports = { bookAppointment, rescheduleAppointment, cancelAppointment, ACTIVE };
