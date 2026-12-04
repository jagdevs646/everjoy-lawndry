import { laundryOffices, saveLaundryOffice } from '../campus-laundries.js';
import { receiptsForDates } from '../receipts.js';
import { upiRecipientFromPng } from '../upi.js';
import { currentWorkspace, outsideWorkspace, workspaceId, scopeFilter, inWorkspace } from '../workspace-context.js';
import { assignStaff } from '../workspaces.js';
import { managerMetrics, moneyReport, officePlaces, overviewVolumes, reportLines } from '../manager-metrics.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Router } from 'express';
import bcrypt from 'bcryptjs';
import multer from 'multer';
import { z } from 'zod';
import { TABLES, db, insertId, logActivity, type Row } from '../db.js';
import { AuthedRequest, requireRole } from '../auth.js';
import { getSettings, listServices, peekOrderNo, saveSettings, serviceSchema } from '../rules.js';
import { photoUpload, savePhoto } from '../files.js';
import { readUpload, writeXlsx, XLSX_TYPE } from '../sheets.js';
import { mailConfigured, mailUsable, sendMail } from '../mail.js';
import { checkStudentEmail } from '../otp.js';
import { announcementsFor, listOrders, orderQueueTotal } from '../queries.js';
import { addDays, dayKey, handle, HttpError, likeContains, localDateTimeIso, nowIso, parse, weekStart, zDate, zId, zText } from '../util.js';
import { normaliseLogin, zIdCard, zMobile, zPassword, zRoom } from './public.js';
import { tempPassword, tempPasswordExpiry } from './ops.js';
import { claimHash } from './public.js';

export const router = Router();
router.use('/admin', requireRole('ADMIN'));
// Announcements are read by everyone signed in, written by admin only.
router.get('/announcements', handle(async (req, res) => {
  const user = (req as AuthedRequest).user;
  if (!user) throw new HttpError(401, 'Please sign in.');
  const hostel = user.role === 'STUDENT' && !user.account_type ? (await db.get<{ hostel_id: number }>('SELECT hostel_id FROM students WHERE user_id = ?', [user.id]))!.hostel_id : null;
  res.json({ rows: await announcementsFor(hostel) });
}));

const actor = (req: unknown) => (req as AuthedRequest).user;
const one = async (sql: string, ...p: unknown[]) => (await db.get<{ c: number }>(sql, p))!.c;
const daysAgo = (n: number) => dayKey(new Date(Date.now() - n * 86400_000));

/**
 * Await an object of promises at once and keep its keys (and their order). Independent read-only
 * queries then run side by side on Postgres (several pool connections); SQLite simply queues them.
 */
async function together<T extends Record<string, unknown>>(o: T): Promise<{ [K in keyof T]: Awaited<T[K]> }> {
  const keys = Object.keys(o);
  const values = await Promise.all(keys.map(k => o[k]));
  return Object.fromEntries(keys.map((k, i) => [k, values[i]])) as { [K in keyof T]: Awaited<T[K]> };
}

/* ---------------------------------------------------------------- overview */

function attentionTotals(instant: string) {
  return together({
    in_progress: one(`SELECT COUNT(*) AS c FROM orders WHERE status IN ('RECEIVED','WASHING')`),
    ready: one(`SELECT COUNT(*) AS c FROM orders WHERE status = 'READY'`),
    late: orderQueueTotal({ status: 'LATE' }, instant),
    uncollected: orderQueueTotal({ status: 'AGED_READY' }, instant),
    dues: orderQueueTotal({ payment: 'DUE' }, instant, true),
    pending_students: one("SELECT COUNT(*) AS c FROM students WHERE status = 'PENDING' AND kind != 'WALKIN' AND left_at IS NULL"),
    complaints: one(`SELECT COUNT(*) AS c FROM complaints WHERE status != 'RESOLVED'`),
    // Drop-offs the student has not confirmed for over 12 hours, and ones they dispute.
    unsigned: orderQueueTotal({ status: 'AGED_UNSIGNED' }, instant),
    disputed: orderQueueTotal({ status: 'DISPUTED' }, instant),
  });
}

router.get('/admin/overview', handle(async (_req, res) => {
  const now = new Date();
  const today = dayKey(now);
  const month = today.slice(0, 7);
  const places = await officePlaces();
  const d = await together({
    volumes: overviewVolumes(places,now),
    series: db.all<{ day: string; orders: number; kg: number }>(`SELECT day_key AS day, COUNT(*) AS orders, ROUND(CAST(SUM(weight_kg) AS NUMERIC), 1) AS kg FROM orders
      WHERE day_key >= ? AND status != 'CANCELLED' GROUP BY day_key ORDER BY day_key`, [daysAgo(13)]),
    hostels: db.all(`SELECT hostel_name AS name, COUNT(*) AS orders, ROUND(CAST(SUM(weight_kg) AS NUMERIC), 1) AS kg FROM orders
      WHERE month_key = ? AND status != 'CANCELLED' AND customer_type='STUDENT' GROUP BY hostel_name ORDER BY orders DESC`, [month]),
    settings: getSettings(),
    open: attentionTotals(now.toISOString()),
    attentionByWorkspace: workspaceId() > 0 ? Promise.resolve([]) : Promise.all(places.map(place =>
      inWorkspace(place, async () => ({ code: place.code, name: place.name, open: await attentionTotals(now.toISOString()) }))
    )),
    totals: together({
      students: one(`SELECT (SELECT COUNT(*) FROM students WHERE status='ACTIVE' AND kind!='WALKIN' AND left_at IS NULL) + (SELECT COUNT(*) FROM customers) AS c`),
      staff: one(`SELECT COUNT(*) AS c FROM users WHERE role = 'STAFF' AND active = 1`),
    }),
    setup: together({
      hostels: one('SELECT COUNT(*) AS c FROM hostels WHERE active = 1'),
      staff: one(`SELECT COUNT(*) AS c FROM users WHERE role = 'STAFF'`),
      rules: one('SELECT COUNT(*) AS c FROM workspace_settings'),
      defaultPassword: one(`SELECT COUNT(*) AS c FROM users WHERE role = 'ADMIN' AND must_change_password = 1`),
    }),
    recent: db.all(`SELECT a.action, a.entity_id, a.detail, a.created_at, u.name AS actor_name FROM activity a LEFT JOIN users u ON u.id = a.actor_id ORDER BY a.id DESC LIMIT 8`),
  });
  const byDay = new Map(d.series.map(r => [r.day, r]));
  const days = Array.from({ length: 14 }, (_, i) => daysAgo(13 - i)).map(day => byDay.get(day) ?? { day, orders: 0, kg: 0 });
  res.json({
    ...d.volumes,
    open: d.open,
    attentionByWorkspace: d.attentionByWorkspace,
    totals: d.totals,
    days,
    hostels: d.hostels,
    setup: [
      { key: 'hostels', label: 'Add your hostels', done: d.setup.hostels > 0 },
      { key: 'staff', label: 'Create a staff account for the counter', done: d.setup.staff > 0 },
      { key: 'rules', label: 'Review rules & pricing', done: d.setup.rules > 0 },
      { key: 'password', label: 'Change the default admin password', done: d.setup.defaultPassword === 0 },
    ],
    upi_configured: !!d.settings.upi_id,
    recent: d.recent,
  });
}));

/* ---------------------------------------------------------------- settings */

router.get('/admin/settings', handle(async (_req, res) => res.json(await getSettings())));
/** The last order no. given and the next one, in the saved style (for the Order numbers tab). */
router.get('/admin/order-no', handle(async (_req, res) => {
  const last = await db.get<{ order_no: string; received_at: string }>('SELECT order_no, received_at FROM orders ORDER BY id DESC LIMIT 1');
  const count = await db.get<{ c: number }>('SELECT COUNT(*) AS c FROM orders');
  const next = await peekOrderNo((await getSettings()).order_no_format);
  res.json({ last: last ?? null, next: next.no, next_n: next.n, total: Number(count?.c ?? 0) });
}));
/** Is email sending set up on this server (Render: BREVO_API_KEY and MAIL_FROM)? */
router.get('/admin/mail-status', handle(async (_req, res) => {
  res.json({ configured: mailConfigured(), from: mailConfigured() ? process.env.MAIL_FROM : null, local: !mailConfigured() && process.env.NODE_ENV !== 'production' });
}));
router.put('/admin/settings', handle(async (req, res) => {
  // The UPI QR image is set only by uploading it.
  const { upi_qr_file: _ignored, ...rest } = (req.body ?? {}) as Record<string, unknown>;
  res.json(await saveSettings(actor(req).id, rest));
}));

/* ----------------------------------------------------------------- hostels */

const laundryOfficeInput = z.object({
  name: zText(1, 80), location: zText(1, 240),
  hostelIds: z.array(zId).max(500),
  moveHostelIds: z.array(zId).max(500).default([]),
});

router.get('/admin/laundry-offices', handle(async (_req, res) => {
  if (currentWorkspace().kind !== 'CAMPUS') throw new HttpError(403, 'Choose a campus.');
  const [rows, hostels] = await Promise.all([
    laundryOffices(),
    db.all('SELECT id, name, active, laundry_office_id FROM hostels ORDER BY active DESC, name'),
  ]);
  res.json({ rows, hostels });
}));

router.post('/admin/laundry-offices', handle(async (req, res) => {
  const b = parse(laundryOfficeInput, req.body);
  if (!b.hostelIds.length) throw new HttpError(400, 'Select at least one hostel.');
  res.status(201).json(await saveLaundryOffice(actor(req).id, b));
}));

router.put('/admin/laundry-offices/:id', handle(async (req, res) => {
  res.json(await saveLaundryOffice(actor(req).id, parse(laundryOfficeInput, req.body), parse(zId, req.params.id)));
}));

