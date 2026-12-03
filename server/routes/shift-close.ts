import { Router } from 'express';
import { z } from 'zod';
import { requireRole, type AuthedRequest } from '../auth.js';
import { db, insertId, logActivity } from '../db.js';
import { receiptsBetween } from '../receipts.js';
import { handle, HttpError, nowIso, parse, round2, zId } from '../util.js';
import { currentWorkspace, workspaceId } from '../workspace-context.js';

export const shiftRouter = Router();
const actor = (req: unknown) => (req as AuthedRequest).user;
const dateTime = z.iso.datetime({ offset: true }).transform(value => new Date(value).toISOString());
const period = z.object({ from: dateTime, to: dateTime });
const note = z.string().trim().max(500).default('');
const money = z.number().finite().min(0).max(100_000_000).transform(round2);
const submission = period.extend({
  requestId: z.uuid(), revisionOf: zId.optional(), opening: money, cashIn: money, cashOut: money,
  counted: money, verifiedUpi: money, note,
});
type Revision = { id: number; from_at: string; to_at: string; state: 'SUBMITTED' | 'ACCEPTED' | 'RETURNED' };

function checkPeriod(from: string, to: string) {
  if (from >= to || Date.parse(to) - Date.parse(from) > 36 * 3600_000 || to > nowIso()) {
    throw new HttpError(400, 'Choose a completed shift with an end after its start and a duration of up to 36 hours.');
  }
}

const assertActive = () => {
  if (currentWorkspace().status !== 'ACTIVE') throw new HttpError(409, 'This workspace is paused.');
};
async function lockWorkspace() {
  if (db.dialect === 'postgres') await db.run('SELECT id FROM workspaces WHERE id=? FOR NO KEY UPDATE', [workspaceId()]);
}
const getRevision = (id: number) => db.get<Revision>('SELECT id,from_at,to_at,state FROM shift_closes WHERE id=?', [id]);

shiftRouter.get('/ops/shift-closes/preview', requireRole('STAFF','ADMIN'), handle(async (req, res) => {
  const { from, to } = parse(period, req.query);
  checkPeriod(from, to);
  res.json(await receiptsBetween(from, to));
}));

const list = handle(async (req, res) => {
  const { before } = parse(z.object({ before: zId.optional() }), req.query);
  const params = before ? [before] : [];
  const rows = await db.all<{ id: number }>(`SELECT c.id,c.workspace_id,w.name AS workspace_name,w.code AS workspace_code,w.timezone,
    c.from_at,c.to_at,c.revision_of,c.state,c.opening,c.cash_in,c.cash_out,c.recorded_cash,c.recorded_upi,
    c.retained,c.unknown_method,c.counted,c.verified_upi,c.note,c.created_at,c.submitter_name,
    c.review_note,c.reviewed_at,c.reviewer_name,
    CASE WHEN EXISTS (SELECT 1 FROM shift_closes later WHERE later.revision_of=c.id) THEN 1 ELSE 0 END AS superseded
    FROM shift_closes c JOIN workspaces w ON w.id=c.workspace_id
    ${before ? 'WHERE c.id < ?' : ''} ORDER BY c.id DESC LIMIT 26`, params);
  res.json({ rows: rows.slice(0,25), next: rows.length > 25 ? rows[24].id : null, timezone: currentWorkspace().timezone });
});
shiftRouter.get('/ops/shift-closes', requireRole('STAFF','ADMIN'), list);
shiftRouter.get('/admin/shift-closes', requireRole('ADMIN'), list);

shiftRouter.post('/ops/shift-closes', requireRole('STAFF','ADMIN'), handle(async (req, res) => {
  assertActive();
  const data = parse(submission, req.body);
  checkPeriod(data.from, data.to);
  const user = actor(req);
  const result = await db.tx(async () => {
    await lockWorkspace();
    const existing = await db.get<{ id: number; submitted_by: number }>('SELECT id,submitted_by FROM shift_closes WHERE request_id=?', [data.requestId]);
    if (existing) {
      if (existing.submitted_by !== user.id) throw new HttpError(409, 'This submission ID is already in use.');
      return { id: existing.id, repeated: true };
    }
    if (data.revisionOf) {
      const previous = await getRevision(data.revisionOf);
      if (!previous || previous.state !== 'RETURNED' || previous.from_at !== data.from || previous.to_at !== data.to) {
        throw new HttpError(409, 'Only a returned shift with the same time window can be resubmitted.');
      }
      if (await db.get('SELECT id FROM shift_closes WHERE revision_of=?', [previous.id])) throw new HttpError(409, 'A revision already exists.');
    }
    const overlap = await db.get(`SELECT id FROM shift_closes WHERE from_at<? AND to_at>?
      AND (CAST(? AS INTEGER) IS NULL OR (from_at<>? OR to_at<>?))`, [data.to, data.from, data.revisionOf ?? null, data.from, data.to]);
    if (overlap) throw new HttpError(409, 'This time overlaps a shift already recorded for this workspace.');
    const receipts = await receiptsBetween(data.from, data.to);
    const variance = round2(data.counted - data.opening - data.cashIn + data.cashOut - receipts.cash);
    if ((variance !== 0 || round2(data.verifiedUpi - receipts.upi) !== 0 || receipts.unknownMethod > 0 || data.cashIn > 0 || data.cashOut > 0) && !data.note) {
      throw new HttpError(400, 'Enter a reason for the difference, cash movement or uncategorized payment.');
    }
    const id = await insertId(`INSERT INTO shift_closes (
      workspace_id,request_id,revision_of,from_at,to_at,opening,cash_in,cash_out,counted,verified_upi,
      recorded_cash,recorded_upi,retained,unknown_method,note,submitted_by,submitter_name,created_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, [
      workspaceId(), data.requestId, data.revisionOf ?? null, data.from, data.to, data.opening,
      data.cashIn, data.cashOut, data.counted, data.verifiedUpi, receipts.cash, receipts.upi, receipts.retained,
      receipts.unknownMethod, data.note, user.id, user.name, nowIso(),
    ]);
    await logActivity(user.id, 'SHIFT_CLOSE_SUBMITTED', 'shift', id);
    return { id, repeated: false };
  });
  res.status(result.repeated ? 200 : 201).json({ id: result.id });
}));

shiftRouter.post('/admin/shift-closes/:id/review', requireRole('ADMIN'), handle(async (req, res) => {
  assertActive();
  const id = parse(zId, req.params.id);
  const data = parse(z.object({ state: z.enum(['ACCEPTED','RETURNED']), note }).refine(
    r => r.state !== 'RETURNED' || r.note.length > 0, 'Enter a reason when returning a shift.'
  ), req.body);
  const user = actor(req);
  await db.tx(async () => {
    await lockWorkspace();
    const row = await getRevision(id);
    if (!row) throw new HttpError(404, 'Shift close not found.');
    if (row.state !== 'SUBMITTED') throw new HttpError(409, 'This shift already has a decision.');
    await db.run(`UPDATE shift_closes SET state=?,review_note=?,reviewed_at=?,reviewed_by=?,reviewer_name=?
      WHERE workspace_id=? AND id=?`, [data.state, data.note, nowIso(), user.id, user.name, workspaceId(), id]);
    await logActivity(user.id, data.state === 'ACCEPTED' ? 'SHIFT_CLOSE_ACCEPTED' : 'SHIFT_CLOSE_RETURNED', 'shift', id, data.note);
  });
  res.status(204).end();
}));