router.get('/admin/hostels', handle(async (_req, res) => {
  res.json({ rows: await db.all(`SELECT h.id, h.name, h.active, (SELECT COUNT(*) FROM students s WHERE s.hostel_id = h.id AND s.status = 'ACTIVE') AS students FROM hostels h ORDER BY h.active DESC, h.name`) });
}));
router.post('/admin/hostels', handle(async (req, res) => {
  const b = parse(z.object({ name: zText(1, 40) }), req.body);
  if (await db.get('SELECT 1 FROM hostels WHERE LOWER(name) = LOWER(?)', [b.name])) throw new HttpError(409, 'A hostel with this name already exists.');
  const id = await insertId(`INSERT INTO hostels (workspace_id, name) VALUES (${workspaceId()}, ?)`, [b.name]);
  await logActivity(actor(req).id, 'HOSTEL_ADDED', 'hostel', id, b.name);
  res.status(201).json({ id });
}));
router.patch('/admin/hostels/:id', handle(async (req, res) => {
  const id = parse(zId, req.params.id);
  const b = parse(z.object({ name: zText(1, 40).optional(), active: z.boolean().optional() }), req.body);
  if (b.name && await db.get('SELECT 1 FROM hostels WHERE LOWER(name) = LOWER(?) AND id != ?', [b.name, id])) throw new HttpError(409, 'A hostel with this name already exists.');
  await db.run(`UPDATE hostels SET name = COALESCE(?, name), active = COALESCE(?, active) WHERE workspace_id = ${workspaceId()} AND (id = ?)`, [b.name ?? null, b.active === undefined ? null : Number(b.active), id]);
  await logActivity(actor(req).id, 'HOSTEL_UPDATED', 'hostel', id, JSON.stringify(b));
  res.json({ ok: true });
}));

/* ------------------------------------------------------------------- staff */

router.get('/admin/staff', handle(async (_req, res) => {
  const month = dayKey().slice(0, 7);
  res.json({ rows: await db.all(`SELECT u.id, u.name, u.login_id, u.mobile, u.role, u.active, u.created_at,
      (SELECT COUNT(*) FROM orders o WHERE o.received_by = u.id AND o.month_key = ?) AS month_received,
      (SELECT COUNT(*) FROM orders o WHERE o.delivered_by = u.id AND substr(o.delivered_at,1,7) = ?) AS month_delivered,
      (SELECT COALESCE(SUM(o.amount),0) FROM orders o WHERE o.paid_by = u.id AND o.payment_status = 'PAID' AND substr(o.paid_at,1,7) = ?) AS month_collected,
      (SELECT MAX(a.created_at) FROM activity a WHERE a.actor_id = u.id) AS last_active
    FROM users u WHERE u.role IN ('STAFF','ADMIN') ORDER BY u.active DESC, u.role, u.name`, [month, month, month]) });
}));
router.post('/admin/staff', handle(async (req, res) => {
  const b = parse(z.object({
    name: zText(2, 80),
    loginId: z.string().transform(normaliseLogin).pipe(z.string().min(3, 'Username must be at least 3 characters').max(30).regex(/^[A-Z0-9._-]+$/, 'Username can only have letters, numbers, . _ -')),
    mobile: zMobile.or(z.literal('')).default(''),
    password: zPassword(8),
    role: z.enum(['STAFF', 'ADMIN']).default('STAFF'),
    workspaces:z.array(zId).min(1).max(500).optional(),
  }), req.body);
  if (await outsideWorkspace(() => db.get('SELECT 1 FROM users WHERE login_id = ?', [b.loginId]))) throw new HttpError(409, 'This username is taken (it may be a student ID card no.).');
  const id = await db.tx(async () => {
    const id = await insertId(`INSERT INTO users (workspace_id, role, login_id, name, mobile, password_hash, must_change_password, created_at) VALUES (${workspaceId()}, ?,?,?,?,?,1,?)`,
      [b.role, b.loginId, b.name, b.mobile || null, bcrypt.hashSync(b.password, 10), nowIso()]);
    await logActivity(actor(req).id, 'STAFF_CREATED', 'user', b.loginId, `${b.name} · ${b.role}`);
    if (b.role === 'STAFF') await assignStaff(id,b.workspaces ?? [workspaceId()]);
    return id;
  });
  res.status(201).json({ id });
}));
router.patch('/admin/staff/:id', handle(async (req, res) => {
  const id = parse(zId, req.params.id);
  const b = parse(z.object({ active: z.boolean().optional(), name: zText(2, 80).optional(), mobile: zMobile.or(z.literal('')).optional() }), req.body);
  await db.tx(async () => {
    const u = await db.get<{ login_id: string; role: string }>(`SELECT login_id, role FROM users WHERE id = ? AND role IN ('STAFF','ADMIN')`, [id]);
    if (!u) throw new HttpError(404, 'Staff account not found.');
    if (b.active === false && id === actor(req).id) throw new HttpError(400, 'You cannot switch off your own account.');
    if (b.active === false && u.role === 'ADMIN') {
      // Lock the active admins (always in id order) so two admins can't switch each other off at the same moment.
      for (const a of await db.all<{ id: number }>(`SELECT id FROM users WHERE role = 'ADMIN' AND active = 1 ORDER BY id`)) await db.lockRow('users', a.id);
      if (await one(`SELECT COUNT(*) AS c FROM users WHERE role = 'ADMIN' AND active = 1`) <= 1) throw new HttpError(400, 'Keep at least one active admin.');
    }
    // Switching an account off also signs it out everywhere (token_version bump).
    await db.run(`UPDATE users SET active = COALESCE(?, active), name = COALESCE(?, name), mobile = COALESCE(?, mobile), token_version = token_version + ? WHERE id IN (SELECT id FROM users) AND (id = ?)`,
      [b.active === undefined ? null : Number(b.active), b.name ?? null, b.mobile === undefined ? null : b.mobile || null, b.active === false ? 1 : 0, id]);
    await logActivity(actor(req).id, b.active === false ? 'STAFF_DEACTIVATED' : b.active ? 'STAFF_REACTIVATED' : 'STAFF_UPDATED', 'user', u.login_id);
  });
  res.json({ ok: true });
}));
router.post('/admin/staff/:id/reset-password', handle(async (req, res) => {
  const id = parse(zId, req.params.id);
  const u = await db.get<{ login_id: string }>(`SELECT login_id FROM users WHERE id = ? AND role IN ('STAFF','ADMIN')`, [id]);
  if (!u) throw new HttpError(404, 'Staff account not found.');
  const pass = tempPassword();
  await db.run(`UPDATE users SET password_hash = ?, must_change_password = 1, password_expires_at = ?, token_version = token_version + 1 WHERE id IN (SELECT id FROM users) AND (id = ?)`, [await bcrypt.hash(pass, 10), tempPasswordExpiry(), id]);
  await logActivity(actor(req).id, 'PASSWORD_RESET', 'user', u.login_id);
  res.json({ tempPassword: pass });
}));

/* ----------------------------------------------------------- announcements */

router.get('/admin/announcements', handle(async (_req, res) => {
  res.json({ rows: await db.all(`SELECT a.*, h.name AS hostel_name, u.name AS created_by_name, CASE WHEN a.expires_on IS NOT NULL AND a.expires_on < ? THEN 1 ELSE 0 END AS expired
    FROM announcements a LEFT JOIN hostels h ON h.id = a.hostel_id LEFT JOIN users u ON u.id = a.created_by WHERE a.active = 1 ORDER BY a.id DESC LIMIT 100`, [dayKey()]) });
}));
router.post('/admin/announcements', handle(async (req, res) => {
  const b = parse(z.object({
    title: zText(3, 80),
    body: zText(3, 600),
    hostelId: z.union([z.literal(''), z.null(), z.coerce.number().int().positive()]).optional(),
    expiresOn: z.union([z.literal(''), z.null(), z.string().regex(/^\d{4}-\d{2}-\d{2}$/)]).optional(),
    notify: z.boolean().default(true),
  }), req.body);
  const hostelId = b.hostelId ? Number(b.hostelId) : null;
  if (hostelId && !await db.get('SELECT id FROM hostels WHERE id=?',[hostelId])) throw new HttpError(400, 'Choose a hostel in this workspace.');
  const id = await db.tx(async () => {
    const id = await insertId(`INSERT INTO announcements (workspace_id, title, body, hostel_id, expires_on, created_by, created_at) VALUES (${workspaceId()}, ?,?,?,?,?,?)`,
      [b.title, b.body, hostelId, b.expiresOn || null, actor(req).id, nowIso()]);
    if(b.notify && currentWorkspace().kind==='RETAIL') {
      await db.run(`INSERT INTO notifications(workspace_id,user_id,title,body,created_at)
        SELECT ?,u.id,?,?,? FROM users u JOIN customers c ON c.user_id=u.id WHERE u.active=1 AND u.account_type='CUSTOMER'`,
        [workspaceId(),'📢 '+b.title,b.body,nowIso()]);
    } else if (b.notify) {
      // One INSERT…SELECT: fast even for thousands of students.
      await db.run(`INSERT INTO notifications (workspace_id, user_id, title, body, created_at)
        SELECT ${workspaceId()}, s.user_id, ?, ?, ? FROM students s JOIN users u ON u.id = s.user_id WHERE s.status = 'ACTIVE' AND u.active = 1 ${hostelId ? 'AND s.hostel_id = ?' : ''}`,
        [`📢 ${b.title}`, b.body, nowIso(), ...(hostelId ? [hostelId] : [])]);
    }
    await logActivity(actor(req).id, 'ANNOUNCEMENT_POSTED', 'announcement', id, b.title);
    return id;
  });
  res.status(201).json({ id });
}));
router.delete('/admin/announcements/:id', handle(async (req, res) => {
  const id = parse(zId, req.params.id);
  await db.run(`UPDATE announcements SET active = 0 WHERE workspace_id = ${workspaceId()} AND (id = ?)`, [id]);
  await logActivity(actor(req).id, 'ANNOUNCEMENT_REMOVED', 'announcement', id);
  res.status(204).end();
}));

/* ----------------------------------------------------------------- reports */

const range = z.object({
  from: zDate,
  to: zDate,
  status: z.string().optional(), hostel: z.string().optional(), payment: z.string().optional(), customerType:z.enum(['STUDENT','NON_STUDENT']).optional(),
}).refine(r => r.from <= r.to, 'Start date must be before end date');

router.get('/admin/report', handle(async (req, res) => {
  const r = parse(range, req.query);
  const w = `day_key BETWEEN ? AND ?`;
  const p = [r.from, r.to];
  res.json(await together({
    totals: db.get(`SELECT COUNT(*) AS orders, COALESCE(ROUND(CAST(SUM(weight_kg) AS NUMERIC), 2), 0) AS kg, COALESCE(SUM(clothes_count), 0) AS clothes,
        COUNT(CASE WHEN status='DELIVERED' THEN 1 END) AS delivered, COUNT(CASE WHEN status='CANCELLED' THEN 1 END) AS cancelled, COUNT(DISTINCT student_id) AS students,
        COUNT(CASE WHEN returned_count!=clothes_count THEN 1 END) AS mismatches,
        COALESCE(ROUND(CAST(SUM(extra_kg) AS NUMERIC), 2), 0) AS extra_kg, COUNT(CASE WHEN service='EXPRESS' THEN 1 END) AS express
      FROM orders WHERE ${w}`, p),
    money: moneyReport(r.from,r.to),
    receipts: officePlaces().then(places => receiptsForDates(places, r.from, r.to)),
    byService: db.all(`WITH ${reportLines}
      SELECT l.service_name AS name, COUNT(DISTINCT o.id) AS orders, SUM(l.clothes_count) AS clothes,
        ROUND(CAST(SUM(l.weight_kg) AS NUMERIC), 2) AS kg,
        COALESCE(SUM(CASE WHEN o.payment_status='PAID' THEN l.amount END),0) AS collected
      FROM report_lines l JOIN orders o ON o.id=l.order_id WHERE o.${w} AND o.status!='CANCELLED'
      GROUP BY l.service_name ORDER BY orders DESC,l.service_name`,p),
    byHostel: db.all(`SELECT hostel_name AS name, COUNT(*) AS orders, ROUND(CAST(SUM(weight_kg) AS NUMERIC), 1) AS kg, SUM(clothes_count) AS clothes FROM orders WHERE ${w} AND status != 'CANCELLED' AND customer_type='STUDENT' GROUP BY hostel_name ORDER BY orders DESC`, p),
    byStaff: db.all(`SELECT u.name, SUM(CASE WHEN o.received_by = u.id THEN 1 ELSE 0 END) AS received, SUM(CASE WHEN o.delivered_by = u.id THEN 1 ELSE 0 END) AS delivered
      FROM actor_names u JOIN orders o ON (o.received_by = u.id OR o.delivered_by = u.id)
      WHERE o.${w} GROUP BY u.id, u.name ORDER BY received DESC`, p),
    topStudents: db.all(`SELECT u.id,u.name, COALESCE(CASE WHEN o.customer_type='STUDENT' THEN st.id_card_no END,'') AS id_card_no, COUNT(*) AS orders, ROUND(CAST(SUM(o.weight_kg) AS NUMERIC), 2) AS kg
      FROM orders o JOIN users u ON u.id=o.student_id LEFT JOIN students st ON st.user_id=o.student_id
      WHERE o.${w} AND o.status!='CANCELLED' GROUP BY u.id,u.name,o.customer_type,st.id_card_no ORDER BY kg DESC LIMIT 10`, p),
  }));
}));

const ackText = (ack: unknown, at: unknown) => {
  if (!ack) return '';
  const when = at ? new Date(String(at)).toLocaleString('en-IN', { timeZone: currentWorkspace().timezone, dateStyle: 'medium', timeStyle: 'short' }) : '';
  const how = ({ CODE: 'Student gave the code', COUNTER: 'Walk-in, at the counter', SIGNATURE: 'Signed at counter', PHONE: 'Confirmed on phone', OVERRIDE: 'Admin override, no code', DISPUTED: 'DISPUTED' } as Record<string, string>)[String(ack)] ?? String(ack);
  return when ? `${how}, ${when}` : how;
};

/** Excel export that mirrors the old paper register, one row per order. */
router.get('/admin/export', handle(async (req, res) => {
  const r = parse(z.object({
    from: zDate.optional(), to: zDate.optional(), status: z.string().optional(), hostel: z.string().optional(),
    summary: z.literal('money').optional(), payment: z.string().optional(), customerType: z.enum(['STUDENT','NON_STUDENT']).optional(), q: z.string().max(200).optional(),
  }).refine(r => !r.from || !r.to || r.from <= r.to, 'Start date must be before end date'), req.query);
  if (r.summary && (!r.from || !r.to)) throw new HttpError(400, 'Choose a date range for the money report.');
  const { rows, total } = r.summary ? { rows: [], total: 0 } : await listOrders({ ...r, limit: 5000 });
  if (total > 5000) throw new HttpError(400, 'More than 5,000 rows match. Narrow the range before exporting.');
  if (!rows.length && !r.summary) throw new HttpError(404, 'No orders match these filters.');
  const t = (v: unknown) => (v ? new Date(String(v)).toLocaleString('en-IN', { timeZone: currentWorkspace().timezone, dateStyle: 'medium', timeStyle: 'short' }) : '');
  const sheet = (rows as Record<string, unknown>[]).reverse().map(o => ({
    'Order No': o.order_no,
    'Card No': o.basket_cards ?? o.tag_no ?? '',
    'Date In': t(o.received_at),
    'ID Card No': o.id_card_no ?? '',
    'Name': o.student_name,
    'Mobile': o.mobile ?? '',
    'Hostel': o.hostel_name,
    'Room': o.room_no,
    'Clothes Given': o.clothes_count,
    'Weight (kg)': o.weight_kg,
    'Service': o.service_name ?? 'Wash & fold',
    'Express': o.service === 'EXPRESS' ? 'Yes' : '',
    'Status': o.status,
    'Received By': o.received_by_name,
    'Ready At': t(o.ready_at),
    'Delivered At': t(o.delivered_at),
    'Taken During Cooldown': o.cooldown_override_until ? 'Yes' : '',
    'Cooldown Until': t(o.cooldown_override_until),
    'Clothes Returned': o.returned_count ?? '',
    'Delivered By': o.delivered_by_name ?? '',
    'Student Confirmed Drop-off': ackText(o.dropoff_ack, o.dropoff_ack_at),
    'Student Confirmed Collection': ackText(o.pickup_ack, o.pickup_ack_at),
    'Extra kg': o.extra_kg,
    'Customer type': o.customer_type==='NON_STUDENT'?'Non-student':'Student',
    'Payment mode at intake': o.intake_mode ?? '',
    'Subtotal (₹)': o.subtotal ?? '', 'Express fee (₹)':o.express_fee ?? '', 'GST rate (%)':o.gst_rate ?? '', 'GST (₹)':o.gst_amount ?? '',
    'Amount (₹)': o.amount,
    'Payment': o.payment_status,
    'Paid Via': o.paid_method ?? '',
    'Payment recorded at': t(o.paid_at),
    'Note': [o.note, o.cancel_reason].filter(Boolean).join(' · '),
  }));
  const header = Object.keys(sheet[0] ?? { 'Order No': null });
  const orderIds = (rows as {id:number}[]).map(order => order.id);
  const lineItems = !orderIds.length ? [] : await db.all<Row>(`SELECT o.order_no, i.line_no, i.service_name, i.garment, i.unit, i.rate, i.weight_kg,
    i.clothes_count, i.within_kg, i.extra_kg, i.amount, i.tag_no FROM invoice_items i JOIN orders o ON o.id=i.order_id
    WHERE i.order_id IN (${orderIds.map(() => '?').join(',')}) ORDER BY o.id,i.line_no`,orderIds);
  const sheets: Parameters<typeof writeXlsx>[0] = [
    ...(rows.length ? [{ name: 'Register', header, rows: sheet.map(o => header.map(k => (o as Record<string, unknown>)[k])) }] : []),
    { name: 'Scope and filters', header: ['Field', 'Value'], rows: [
      ['Workspace', currentWorkspace().name], ['Received from', r.from || 'Any date'],
      ['Received through', r.to || 'Any date'], ...(r.summary ? [] : [['Orders', rows.length]]),
      ['Time zone for displayed timestamps', currentWorkspace().timezone],
      ...Object.entries(r).filter(([key]) => key !== 'from' && key !== 'to'),
    ] },
  ];
  if(lineItems.length) sheets.push({
    name:'Invoice items',
    header:['Order No','Line','Service','Garment','Unit','Unit rate (₹)','Weight (kg)','Clothes','Within allowance (kg)','Extra kg','Line amount (₹)','Basket card'],
    rows:lineItems.map(i=>[i.order_no,i.line_no,i.service_name,i.garment,i.unit,i.rate,i.weight_kg,i.clothes_count,i.within_kg,i.extra_kg,i.amount,i.tag_no]),
  });
  if (r.summary && r.from && r.to) {
    const [money, receipts] = await Promise.all([moneyReport(r.from, r.to), receiptsForDates(await officePlaces(), r.from, r.to)]);
    sheets.push({ name: 'Money report', header: ['Date basis', 'Measure', 'Amount (₹)'], rows: [
      ['Order received', 'Billed', money.billed], ['Order received', 'Paid on these orders', money.collected],
      ['Order received', 'Cash', money.cash], ['Order received', 'UPI', money.upi],
      ['Order received', 'Still due', money.due], ['Order received', 'Waived', money.waived],
      ['Order received', 'Due for 0–7 days', money.due_recent], ['Order received', 'Due for 8–30 days', money.due_mid],
      ['Order received', 'Due for over 30 days', money.due_old], ['Order received', 'Retained on cancellations', money.retained],
      ['Order received', 'Average order value', money.average_order ?? ''], ['Order received', 'Billed per kg', money.per_kg ?? ''],
      ['Payment recorded', 'Cash', receipts.cash], ['Payment recorded', 'UPI', receipts.upi],
      ['Payment recorded', 'Uncategorized', receipts.unknownMethod], ['Payment recorded', 'Included from cancelled orders', receipts.retained],
      ['All dates', 'Receipts missing a payment date', receipts.undated],
    ] });
  }
  const buf = await writeXlsx(sheets);
  await logActivity(actor(req).id, 'EXPORTED', 'report', null, `${r.from} → ${r.to} · ${rows.length} orders`);
  res.setHeader('Content-Type', XLSX_TYPE);
  res.setHeader('Content-Disposition', `attachment; filename="everjoy-${r.summary || 'register'}-${currentWorkspace().code}-${r.from || 'all'}-to-${r.to || 'latest'}.xlsx"`);
  res.send(buf);
}));

/* ---------------------------------------------------------- activity, backup */

router.get('/admin/activity', handle(async (req, res) => {
  const q = parse(z.object({ q: z.string().optional(), limit: z.coerce.number().int().min(1).max(1000).default(100), offset: z.coerce.number().int().min(0).default(0) }), req.query);
  const like = likeContains(q.q ?? '');
  const where = q.q ? `WHERE LOWER(a.action) LIKE LOWER(?) ESCAPE '\\' OR LOWER(a.entity_id) LIKE LOWER(?) ESCAPE '\\' OR LOWER(a.detail) LIKE LOWER(?) ESCAPE '\\' OR LOWER(u.name) LIKE LOWER(?) ESCAPE '\\'` : '';
  // limit and offset are integers checked by zod above, so they are safe to put in the SQL.
  const params = q.q ? [like, like, like, like] : [];
  const [rows, total] = await Promise.all([
    db.all(`SELECT a.id, a.action, a.entity, a.entity_id, a.detail, a.created_at, u.name AS actor_name, u.role AS actor_role
      FROM activity a LEFT JOIN users u ON u.id = a.actor_id ${where} ORDER BY a.id DESC LIMIT ${q.limit} OFFSET ${q.offset}`, params),
    db.get<{ c: number }>(`SELECT COUNT(*) AS c FROM activity a LEFT JOIN users u ON u.id = a.actor_id ${where}`, params),
  ]);
  res.json({ rows, total: Number(total?.c ?? 0) });
}));

/** Blob columns (photos in the files table) become base64 text so the backup is plain JSON. */
const jsonSafe = (row: Row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, v instanceof Uint8Array ? Buffer.from(v).toString('base64') : v]));

router.get('/admin/backup', handle(async (req, res) => {
  const full = req.query.scope !== 'selected';
  if (db.isFile && full) {
    // SQLite on disk: a consistent copy of the database file.
    const file = path.join(os.tmpdir(), `everjoy-backup-${Date.now()}.db`);
    await db.backupFile(file);
    // The session signing secret stays on the server: anyone holding a backup must not be able to sign in as admin.
    const { default: Sqlite } = await import('better-sqlite3');
    const copy = new Sqlite(file);
    try { copy.exec("DELETE FROM app_secrets; VACUUM;"); } finally { copy.close(); }
    await logActivity(actor(req).id, 'BACKUP_DOWNLOADED', 'system', null);
    res.download(file, `everjoy-lawndry-backup-${dayKey()}.db`, () => fs.rm(file, { force: true }, () => {}));
    return;
  }
  // Postgres (or an in-memory database): every table as JSON, read from one snapshot so rows that refer to each other match.
  const snapshot = () => db.tx(async () => {
    if (db.dialect === 'postgres') await db.run('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
    const out: Record<string, Row[]> = {};
    for (const table of TABLES) {
      if (!full && (table === 'settings' || table === 'counters')) continue;
      const filter = !full && ['workspaces','staff_workspaces'].includes(table) ? ' WHERE ' + scopeFilter(workspaceId(), table === 'workspaces' ? 'id' : 'workspace_id') : '';
      out[table] = (await db.all(`SELECT * FROM ${table}${filter} ORDER BY 1`)).map(jsonSafe);
    }
    return out;
  });
  const tables = await (full ? outsideWorkspace(snapshot) : snapshot());
  const backup = JSON.stringify({ app: 'everjoy-lawndry', version: 1, exported_at: nowIso(), tables });
  await logActivity(actor(req).id, 'BACKUP_DOWNLOADED', 'system', null);
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="everjoy-lawndry-backup-${dayKey()}.json"`);
  res.send(backup);
}));

/* ---------------------------------------------------------------- services */

// Everyone signed in can see the services and prices (students see them in Help).
router.get('/services', handle(async (req, res) => {
  if (!(req as AuthedRequest).user) throw new HttpError(401, 'Please sign in.');
  res.json({ rows: await listServices() });
}));
router.get('/admin/services', handle(async (_req, res) => res.json({ rows: await listServices(true) })));
router.post('/admin/services', handle(async (req, res) => {
  const b = parse(serviceSchema, req.body);
  if (await db.get('SELECT 1 AS ok FROM services WHERE deleted_at IS NULL AND lower(name) = lower(?)', [b.name])) throw new HttpError(409, 'A service with this name already exists.');
  const id = await insertId(`INSERT INTO services (workspace_id, name, unit, rate, hosteler_rate, uses_allowance, active, sort, garment_rates, created_at) VALUES (${workspaceId()}, ?,?,?,?,?,?,?,?,?)`,
    [b.name, b.unit, b.rate, b.hosteler_rate, b.uses_allowance ? 1 : 0, b.active ? 1 : 0, b.sort, JSON.stringify(b.garment_rates), nowIso()]);
  await logActivity(actor(req).id, 'SERVICE_ADDED', 'service', id, `${b.name}: ₹${b.rate}/${b.unit === 'KG' ? 'kg' : 'piece'}, hostelers ₹${b.hosteler_rate}`);
  res.status(201).json({ id });
}));
router.patch('/admin/services/:id', handle(async (req, res) => {
  const id = parse(zId, req.params.id);
  const before = await db.get<Row>('SELECT * FROM services WHERE id = ? AND deleted_at IS NULL', [id]);
  if (!before) throw new HttpError(404, 'Service not found.');
  const b = parse(serviceSchema, { ...before, garment_rates: JSON.parse(String(before.garment_rates)), uses_allowance: !!before.uses_allowance, active: !!before.active, ...(req.body as object) });
  if (await db.get('SELECT 1 AS ok FROM services WHERE deleted_at IS NULL AND lower(name) = lower(?) AND id != ?', [b.name, id])) throw new HttpError(409, 'A service with this name already exists.');
  if (!b.active && before.active && Number((await db.get<{ c: number }>('SELECT COUNT(*) AS c FROM services WHERE active = 1'))!.c) <= 1) throw new HttpError(400, 'Keep at least one service offered.');
  const updated = await db.run(`UPDATE services SET name = ?, unit = ?, rate = ?, hosteler_rate = ?, uses_allowance = ?, active = ?, sort = ?, garment_rates = ? WHERE workspace_id = ${workspaceId()} AND id = ? AND deleted_at IS NULL`,
    [b.name, b.unit, b.rate, b.hosteler_rate, b.uses_allowance ? 1 : 0, b.active ? 1 : 0, b.sort, JSON.stringify(b.garment_rates), id]);
  if (!updated.changes) throw new HttpError(404, 'Service not found.');
  await logActivity(actor(req).id, 'SERVICE_UPDATED', 'service', id,
    `${before.name} → ${b.name}: ₹${before.rate}→₹${b.rate}, hostelers ₹${before.hosteler_rate}→₹${b.hosteler_rate}${b.active ? '' : ', hidden'}`);
  res.json({ ok: true });
}));

router.delete('/admin/services/:id', handle(async (req, res) => {
  const id = parse(zId, req.params.id);
  await db.tx(async () => {
    // Invoices and legacy corrections depend on the original catalog row.
    const result = await db.run(`UPDATE services SET deleted_at = ?, active = 0
      WHERE workspace_id = ${workspaceId()} AND id = ? AND deleted_at IS NULL RETURNING name`, [nowIso(), id]);
    if (!result.rows.length) throw new HttpError(404, 'Service not found.');
    await logActivity(actor(req).id, 'SERVICE_DELETED', 'service', id, String(result.rows[0].name));
  });
  res.json({ ok: true });
}));

/* ------------------------------------------------------------------ UPI QR */

/** The UPI QR image (e.g. from GPay/PhonePe Business) shown to students and at the counter. */
router.get('/upi-qr', handle(async (req, res) => {
  if (!(req as AuthedRequest).user) throw new HttpError(401, 'Please sign in.');
  const { upi_qr_file: name } = await getSettings();
  const row = name ? await db.get<{ mime: string; data: Buffer | Uint8Array }>('SELECT mime, data FROM files WHERE name = ?', [name]) : undefined;
  if (!row) throw new HttpError(404, 'No UPI QR has been uploaded.');
  res.type(row.mime).send(Buffer.from(row.data));
}));
/** What the pay screens need: UPI ID, name and whether a QR image was uploaded. */
router.get('/payment-info', handle(async (req, res) => {
  if (!(req as AuthedRequest).user) throw new HttpError(401, 'Please sign in.');
  const s = await getSettings();
  const recipient = s.upi_id || (s.upi_qr_file ? await upiRecipientFromPng(workspaceId(), s.upi_qr_file) : '');
  res.json({ upi_id: recipient, upi_name: s.upi_name, has_upi_qr: !!s.upi_qr_file });
}));
router.post('/admin/upi-qr', photoUpload.single('qr'), handle(async (req, res) => {
  if (!req.file) throw new HttpError(400, 'Choose the UPI QR image.');
  const name = await savePhoto(req.file);
  const before = (await getSettings()).upi_qr_file;
  await saveSettings(actor(req).id, { upi_qr_file: name });
  if (before) await db.run(`DELETE FROM files WHERE workspace_id = ${workspaceId()} AND (name = ?)`, [before]);
  res.status(201).json({ ok: true });
}));
router.delete('/admin/upi-qr', handle(async (req, res) => {
  const before = (await getSettings()).upi_qr_file;
  await saveSettings(actor(req).id, { upi_qr_file: '' });
  if (before) await db.run(`DELETE FROM files WHERE workspace_id = ${workspaceId()} AND (name = ?)`, [before]);
  res.status(204).end();
}));

/* ---------------------------------------------------------- hostel plans */

/**
 * Set the hostel plan end date for many students at once (e.g. new semester).
 * scope ALL = every hosteler, HOSTEL = one hostel, IDS = chosen students.
 */
function issueClaimCode() {
  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  const raw = Array.from({ length: 8 }, () => alphabet[crypto.randomInt(alphabet.length)]).join('');
  return { code: `${raw.slice(0, 4)}-${raw.slice(4)}`, expires: new Date(Date.now() + 30 * 86400000).toISOString() };
}

type OfficeStudent = { idCardNo: string; name: string; mobile: string; roomNo: string; email: string; validFrom: string; validUntil: string };
async function addOfficeStudent(r: OfficeStudent, hostelId: number, actorId: number) {
  const unusable = await bcrypt.hash(crypto.randomBytes(24).toString('hex'), 8);
  const userId = await insertId(`INSERT INTO users (workspace_id, role, login_id, name, mobile, password_hash, created_at) VALUES (${workspaceId()}, 'STUDENT',?,?,?,?,?)`,
    [r.idCardNo, r.name, r.mobile || null, unusable, nowIso()]);
  const { code, expires } = issueClaimCode();
  await db.run(`INSERT INTO students (workspace_id, user_id, id_card_no, hostel_id, room_no, status, kind, valid_from, valid_until, claimable, claim_hash, claim_expires_at, email, reviewed_by, reviewed_at)
    VALUES (${workspaceId()}, ?,?,?,?,'ACTIVE','HOSTELER',?,?,1,?,?,?,?,?)`,
    [userId, r.idCardNo, hostelId, r.roomNo, r.validFrom || null, r.validUntil || null, claimHash(code), expires, r.email || null, actorId, nowIso()]);
  return { idCardNo: r.idCardNo, name: r.name, code, expires, hasEmail: Boolean(r.email) };
}

router.post(['/admin/students','/ops/enrol-student'], requireRole('ADMIN','STAFF'), handle(async (req, res) => {
  if (currentWorkspace().kind !== 'CAMPUS') throw new HttpError(403,'Choose a campus to add a student.');
  const b = parse(z.object({
    idCardNo: zIdCard, name: zText(2, 80), hostelId: zId, roomNo: zRoom,
    mobile: zMobile.or(z.literal('')).default(''), email: z.string().trim().toLowerCase().email().max(120).or(z.literal('')).default(''),
    validFrom: zDate.or(z.literal('')).default(''), validUntil: zDate.or(z.literal('')).default('')
  }).refine(r => !r.validFrom || !r.validUntil || r.validFrom <= r.validUntil, 'Check the plan dates'), req.body);
  if (b.email) await checkStudentEmail(b.email);
  const entry = await db.tx(async () => {
    if (!await db.get('SELECT id FROM hostels WHERE id = ? AND active = 1', [b.hostelId])) throw new HttpError(400, 'Choose an active hostel.');
    if (await db.get('SELECT id FROM users WHERE login_id = ?', [b.idCardNo])) throw new HttpError(409, 'This ID already exists.');
    if (b.email && await db.get('SELECT user_id FROM students WHERE lower(email) = ?', [b.email])) throw new HttpError(409, 'This email already exists.');
    const entry = await addOfficeStudent(b, b.hostelId, actor(req).id);
    await logActivity(actor(req).id, 'STUDENT_ADDED', 'student', b.idCardNo, b.name);
    return entry;
  });
  res.status(201).json({ codes: [entry] });
}));

router.post('/admin/students/claim-invite', handle(async (req, res) => {
  const place = currentWorkspace();
  if (place.kind !== 'CAMPUS' || place.status !== 'ACTIVE') throw new HttpError(409, 'Choose an active campus to send invitations.');
  if (!mailUsable()) throw new HttpError(503, 'Email sending is unavailable. Configure the verified sender in Render.');
  const input = parse(z.object({ idCardNo: zIdCard, code: z.string().regex(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/) }), req.body);
  const hash = claimHash(input.code);
  const attempt = nowIso();
  const reservation = await db.tx(async () => {
    const student = await db.get<{ user_id: number }>('SELECT user_id FROM students WHERE id_card_no=?', [input.idCardNo]);
    if (!student) throw new HttpError(404, 'Student not found in this campus.');
    await db.lockRow('users', student.user_id);
    const row = await db.get<{
      name: string; email: string | null; claim_hash: string | null; claim_expires_at: string;
      claim_invite_key: string | null; claim_invite_attempt_at: string | null; claim_invite_sent_at: string | null;
    }>(`SELECT u.name,s.email,s.claim_hash,s.claim_expires_at,s.claim_invite_key,s.claim_invite_attempt_at,s.claim_invite_sent_at
      FROM students s JOIN users u ON u.id=s.user_id
      WHERE s.user_id=? AND u.active=1 AND s.status='ACTIVE' AND s.claimable=1 AND s.left_at IS NULL`, [student.user_id]);
    if (!row || row.claim_hash !== hash || !row.claim_expires_at || row.claim_expires_at <= attempt) {
      throw new HttpError(409, 'This claim code has expired, changed or already been used.');
    }
    if (!row.email) return { state: 'NO_EMAIL' as const };
    const key = crypto.createHash('sha256').update(hash + ':' + row.email.toLowerCase()).digest('hex');
    if (row.claim_invite_key === key) {
      if (row.claim_invite_sent_at) return { state: 'ALREADY_SENT' as const };
      if (row.claim_invite_attempt_at && Date.parse(attempt) - Date.parse(row.claim_invite_attempt_at) < 120_000) {
        throw new HttpError(409, 'An invitation send is in progress. Wait briefly before retrying.');
      }
    }
    await db.run(`UPDATE students SET claim_invite_key=?,claim_invite_attempt_at=?,claim_invite_sent_at=NULL
      WHERE workspace_id=? AND user_id=?`, [key, attempt, place.id, student.user_id]);
    return { state: 'RESERVED' as const, studentId: student.user_id, key, email: row.email, name: row.name, expires: row.claim_expires_at };
  });
  if (reservation.state !== 'RESERVED') { res.json({ state: reservation.state }); return; }

  const site = 'https://everjoy-lawndry.onrender.com';
  const expires = new Intl.DateTimeFormat('en-IN', { timeZone: place.timezone, dateStyle: 'long', timeStyle: 'short' }).format(new Date(reservation.expires));
  const text = [
    `Hello ${reservation.name},`, '',
    `The laundry office at ${place.name} has set up your Everjoy Lawndry account.`, '',
    `Student ID: ${input.idCardNo}`, `Your one-time claim code: ${input.code}`, `Expires: ${expires} (${place.timezone})`, '',
    `1. Open ${site}/#/claim in your browser. If you use the Everjoy app, open Create or claim an account, then Use a claim code. Older app versions show Have a claim code? on the sign-in screen.`,
    `2. Choose ${place.name} if asked. Enter your student ID and claim code, then tap Register.`,
    '3. Set and confirm a password, then complete any profile details the app asks for.',
    '4. From then on, sign in to the website or app using your student ID and password.', '',
    `Phone setup and Android app download: ${site}/download.html`, '',
    'Keep your one-time code private. Contact your campus laundry counter for help.',
    'Everjoy Lawndry',
  ].join('\n');

  try {
    await sendMail({ to: reservation.email, subject: 'Activate your Everjoy Lawndry account', text });
  } catch {
    await db.run(`UPDATE students SET claim_invite_attempt_at=NULL
      WHERE workspace_id=? AND user_id=? AND claim_invite_key=? AND claim_invite_attempt_at=?`,
      [place.id, reservation.studentId, reservation.key, attempt]);
    throw new HttpError(502, 'The email provider could not accept this invitation. Retry this address.');
  }
  await db.run(`UPDATE students SET claim_invite_sent_at=?,claim_invite_attempt_at=NULL
    WHERE workspace_id=? AND user_id=? AND claim_invite_key=? AND claim_invite_attempt_at=?`,
    [nowIso(), place.id, reservation.studentId, reservation.key, attempt]);
  await logActivity(actor(req).id, 'STUDENT_INVITE_SENT', 'student', input.idCardNo);
  res.json({ state: 'SENT' });
}));

router.post('/admin/students/reissue', handle(async (req, res) => {
  const b = parse(z.union([z.object({ studentId: zId }), z.object({ all: z.literal(true) })]), req.body);
  const codes = await db.tx(async () => {
    const id = 'studentId' in b ? b.studentId : null;
    const rows = await db.all<{ user_id: number; id_card_no: string; name: string }>(
      `SELECT st.user_id, st.id_card_no, u.name FROM students st JOIN users u ON st.user_id = u.id
       WHERE u.active = 1 AND st.claimable = 1 AND st.left_at IS NULL ${id ? 'AND st.user_id = ?' : ''} ORDER BY st.user_id`, id ? [id] : []);
    const result = [];
    for (const row of rows) {
      await db.lockRow('users', row.user_id);
      const { code, expires } = issueClaimCode();
      const updated = await db.run(`UPDATE students SET claim_hash = ?, claim_expires_at = ?, claim_ticket_hash = NULL, claim_ticket_until = NULL WHERE workspace_id = ${workspaceId()} AND (user_id = ? AND claimable = 1)`,
        [claimHash(code), expires, row.user_id]);
      if (updated.changes) result.push({ idCardNo: row.id_card_no, name: row.name, code, expires });
    }
    if (id && !result.length) throw new HttpError(409, 'Only unclaimed accounts can receive a new code.');
    await logActivity(actor(req).id, 'CLAIM_CODES_REISSUED', 'student', id ? String(id) : null, `${result.length} codes issued`);
    return result;
  });
  res.json({ codes });
}));

router.post('/admin/students/validity', handle(async (req, res) => {
  const b = parse(z.object({
    validFrom: z.union([z.literal(''), zDate]).optional().default(''),
    validUntil: z.union([z.literal(''), zDate]),
    scope: z.enum(['ALL', 'HOSTEL', 'IDS']),
    hostelId: zId.optional(),
    ids: z.array(zId).max(5000).optional(),
  }), req.body);
  if (b.validFrom && b.validUntil && b.validFrom > b.validUntil) throw new HttpError(400, 'The plan start must be before its end.');
  const where: string[] = ["kind = 'HOSTELER'", "status = 'ACTIVE'"];
  const p: unknown[] = [b.validFrom || null, b.validUntil || null];
  if (b.scope === 'HOSTEL') {
    if (!b.hostelId) throw new HttpError(400, 'Choose a hostel.');
    where.push('hostel_id = ?'); p.push(b.hostelId);
  }
  if (b.scope === 'IDS') {
    if (!b.ids?.length) throw new HttpError(400, 'Choose at least one student.');
    where.push(`user_id IN (${b.ids.map(() => '?').join(',')})`); p.push(...b.ids);
  }
  const r = await db.run(`UPDATE students SET valid_from = ?, valid_until = ? WHERE workspace_id = ${workspaceId()} AND (${where.join(' AND ')})`, p);
  await logActivity(actor(req).id, 'PLAN_DATES_SET', 'student', null, `${r.changes} students → ${b.validFrom || '…'} to ${b.validUntil || 'no end date'} (${b.scope})`);
  res.json({ changed: r.changes });
}));

/* ------------------------------------------------------------ Excel import */

const IMPORT_COLUMNS = {
  students: ['ID Card No', 'Full Name', 'Mobile', 'University Email', 'Hostel', 'Room', 'Valid From', 'Valid Until'],
  staff: ['Full Name', 'Username', 'Mobile', 'Role'],
} as const;
/** Columns a sheet must have; the others may be missing (older templates). */
const REQUIRED_COLUMNS = {
  students: ['ID Card No', 'Full Name', 'Mobile', 'Hostel', 'Room'],
  staff: ['Full Name', 'Username', 'Role'],
} as const;
type ImportType = keyof typeof IMPORT_COLUMNS;

/** A ready-made Excel file with the right headers, an example row and instructions. */
router.get('/admin/import/template/:type', handle(async (req, res) => {
  const type = parse(z.enum(['students', 'staff']), req.params.type) as ImportType;
  const example = type === 'students'
    ? [{ 'ID Card No': 'EJ2026101', 'Full Name': 'Ananya Rao', 'Mobile': '9876543210', 'University Email': 'ananya.rao@university.edu.in', 'Hostel': 'Girls Hostel 1', 'Room': '204', 'Valid From': '2027-01-01', 'Valid Until': '2027-06-30' }]
    : [{ 'Full Name': 'Suresh Kumar', 'Username': 'SURESH', 'Mobile': '9811122233', 'Role': 'STAFF' }];
  const help = type === 'students'
    ? [['How to fill this sheet'], ['One student per row. Keep the header row exactly as it is and delete the example row.'],
      ['ID Card No: as printed on the ID card. Students sign in with it.'], ['Mobile: 10 digits. Used by staff to contact the student.'],
      ['University Email: Students can claim with their ID or this email. Hand out the one-time code privately.'],
      ['Hostel: must match a hostel name (a new name creates that hostel).'],
      ['Valid From / Valid Until: the semester of the hostel plan, as YYYY-MM-DD. Jan–Jun semester: 2027-01-01 to 2027-06-30. Jul–Dec semester: 2027-07-01 to 2027-12-31. Leave both empty for no dates.'],
      ['A student who is already registered is updated (hostel, room, valid until), not added twice.']]
    : [['How to fill this sheet'], ['One staff member per row. Keep the header row and delete the example row.'],
      ['Username: letters and numbers, used to sign in.'], ['Role: STAFF (counter) or ADMIN.'],
      ['After the upload you get a temporary password for each person; they choose their own at first sign-in.']];
  const header = [...IMPORT_COLUMNS[type]];
  const buf = await writeXlsx([
    { name: type === 'students' ? 'Students' : 'Staff', header, rows: example.map(e => header.map(h => (e as Record<string, string>)[h])), widths: header.map(() => 18) },
    { name: 'Instructions', rows: help, widths: [110] },
  ]);
  res.setHeader('Content-Type', XLSX_TYPE);
  res.setHeader('Content-Disposition', `attachment; filename="everjoy-${type}-import-template.xlsx"`);
  res.send(buf);
}));

const sheetUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 2 * 1024 * 1024, files: 1, fields: 5, fieldSize: 1024, fieldNameSize: 64, parts: 6, headerPairs: 50 },
  fileFilter: (_req, file, cb) => (/\.(xlsx|csv)$/i.test(file.originalname) ? cb(null, true) : cb(new HttpError(400, 'Upload the Excel file (.xlsx) or a .csv file.'))),
});

/** Excel may turn 2027-05-31 into 5/31/27 or a serial number: normalise to YYYY-MM-DD. */
function excelDate(v: string) {
  if (!v) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
  if (/^\d{5}$/.test(v)) return new Date(Date.UTC(1899, 11, 30) + Number(v) * 86400_000).toISOString().slice(0, 10);   // Excel serial day
  const m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/.exec(v);   // day/month/year, as written in India
  if (m) { const y = m[3].length === 2 ? `20${m[3]}` : m[3]; return `${y}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`; }
  return v;
}

/**
 * Import students or staff from the template. All rows are checked first: if any row has a
 * problem, nothing is imported and every problem is listed with its row number.
 */
router.post('/admin/import/:type', sheetUpload.single('file'), handle(async (req, res) => {
  const type = parse(z.enum(['students', 'staff']), req.params.type) as ImportType;
  if (!req.file) throw new HttpError(400, 'Choose the filled-in Excel file.');
  const sheet = await readUpload(req.file.buffer, /\.csv$/i.test(req.file.originalname));
  if (!sheet.length) throw new HttpError(400, 'The sheet has no rows under the header.');
  const rows = sheet.map(r => r.cells);
  const hasFrom = !!rows[0] && 'valid from' in rows[0];
  const hasUntil = !!rows[0] && 'valid until' in rows[0];
  const rowNo = (i: number) => sheet[i].row;
  const missing = REQUIRED_COLUMNS[type].filter(h => !(h.toLowerCase() in rows[0]));
  if (missing.length) throw new HttpError(400, `Missing column(s): ${missing.join(', ')}. Use the template from this page.`);
  const errors: { row: number; message: string }[] = [];
  const col = (r: Record<string, string>, h: string) => r[h.toLowerCase()] ?? '';

  if (type === 'students') {
    const schema = z.object({
      idCardNo: zIdCard, name: zText(2, 80), mobile: zMobile, hostel: zText(1, 40), roomNo: zRoom,
      email: z.union([z.literal(''), z.string().trim().toLowerCase().max(120).email('not a valid email')]),
      validFrom: z.union([z.literal(''), zDate]), validUntil: z.union([z.literal(''), zDate]),
    }).refine(x => !x.validFrom || !x.validUntil || x.validFrom <= x.validUntil, { message: 'Valid From must be before Valid Until', path: ['validFrom'] });
    const parsed: (z.infer<typeof schema> & { row: number })[] = [];
    const seen = new Set<string>();
    rows.forEach((r, i) => {
      const result = schema.safeParse({ idCardNo: col(r, 'ID Card No'), name: col(r, 'Full Name'), mobile: col(r, 'Mobile'), email: col(r, 'University Email'), hostel: col(r, 'Hostel'), roomNo: col(r, 'Room'), validFrom: excelDate(col(r, 'Valid From')), validUntil: excelDate(col(r, 'Valid Until')) });
      if (!result.success) { const iss = result.error.issues[0]; errors.push({ row: rowNo(i), message: `${String(iss.path[0] ?? '')}: ${iss.message}` }); return; }
      if (seen.has(result.data.idCardNo)) { errors.push({ row: rowNo(i), message: `ID card ${result.data.idCardNo} appears twice in the sheet` }); return; }
      if (result.data.email && seen.has(`@${result.data.email}`)) { errors.push({ row: rowNo(i), message: `Email ${result.data.email} appears twice in the sheet` }); return; }
      seen.add(result.data.idCardNo);
      if (result.data.email) seen.add(`@${result.data.email}`);
      parsed.push({ ...result.data, row: rowNo(i) });
    });
    for (const r of parsed) {
      const clash = await db.get<{ role: string; kind: string | null }>('SELECT u.role, st.kind FROM users u LEFT JOIN students st ON st.user_id = u.id WHERE u.login_id = ?', [r.idCardNo]);
      if (clash && clash.role !== 'STUDENT') errors.push({ row: r.row, message: `${r.idCardNo} is already a staff username` });
      else if (clash && clash.kind === 'WALKIN') errors.push({ row: r.row, message: `${r.idCardNo} belongs to a walk-in customer` });
      const current = await db.get<{ email: string | null }>('SELECT email FROM students WHERE id_card_no = ?', [r.idCardNo]);
      if (r.email && r.email !== (current?.email ?? '').toLowerCase()) {
        try { await checkStudentEmail(r.email); } catch (e) { errors.push({ row: r.row, message: (e as Error).message }); continue; }
        const other = await db.get<{ id_card_no: string }>('SELECT id_card_no FROM students WHERE lower(email) = ? AND id_card_no != ?', [r.email, r.idCardNo]);
        if (other) errors.push({ row: r.row, message: `${r.email} is already used by ${other.id_card_no}` });
      }
    }
    if (errors.length) return res.status(422).json({ error: `Nothing was imported. Fix ${errors.length} row(s) and upload again.`, details: { errors: errors.slice(0, 200) } });
    const result = await db.tx(async () => {
      let created = 0, updated = 0;
      const newHostels: string[] = [];
      // One-time claim codes for students who haven't set their password yet (shown once, stored hashed, 30 days).
      const codes: Awaited<ReturnType<typeof addOfficeStudent>>[] = [];
      const hostelId = async (name: string) => {
        const h = await db.get<{ id: number }>('SELECT id FROM hostels WHERE lower(name) = lower(?)', [name]);
        if (h) return h.id;
        newHostels.push(name);
        return insertId(`INSERT INTO hostels (workspace_id, name) VALUES (${workspaceId()}, ?)`, [name]);
      };
      for (const r of parsed) {
        const hid = await hostelId(r.hostel);
        const existing = await db.get<{ user_id: number; claimable: number; email: string | null }>('SELECT user_id, claimable, email FROM students WHERE id_card_no = ?', [r.idCardNo]);
        if (existing) {
          // A sheet without the date columns leaves the plan dates as they are; an empty cell in a date column clears it.
          const sets = ['hostel_id = ?', 'room_no = ?', "kind = 'HOSTELER'"];
          const vals: unknown[] = [hid, r.roomNo];
          if (hasFrom) { sets.push('valid_from = ?'); vals.push(r.validFrom || null); }
          if (hasUntil) { sets.push('valid_until = ?'); vals.push(r.validUntil || null); }
          await db.run(`UPDATE students SET ${sets.join(', ')} WHERE workspace_id = ${workspaceId()} AND (user_id = ?)`, [...vals, existing.user_id]);
          if (existing.claimable && r.email && r.email !== (existing.email ?? '').toLowerCase()) {
            // An office correction invalidates outstanding activation tickets and email challenges.
            await db.run(`UPDATE students SET email = ?, email_verified_at = NULL, claim_ticket_hash = NULL, claim_ticket_until = NULL WHERE workspace_id = ${workspaceId()} AND (user_id = ?)`, [r.email, existing.user_id]);
            await db.run(`UPDATE users SET token_version = token_version + 1 WHERE id IN (SELECT id FROM users) AND (id = ?)`, [existing.user_id]);
          }
          updated++;
          continue;
        }
        codes.push(await addOfficeStudent(r, hid, actor(req).id));
        created++;
      }
      await logActivity(actor(req).id, 'STUDENTS_IMPORTED', 'student', null, `${created} added, ${updated} updated${newHostels.length ? `, new hostels: ${newHostels.join(', ')}` : ''}`);
      return { created, updated, newHostels, codes };
    });
    return res.json(result);
  }

  // staff
  const schema = z.object({
    name: zText(2, 80),
    loginId: z.string().transform(normaliseLogin).pipe(z.string().min(3, 'Username must be at least 3 characters').max(30).regex(/^[A-Z0-9._-]+$/, 'Username can only have letters, numbers, . _ -')),
    mobile: zMobile.or(z.literal('')),
    role: z.string().transform(v => v.trim().toUpperCase() || 'STAFF').pipe(z.enum(['STAFF', 'ADMIN'], { error: 'Role must be STAFF or ADMIN' })),
  });
  const parsed: (z.infer<typeof schema> & { row: number })[] = [];
  const seen = new Set<string>();
  rows.forEach((r, i) => {
    const result = schema.safeParse({ name: col(r, 'Full Name'), loginId: col(r, 'Username'), mobile: col(r, 'Mobile'), role: col(r, 'Role') });
    if (!result.success) { const iss = result.error.issues[0]; errors.push({ row: rowNo(i), message: `${String(iss.path[0] ?? '')}: ${iss.message}` }); return; }
    if (seen.has(result.data.loginId)) { errors.push({ row: rowNo(i), message: `Username ${result.data.loginId} appears twice in the sheet` }); return; }
    seen.add(result.data.loginId);
    parsed.push({ ...result.data, row: rowNo(i) });
  });
  for (const r of parsed) {
    if (await db.get('SELECT 1 AS ok FROM users WHERE login_id = ?', [r.loginId])) errors.push({ row: r.row, message: `Username ${r.loginId} is already taken` });
  }
  if (errors.length) return res.status(422).json({ error: `Nothing was imported. Fix ${errors.length} row(s) and upload again.`, details: { errors: errors.slice(0, 200) } });
  const accounts = await db.tx(async () => {
    const out: { name: string; username: string; role: string; tempPassword: string }[] = [];
    for (const r of parsed) {
      const pass = tempPassword();
      const id = await insertId(`INSERT INTO users (workspace_id, role, login_id, name, mobile, password_hash, must_change_password, password_expires_at, created_at) VALUES (${workspaceId()}, ?,?,?,?,?,1,?,?)`,
        [r.role, r.loginId, r.name, r.mobile || null, await bcrypt.hash(pass, 10), tempPasswordExpiry(), nowIso()]);
      if (r.role === 'STAFF') await db.run('INSERT INTO staff_workspaces(user_id,workspace_id) VALUES (?,?)',[id,workspaceId()]);
      out.push({ name: r.name, username: r.loginId, role: r.role, tempPassword: pass });
    }
    await logActivity(actor(req).id, 'STAFF_IMPORTED', 'user', null, `${out.length} accounts`);
    return out;
  });
  res.json({ created: accounts.length, accounts });
}));

/* -------------------------------------------------------- staff work report */

/** What one staff member did in a period: orders, handovers, money, approvals, complaints. */
router.get('/admin/staff/:id/report', handle(async (req, res) => {
  const id = parse(zId, req.params.id);
  const r = parse(z.object({ from: zDate, to: zDate, page:z.coerce.number().int().min(0).max(1000000).default(0) }).refine(x => x.from <= x.to, 'Start date must be before end date'), req.query);
  const person = await db.get<Row>(`SELECT id, name, login_id, mobile, role, active, created_at FROM users WHERE id = ? AND role IN ('STAFF','ADMIN')`, [id]);
  if (!person) throw new HttpError(404, 'Staff account not found.');
  // Timestamps are UTC ISO strings; compare whole days with a small margin and filter by campus day in JS where it matters.
  const fromIso = `${shiftDayKey(r.from, -1)}T18:30:00.000Z`;
  const toIso = `${r.to}T18:30:00.000Z`;
  const [taken, delivered, money, approvals, complaints, roomChanges, lastActive, byDay, page] = await Promise.all([
    db.get<Row>(`SELECT COUNT(*) AS orders, COALESCE(SUM(clothes_count),0) AS clothes, COALESCE(ROUND(CAST(SUM(weight_kg) AS NUMERIC), 1),0) AS kg
      FROM orders WHERE received_by = ? AND day_key BETWEEN ? AND ? AND status != 'CANCELLED'`, [id, r.from, r.to]),
    db.get<Row>(`SELECT COUNT(*) AS orders, COALESCE(SUM(returned_count),0) AS clothes,
        COALESCE(SUM(CASE WHEN returned_count IS NOT NULL AND returned_count != clothes_count THEN 1 ELSE 0 END),0) AS mismatches
      FROM orders WHERE delivered_by = ? AND delivered_at >= ? AND delivered_at < ?`, [id, fromIso, toIso]),
    db.get<Row>(`SELECT COALESCE(SUM(CASE WHEN paid_method = 'CASH' THEN amount END),0) AS cash, COALESCE(SUM(CASE WHEN paid_method = 'UPI' THEN amount END),0) AS upi,
        COUNT(*) AS payments FROM orders WHERE paid_by = ? AND payment_status = 'PAID' AND paid_at >= ? AND paid_at < ?`, [id, fromIso, toIso]),
    db.get<Row>(`SELECT COALESCE(SUM(CASE WHEN action = 'STUDENT_APPROVED' THEN 1 ELSE 0 END),0) AS approved, COALESCE(SUM(CASE WHEN action = 'STUDENT_REJECTED' THEN 1 ELSE 0 END),0) AS rejected,
        COALESCE(SUM(CASE WHEN action IN ('WALKIN_ADDED','CUSTOMER_CREATED') THEN 1 ELSE 0 END),0) AS walkins, COALESCE(SUM(CASE WHEN action = 'PASSWORD_RESET' THEN 1 ELSE 0 END),0) AS resets
      FROM activity WHERE actor_id = ? AND created_at >= ? AND created_at < ?`, [id, fromIso, toIso]),
    db.get<Row>(`SELECT COUNT(DISTINCT complaint_id) AS handled, COALESCE(SUM(CASE WHEN status = 'RESOLVED' THEN 1 ELSE 0 END),0) AS resolved
      FROM complaint_updates WHERE by_user = ? AND at >= ? AND at < ?`, [id, fromIso, toIso]),
    db.get<Row>(`SELECT COUNT(*) AS c FROM activity WHERE actor_id = ? AND action IN ('ROOM_CHANGE_APPROVED','ROOM_CHANGE_REJECTED') AND created_at >= ? AND created_at < ?`, [id, fromIso, toIso]),
    db.get<Row>('SELECT MAX(created_at) AS at FROM activity WHERE actor_id = ?', [id]),
    db.all<Row>(`SELECT day_key AS day, COUNT(*) AS orders, COALESCE(ROUND(CAST(SUM(weight_kg) AS NUMERIC), 1),0) AS kg FROM orders
      WHERE received_by = ? AND day_key BETWEEN ? AND ? AND status != 'CANCELLED' GROUP BY day_key ORDER BY day_key`, [id, r.from, r.to]),
    db.all<Row>(`SELECT id,order_no,received_at,weight_kg,CASE WHEN payment_status='PAID' THEN amount ELSE 0 END AS collected FROM orders
      WHERE received_by=? AND day_key BETWEEN ? AND ? AND status!='CANCELLED' ORDER BY received_at DESC,id DESC LIMIT 11 OFFSET ?`,[id,r.from,r.to,r.page*10]),
  ]);
  res.json({ order_page:{rows:page.slice(0,10),more:page.length>10}, person, taken, delivered, money, approvals, complaints, room_changes: Number(roomChanges?.c ?? 0), last_active: lastActive?.at ?? null, by_day: byDay });
}));

function shiftDayKey(key: string, days: number) {
  const d = new Date(`${key}T12:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/* --------------------------------------------------------------- charts */

type By = 'day' | 'week' | 'month';
const bucketOf = (day: string, by: By) => (by === 'day' ? day : by === 'week' ? weekStart(day) : day.slice(0, 7));
/** The buckets to show, oldest first: 14 days, 12 weeks or 12 months up to today. */
function buckets(by: By) {
  const today = dayKey();
  if (by === 'day') return Array.from({ length: 14 }, (_, i) => addDays(today, i - 13));
  if (by === 'week') return Array.from({ length: 12 }, (_, i) => addDays(weekStart(today), (i - 11) * 7));
  const [y, m] = today.split('-').map(Number);
  return Array.from({ length: 12 }, (_, i) => { const d = new Date(Date.UTC(y, m - 1 - (11 - i), 1)); return d.toISOString().slice(0, 7); });
}
const firstDay = (b: string, by: By) => (by === 'month' ? `${b}-01` : b);

/** Orders per day (last 14 days), per week (last 12) or per month (last 12). */
router.get('/admin/trend', handle(async (req, res) => {
  const by = parse(z.enum(['day', 'week', 'month']).default('day'), req.query.by);
  const keys = buckets(by);
  const rows = await db.all<{ day: string; orders: number; kg: number }>(
    `SELECT day_key AS day, COUNT(*) AS orders, COALESCE(SUM(weight_kg), 0) AS kg FROM orders WHERE day_key >= ? AND status != 'CANCELLED' GROUP BY day_key`, [firstDay(keys[0], by)]);
  const sum = new Map(keys.map(k => [k, { key: k, orders: 0, kg: 0 }]));
  for (const r of rows) { const b = sum.get(bucketOf(r.day, by)); if (b) { b.orders += Number(r.orders); b.kg += Number(r.kg); } }
  res.json({ by, rows: [...sum.values()].map(b => ({ ...b, kg: Math.round(b.kg * 10) / 10 })) });
}));

/* ---------------------------------------------------------------- stats */

const hoursBetween = (a?: string | null, b?: string | null) => (a && b ? (Date.parse(b) - Date.parse(a)) / 3600_000 : null);
const avg = (xs: (number | null)[]) => { const v = xs.filter((x): x is number => x !== null && Number.isFinite(x) && x >= 0); return v.length ? Math.round((v.reduce((a, b) => a + b, 0) / v.length) * 10) / 10 : null; };

/**
 * How fast and how well the laundry works in a period:
 * turnaround per service and per staff member (drop-off → ready → collected), on-time share,
 * and complaints (over time, per 100 orders, by type, time to resolve, students who complain often).
 */
router.get('/admin/manager-metrics', handle(async (req,res) => {
  const range=parse(z.object({from:zDate,to:zDate}).refine(r=>r.from<=r.to, 'Start date must be before end date'),req.query);
  res.json(await managerMetrics(range.from,range.to));
}));

router.get('/admin/stats', handle(async (req, res) => {
  const q = parse(z.object({ from: zDate, to: zDate, by: z.enum(['day', 'week', 'month']).default('day') })
    .refine(x => x.from <= x.to, 'Start date must be before end date'), req.query);
  const places=await officePlaces();
  const timezones=new Map(places.map(w=>[w.id,w]));
  const complaintWindows=places.flatMap(place=>inWorkspace(place,()=>[place.id,localDateTimeIso(q.from,'00:00'),localDateTimeIso(addDays(q.to,1),'00:00')]));
  const windows=places.map(()=>'(CAST(? AS INTEGER),?,?)').join(',');
  const [orders, serviceNames, readyEvents, staff, complaints] = await Promise.all([
    db.all<{ id: number; received_at: string; ready_at: string | null; delivered_at: string | null; expected_at: string; received_by: number; delivered_by: number | null; student_id: number }>(
      `SELECT id, received_at, ready_at, delivered_at, expected_at, received_by, delivered_by, student_id FROM orders
       WHERE day_key BETWEEN ? AND ? AND status != 'CANCELLED'`, [q.from,q.to]),
    db.all<{id:number;service_name:string}>(`WITH ${reportLines} SELECT DISTINCT o.id,l.service_name
      FROM report_lines l JOIN orders o ON o.id=l.order_id WHERE o.day_key BETWEEN ? AND ? AND o.status!='CANCELLED'`,[q.from,q.to]),
    db.all<{ order_id: number; by_user: number | null; at: string }>(
      `SELECT e.order_id, e.by_user, e.at FROM order_events e JOIN orders o ON o.id = e.order_id
       WHERE e.type = 'READY' AND o.day_key BETWEEN ? AND ? ORDER BY e.id`, [q.from, q.to]),
    db.all<{ id: number; name: string }>(`SELECT id, name FROM actor_names WHERE role IN ('STAFF','ADMIN')`),
    db.all<{ id: number; workspace_id:number; student_id: number; category: string; status: string; created_at: string; resolved_at: string | null; name: string; id_card_no: string }>(
      `WITH windows(workspace,start_at,end_at) AS (VALUES ${windows})
       SELECT c.id,c.workspace_id,c.student_id,c.category,c.status,c.created_at,u.name,
         COALESCE(CASE WHEN st.kind!='WALKIN' THEN st.id_card_no END,'') AS id_card_no,
         (SELECT MAX(cu.at) FROM complaint_updates cu WHERE cu.complaint_id=c.id AND cu.status='RESOLVED') AS resolved_at
       FROM complaints c JOIN windows w ON w.workspace=c.workspace_id JOIN users u ON u.id=c.student_id
       LEFT JOIN students st ON st.user_id=c.student_id WHERE c.created_at>=w.start_at AND c.created_at<w.end_at`,complaintWindows),
  ]);

  const ordersById = new Map(orders.map(o=>[o.id,o]));
  const byServiceMap = new Map<string, typeof orders>();
  for (const {id,service_name} of serviceNames) {
    const order=ordersById.get(id);
    if (!order) continue;
    const group = byServiceMap.get(service_name);
    if (group) group.push(order); else byServiceMap.set(service_name,[order]);
  }
  const turnaround = (list: typeof orders) => {
    const readyList = list.filter(o => o.ready_at);
    return {
      orders: list.length,
      ready: readyList.length,
      collected: list.filter(o => o.delivered_at).length,
      to_ready_h: avg(list.map(o => hoursBetween(o.received_at, o.ready_at))),
      wait_h: avg(list.map(o => hoursBetween(o.ready_at, o.delivered_at))),
      total_h: avg(list.map(o => hoursBetween(o.received_at, o.delivered_at))),
      on_time: readyList.length ? Math.round((readyList.filter(o => o.ready_at! <= o.expected_at).length / readyList.length) * 100) : null,
    };
  };
  const byService = [...byServiceMap.entries()].map(([name, list]) => ({ name, ...turnaround(list) })).sort((a, b) => b.orders - a.orders);

  // Per staff member: who took orders, who marked them ready (and how fast), who handed them over
  const lastReady = new Map<number, number | null>();
  for (const e of readyEvents) lastReady.set(e.order_id, e.by_user);
  const names = new Map(staff.map(s => [s.id, s.name]));
  const people = new Map<string, { name: string; taken: number; marked_ready: number; ready_h: (number | null)[]; handed_over: number; wait_h: (number | null)[] }>();
  const person = (id: number | null) => {
    const key = id === null ? 'auto' : String(id);
    if (!people.has(key)) people.set(key, { name: id === null ? 'Automatic' : names.get(id) ?? 'Former staff', taken: 0, marked_ready: 0, ready_h: [], handed_over: 0, wait_h: [] });
    return people.get(key)!;
  };
  for (const o of orders) {
    person(o.received_by).taken++;
    if (lastReady.has(o.id) && o.ready_at) { const p = person(lastReady.get(o.id) ?? null); p.marked_ready++; p.ready_h.push(hoursBetween(o.received_at, o.ready_at)); }
    if (o.delivered_by && o.delivered_at) { const p = person(o.delivered_by); p.handed_over++; p.wait_h.push(hoursBetween(o.ready_at, o.delivered_at)); }
  }
  const byStaff = [...people.values()].map(p => ({ name: p.name, taken: p.taken, marked_ready: p.marked_ready, to_ready_h: avg(p.ready_h), handed_over: p.handed_over, wait_h: avg(p.wait_h) }))
    .sort((a, b) => (b.taken + b.marked_ready + b.handed_over) - (a.taken + a.marked_ready + a.handed_over));

  // Complaints
  const dayOf = (iso: string, workspace:number) => inWorkspace(timezones.get(workspace)!,()=>dayKey(new Date(iso)));
  const keys: string[] = [];
  for (let d = q.from; d <= q.to && keys.length < 400; d = addDays(d, 1)) { const b = bucketOf(d, q.by); if (!keys.includes(b)) keys.push(b); }
  const series = new Map(keys.map(k => [k, 0]));
  for (const c of complaints) { const b = bucketOf(dayOf(c.created_at,c.workspace_id), q.by); series.set(b, (series.get(b) ?? 0) + 1); }
  const perStudent = new Map<number, { name: string; id_card_no: string; complaints: number }>();
  for (const c of complaints) { const p = perStudent.get(c.student_id) ?? { name: c.name, id_card_no: c.id_card_no, complaints: 0 }; p.complaints++; perStudent.set(c.student_id, p); }
  const categories = new Map<string, number>();
  for (const c of complaints) categories.set(c.category, (categories.get(c.category) ?? 0) + 1);
  const customers = new Set(orders.map(o => o.student_id)).size;
  res.json({
    from: q.from, to: q.to, by: q.by,
    overall: turnaround(orders),
    byService,
    byStaff,
    complaints: {
      total: complaints.length,
      open: complaints.filter(c => c.status !== 'RESOLVED').length,
      per_100_orders: orders.length ? Math.round((complaints.length / orders.length) * 1000) / 10 : null,
      students: perStudent.size,
      share_of_customers: customers ? Math.round((perStudent.size / customers) * 1000) / 10 : null,
      resolve_h: avg(complaints.map(c => hoursBetween(c.created_at, c.resolved_at))),
      series: [...series.entries()].map(([key, count]) => ({ key, count })),
      byCategory: [...categories.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count),
      repeat: [...perStudent.values()].filter(p => p.complaints >= 2).sort((a, b) => b.complaints - a.complaints).slice(0, 10),
    },
  });
}));

/* ----------------------------------------------------- students who left */

/**
 * Remove students who have left the hostel from the student list. Their account is switched off and
 * signed out, but their orders, payments and complaints stay in the register. They can be restored.
 */
router.post('/admin/students/leave', handle(async (req, res) => {
  const b = parse(z.object({ ids: z.array(zId).min(1).max(2000), note: z.string().trim().max(200).optional().default('') }), req.body);
  const blocked: string[] = [];
  let changed = 0;
  await db.tx(async () => {
    for (const id of [...new Set(b.ids)].sort((a, b) => a - b)) {
      await db.lockRow('users', id);
      const s = await db.get<{ name: string; id_card_no: string; left_at: string | null }>('SELECT u.name, st.id_card_no, st.left_at FROM students st JOIN users u ON u.id = st.user_id WHERE st.user_id = ?', [id]);
      if (!s || s.left_at) continue;
      const busy = await db.get<{ c: number }>(`SELECT COUNT(*) AS c FROM orders WHERE student_id = ? AND (status IN ('RECEIVED','WASHING','READY') OR payment_status = 'DUE')`, [id]);
      if (Number(busy?.c)) { blocked.push(`${s.name} (${s.id_card_no})`); continue; }
      await db.run(`UPDATE students SET left_at = ?, pending_hostel_id = NULL, pending_room_no = NULL, change_requested_at = NULL WHERE workspace_id = ${workspaceId()} AND (user_id = ?)`, [nowIso(), id]);
      await db.run(`UPDATE users SET active = 0, token_version = token_version + 1 WHERE id IN (SELECT id FROM users) AND (id = ?)`, [id]);
      await logActivity(actor(req).id, 'STUDENT_LEFT', 'student', s.id_card_no, b.note || 'Left the hostel');
      changed++;
    }
  });
  res.json({ changed, blocked });
}));

router.post('/admin/students/:id/restore', handle(async (req, res) => {
  const id = parse(zId, req.params.id);
  await db.tx(async () => {
    await db.lockRow('users', id);
    const s = await db.get<{ id_card_no: string; left_at: string | null }>('SELECT id_card_no, left_at FROM students WHERE user_id = ?', [id]);
    if (!s) throw new HttpError(404, 'Student not found.');
    if (!s.left_at) throw new HttpError(409, 'This student is on the list already.');
    await db.run(`UPDATE students SET left_at = NULL WHERE workspace_id = ${workspaceId()} AND user_id = ?`, [id]);
    await db.run(`UPDATE users SET active = 1 WHERE workspace_id = ${workspaceId()} AND id = ?`, [id]);
    await logActivity(actor(req).id, 'STUDENT_RESTORED', 'student', s.id_card_no);
  });
  res.json({ ok: true });
}));

router.delete('/admin/students/:id', handle(async (req, res) => {
  const id = parse(zId, req.params.id);
  await db.tx(async () => {
    await db.lockRow('users', id);
    const student = await db.get<{ left_at: string | null; photo: string | null }>(`SELECT s.left_at, u.photo FROM students s
      JOIN users u ON u.id = s.user_id WHERE s.user_id = ? AND s.kind != 'WALKIN'`, [id]);
    if (!student) throw new HttpError(404, 'Student not found.');
    if (!student.left_at) throw new HttpError(409, 'Move this student to Left hostel before deleting the profile.');
    if (await db.get(`SELECT id FROM orders WHERE student_id = ? AND (status IN ('RECEIVED','WASHING','READY') OR payment_status = 'DUE')`, [id]))
      throw new HttpError(409, 'Resolve the student’s open orders and balances first.');
    const wid = workspaceId();
    await db.run(`DELETE FROM students WHERE workspace_id = ${wid} AND user_id = ?`, [id]);
    await db.run(`DELETE FROM login_challenges WHERE workspace_id = ${wid} AND user_id = ?`, [id]);
    await db.run(`DELETE FROM notifications WHERE workspace_id = ${wid} AND user_id = ?`, [id]);
    if (student.photo) await db.run(`DELETE FROM files WHERE workspace_id = ${wid} AND name = ?`, [student.photo]);
    await db.run(`UPDATE orders SET mobile = NULL, room_no = '' WHERE workspace_id = ${wid} AND student_id = ?`, [id]);
    // Accounting history still references this row. Retain its ID and remove profile and credentials.
    await db.run(`UPDATE users SET name = 'Deleted student', login_id = NULL, mobile = NULL, photo = NULL, password_hash = '',
      active = 0, must_change_password = 0, password_expires_at = NULL, token_version = token_version + 1
      WHERE workspace_id = ${wid} AND id = ?`, [id]);
    await logActivity(actor(req).id, 'STUDENT_DELETED', 'student', id);
  });
  res.json({ ok: true });
}));
