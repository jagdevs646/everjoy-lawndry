import { laundryForHostel, laundryOffices } from '../campus-laundries.js';
import { customerProfile } from '../customer-accounts.js';
import { currentWorkspace, workspaceId } from '../workspace-context.js';
import { NextFunction, Request, Response, Router } from 'express';
import { z } from 'zod';
import { db, insertId, logActivity } from '../db.js';
import { AuthedRequest, requireRole } from '../auth.js';
import { photoUpload, savePhoto } from '../files.js';
import { checkStudentEmail, startChallenge, studentOtpOn } from '../otp.js';
import { slipKey } from '../auth.js';
import { getSettings, listServices, monthUsage, planStatus } from '../rules.js';
import { CODE_STEP_SECONDS, disputeComplaint, getRequest, orderForSign, recordSignoff, requestKey, statementFor, type ConfirmRequest, type Origin } from '../signoff.js';
import { announcementsFor, complaintDetail, listComplaints, orderDetail, studentProfile } from '../queries.js';
import { HttpError, handle, nowIso, parse, zId, zText } from '../util.js';
import { zIdCard, zMobile, zRoom } from './public.js';

export const router = Router();
router.use('/me', requireRole('STUDENT'));

const me = (req: unknown) => (req as AuthedRequest).user;

export const COMPLAINT_CATEGORIES = ['Missing clothes', 'Damaged clothes', 'Wrong count', 'Not washed properly', 'Delay', 'Behaviour', 'Other'] as const;

/** Student-facing order fields: own orders only, includes the QR token for the digital slip. */
const MY_ORDER_COLS = `id, order_no, weight_kg, clothes_count, service, note, status, within_kg, extra_kg, amount, payment_status, paid_method, paid_at,
  qr_token, received_at, expected_at, ready_at, delivered_at, returned_count, cancel_reason, hostel_name, room_no, service_name, unit, rate, charge_note, tag_no,
  dropoff_ack, dropoff_ack_at, pickup_ack, pickup_ack_at, dropoff_needed, basket_cards, laundry_office_id,
  (SELECT l.name FROM laundry_offices l WHERE l.id=orders.laundry_office_id AND l.workspace_id=orders.workspace_id) AS laundry_office_name,
  (SELECT l.location FROM laundry_offices l WHERE l.id=orders.laundry_office_id AND l.workspace_id=orders.workspace_id) AS laundry_office_location`;

/** Never send the order's QR token to the phone: send the derived key that signs the rotating QR instead. */
const withSlipKey = <T extends Record<string, unknown>>(o: T) => {
  const { qr_token: token, ...rest } = o as T & { qr_token?: string | null };
  return { ...rest, qr_key: token && ['RECEIVED', 'WASHING', 'READY'].includes(String(o.status)) ? slipKey(token) : null };
};

function customerOrder(row:Record<string,unknown>) {
  const { hostel_name, room_no, id_card_no, within_kg, extra_kg, ...customer } = row;
  return customer;
}

router.use('/me', (req, _res, next) => {
  if (me(req).account_type==='CUSTOMER' && ['/email','/complete-profile'].includes(req.path))
    return next(new HttpError(404,'Page not found.'));
  if (me(req).complete_profile && !['/complete-profile', '/photo', '/email'].includes(req.path))
    return next(new HttpError(403, 'Complete your profile first.'));
  next();
});

router.post('/me/complete-profile', handle(async (req, res) => {
  const user = me(req);
  if (user.complete_profile) {
    const p = await studentProfile(user.id);
    if (!p.photo || (!p.email && await studentOtpOn())) throw new HttpError(400, 'Complete your missing profile details.');
    await db.tx(async () => {
      if (!p.mobile) {
        const b = parse(z.object({ mobile: zMobile }), req.body);
        await db.run(`UPDATE users SET mobile = ? WHERE id IN (SELECT id FROM users) AND (id = ?)`, [b.mobile, user.id]);
      }
      await db.run(`UPDATE students SET complete_profile = 0 WHERE workspace_id = ${workspaceId()} AND (user_id = ?)`, [user.id]);
    });
  }
  res.json({ ok: true });
}));

router.get('/me/home', handle(async (req, res) => {
  const user = me(req);
  const retail = user.account_type === 'CUSTOMER';
  const profile = retail ? await customerProfile(user.id) : await studentProfile(user.id);
  const s = await getSettings();
  const open = await db.all(`SELECT ${MY_ORDER_COLS} FROM orders WHERE student_id = ? AND status IN ('RECEIVED','WASHING','READY') ORDER BY id DESC`, [user.id]);
  const due = (await db.get<{ amount: number }>(`SELECT COALESCE(SUM(amount),0) AS amount FROM orders WHERE student_id = ? AND payment_status = 'DUE' AND status != 'CANCELLED'`, [user.id]))!.amount;
  const unread = (await db.get<{ c: number }>('SELECT COUNT(*) AS c FROM notifications WHERE user_id = ? AND read_at IS NULL', [user.id]))!.c;
  const openComplaints = (await db.get<{ c: number }>(`SELECT COUNT(*) AS c FROM complaints WHERE student_id = ? AND status != 'RESOLVED'`, [user.id]))!.c;
  const announcements = (await announcementsFor('hostel_id' in profile ? Number(profile.hostel_id) : null)).slice(0, 3);
  const services = await listServices();
  const orders = (open as Record<string,unknown>[]).map(withSlipKey);
  const shared = {
    profile, open: retail ? orders.map(customerOrder) : orders, server_time:Date.now(), due, unread,
    open_complaints:openComplaints, announcements, pending:await pendingFor(user.id),
  };
  const info = {counter_hours:s.counter_hours,upi_id:s.upi_id,upi_name:s.upi_name,pay_before_pickup:s.pay_before_pickup,
    express_enabled:s.express_enabled,express_fee:s.express_fee,has_upi_qr:!!s.upi_qr_file,
    dropoff_from:s.dropoff_from,dropoff_to:s.dropoff_to,pickup_from:s.pickup_from,pickup_to:s.pickup_to};
  if (retail) {
    type PublicPrice = { id:number; name:string; unit:'KG'|'PIECE'; rate:number; garment_rates?:{name:string;rate:number}[] };
    const prices = services.map(({ id, name, unit, rate, garment_rates }: PublicPrice) => ({ id, name, unit, rate, garment_rates }));
    return res.json({ ...shared, workspace_name:currentWorkspace().name, info, services:prices });
  }
  const student = profile as Awaited<ReturnType<typeof studentProfile>>;
  const [office, offices] = await Promise.all([laundryForHostel(student.hostel_id), laundryOffices()]);
  res.json({...shared,services,laundry_office:office ?? null,laundry_offices_enabled:offices.length > 0,plan:planStatus({kind:String(student.kind),valid_until:student.valid_until as string|null,valid_from:student.valid_from as string|null}),
    usage:await monthUsage(user.id),info:{...info,max_kg_per_order:s.max_kg_per_order, monthly_kg_limit:s.monthly_kg_limit,
    monthly_order_limit:s.monthly_order_limit,allow_paid_extra:s.allow_paid_extra,extra_rate_per_kg:s.extra_rate_per_kg}});
}));

/**
 * Codes the counter is waiting for: the app shows a pop-up with what the student confirms and a code
 * that changes every 30 seconds (made on the phone from `key`). Polled often while the app is open.
 */
async function pendingFor(studentId: number) {
  const at = nowIso();
  const rows = await db.all<ConfirmRequest & { staff_name: string }>(`SELECT r.*, u.name AS staff_name FROM confirm_requests r JOIN orders o ON o.id = r.order_id
    JOIN users u ON u.id = r.staff_id WHERE o.student_id = ? AND r.status = 'WAITING' AND r.expires_at > ? ORDER BY r.created_at`, [studentId, at]);
  const requests = [];
  for (const r of rows.slice(0, 4)) {
    const o = await orderForSign(r.order_id);
    const due = await db.get<{ amount: number; payment_status: string }>('SELECT amount, payment_status FROM orders WHERE id = ?', [r.order_id]);
    requests.push({
      order_id: r.order_id, kind: r.kind, order_no: o.order_no, tag_no: o.basket_cards ?? o.tag_no, staff_name: r.staff_name, created_at: r.created_at,
      statement: statementFor(r.kind, o, at, r.returned_count ?? undefined, r.note ?? ''),
      key: requestKey(r), step_seconds: CODE_STEP_SECONDS, pay_method: r.pay_method,
      amount: r.kind === 'PICKUP' && due?.payment_status === 'DUE' ? due.amount : 0,
      seconds_left: Math.max(0, Math.round((Date.parse(r.expires_at) - Date.now()) / 1000)),
    });
  }
  return { requests };
}

router.get('/me/pending', handle(async (req, res) => res.json(await pendingFor(me(req).id))));

const origin = (req: Request): Origin => ({ ip: req.ip, userAgent: req.get('user-agent') });

/** "Something is wrong" on the code pop-up: the counter sees it at once, and the office gets a complaint. */
router.post('/me/orders/:id/dispute', handle(async (req, res) => {
  const user = me(req);
  const id = parse(zId, req.params.id);
  const b = parse(z.object({ kind: z.enum(['DROPOFF', 'PICKUP']), reason: z.string().trim().min(3, 'Say what is wrong (a few words).').max(300) }), req.body);
  await db.tx(async () => {
    await db.lockRow('orders', id);
    const o = await orderForSign(id);
    if (o.student_id !== user.id) throw new HttpError(404, 'Order not found.');
    const r = await getRequest(id, b.kind);
    if (!r || r.status !== 'WAITING' || r.expires_at <= nowIso()) throw new HttpError(409, 'The counter is not waiting for you on this order any more.');
    const at = nowIso();
    await db.run(`UPDATE confirm_requests SET status = 'DISPUTED', reason = ? WHERE workspace_id = ${workspaceId()} AND (order_id = ? AND kind = ?)`, [b.reason, id, b.kind]);
    await recordSignoff({ o, kind: b.kind, proof: { method: 'PHONE', dispute: b.reason }, staffId: r.staff_id, at,
      statement: statementFor(b.kind, o, at, r.returned_count ?? undefined, r.note ?? ''), origin: origin(req), returned: r.returned_count ?? undefined });
    await disputeComplaint(o, b.kind, b.reason, at);
  });
  res.json({ ok: true, pending: await pendingFor(user.id) });
}));

router.get('/me/orders', handle(async (req, res) => {
  const user = me(req);
  const q = parse(z.object({ limit: z.coerce.number().int().min(1).max(100).default(30), offset: z.coerce.number().int().min(0).default(0) }), req.query);
  const rows = await db.all(`SELECT ${MY_ORDER_COLS} FROM orders WHERE student_id = ? ORDER BY id DESC LIMIT ? OFFSET ?`, [user.id, q.limit, q.offset]);
  const total = (await db.get<{ c: number }>('SELECT COUNT(*) AS c FROM orders WHERE student_id = ?', [user.id]))!.c;
  const orders = (rows as Record<string, unknown>[]).map(withSlipKey);
  res.json({rows:user.account_type==='CUSTOMER' ? orders.map(customerOrder) : orders,total});
}));

router.get('/me/orders/:id', handle(async (req, res) => {
  const user = me(req);
  const id = parse(zId, req.params.id);
  const d = await orderDetail(id, { includeQr: true });
  if (d.student_id !== user.id) throw new HttpError(404, 'Order not found.');   // 404, not 403: don't confirm other students' orders exist
  res.json({ ...(user.account_type==='CUSTOMER' ? customerOrder(withSlipKey(d)) : withSlipKey(d)), server_time: Date.now() });
}));

router.patch('/me/profile', handle(async (req, res) => {
  const user = me(req);
  if(user.account_type === 'CUSTOMER') {
    const b=parse(z.object({name:zText(2,80),address:zText(3,300)}).strict(),req.body);
    await db.tx(async()=>{
      await db.run("UPDATE users SET name=? WHERE workspace_id=? AND id=? AND account_type='CUSTOMER'", [b.name,workspaceId(),user.id]);
      await db.run('UPDATE customers SET address=? WHERE workspace_id=? AND user_id=?',[b.address,workspaceId(),user.id]);
      await logActivity(user.id,'CUSTOMER_PROFILE_UPDATED','customer',user.id);
    });
    return res.json(await customerProfile(user.id));
  }
  await db.tx(async () => {
    // Lock the student's row so the status read below can't change (e.g. an approval) before the update lands.
    await db.lockRow('users', user.id);
    const current = await studentProfile(user.id);
    const canEditIdentity = current.status === 'PENDING' || current.status === 'REJECTED';
    const b = parse(z.object({
      mobile: zMobile,
      hostelId: z.coerce.number().int().positive('Choose your hostel'),
      roomNo: zRoom,
      name: zText(2, 80).optional(),
      idCardNo: zIdCard.optional(),
    }), req.body);
    if (!(await db.get('SELECT 1 FROM hostels WHERE id = ? AND active = 1', [b.hostelId]))) throw new HttpError(400, 'Choose your hostel.');
    if (canEditIdentity && b.idCardNo && b.idCardNo !== current.id_card_no) {
      if (await db.get('SELECT 1 FROM users WHERE login_id = ? AND id != ?', [b.idCardNo, user.id])) throw new HttpError(409, 'That ID card no. is already registered.');
      await db.run(`UPDATE users SET login_id = ? WHERE id IN (SELECT id FROM users) AND (id = ?)`, [b.idCardNo, user.id]);
      await db.run(`UPDATE students SET id_card_no = ? WHERE workspace_id = ${workspaceId()} AND (user_id = ?)`, [b.idCardNo, user.id]);
    }
    await db.run(`UPDATE users SET mobile = ?, name = COALESCE(?, name) WHERE id IN (SELECT id FROM users) AND (id = ?)`, [b.mobile, canEditIdentity ? b.name ?? null : null, user.id]);
    const roomChanged = b.hostelId !== Number(current.hostel_id) || b.roomNo !== current.room_no;
    if (canEditIdentity) {
      // Not approved yet: the whole registration is checked by staff anyway, so change it directly.
      await db.run(`UPDATE students SET hostel_id = ?, room_no = ?, status = CASE WHEN status = 'REJECTED' THEN 'PENDING' ELSE status END WHERE workspace_id = ${workspaceId()} AND (user_id = ?)`, [b.hostelId, b.roomNo, user.id]);
    } else if (roomChanged) {
      // Approved students: a new hostel/room waits for staff to check it before it replaces the old one.
      await db.run(`UPDATE students SET pending_hostel_id = ?, pending_room_no = ?, change_requested_at = ? WHERE workspace_id = ${workspaceId()} AND (user_id = ?)`, [b.hostelId, b.roomNo, nowIso(), user.id]);
    } else if (current.pending_hostel_id) {
      // Back to the room already on file: withdraw the waiting change.
      await db.run(`UPDATE students SET pending_hostel_id = NULL, pending_room_no = NULL, change_requested_at = NULL WHERE workspace_id = ${workspaceId()} AND (user_id = ?)`, [user.id]);
    }
    await logActivity(user.id, current.status === 'REJECTED' ? 'STUDENT_RESUBMITTED' : !canEditIdentity && roomChanged ? 'ROOM_CHANGE_REQUESTED' : 'PROFILE_UPDATED', 'student', current.id_card_no, `room ${b.roomNo}, ${b.mobile}`);
  });
  res.json(await studentProfile(user.id));
}));

router.get('/me/complaints', handle(async (req, res) => {
  const user = me(req);
  const list = await listComplaints({ studentId: user.id });
  const rows: Awaited<ReturnType<typeof complaintDetail>>[] = [];
  for (const c of list) rows.push(await complaintDetail((c as { id: number }).id));
  res.json({ rows, categories: COMPLAINT_CATEGORIES });
}));

/** Only approved students can raise complaints (and upload photos); checked before the upload is read. */
const activeOnly = (req: Request, _res: Response, next: NextFunction) =>
  ((req as AuthedRequest).user?.account_type === 'CUSTOMER' || (req as AuthedRequest).user?.student_status === 'ACTIVE') ? next() : next(new HttpError(403, 'Your account must be approved first.'));

router.post('/me/complaints', activeOnly, photoUpload.single('photo'), handle(async (req, res) => {
  const user = me(req);
  const b = parse(z.object({
    orderId: z.union([z.literal(''), z.coerce.number().int().positive()]).optional(),
    category: z.enum(COMPLAINT_CATEGORIES, { error: 'Choose what went wrong' }),
    description: zText(5, 1000),
  }), req.body);
  const orderId = b.orderId ? Number(b.orderId) : null;
  const id = await db.tx(async () => {
    // One complaint at a time per student, so two quick submissions can't both slip past the open limit.
    await db.lockRow('users', user.id);
    if (orderId) {
      const o = await db.get<{ student_id: number }>('SELECT student_id FROM orders WHERE id = ?', [orderId]);
      if (!o || o.student_id !== user.id) throw new HttpError(400, 'Choose one of your own orders.');
    }
    const open = (await db.get<{ c: number }>(`SELECT COUNT(*) AS c FROM complaints WHERE student_id = ? AND status != 'RESOLVED'`, [user.id]))!.c;
    if (open >= 5) throw new HttpError(429, 'You already have 5 open complaints. Wait for them to be resolved first.');
    // Saved only once the complaint is accepted, and inside the transaction so a failed insert leaves no stray photo.
    const photo = req.file ? await savePhoto(req.file) : null;
    const at = nowIso();
    const newId = await insertId(`INSERT INTO complaints (workspace_id, student_id, order_id, category, description, photo, created_at, updated_at) VALUES (${workspaceId()}, ?,?,?,?,?,?,?)`,
      [user.id, orderId, b.category, b.description, photo, at, at]);
    await db.run(`INSERT INTO complaint_updates (workspace_id, complaint_id, by_user, status, message, at) VALUES (${workspaceId()}, ?,?,?,?,?)`, [newId, user.id, 'OPEN', null, at]);
    await logActivity(user.id, 'COMPLAINT_RAISED', 'complaint', newId, b.category);
    return newId;
  });
  res.status(201).json(await complaintDetail(id));
}));

/* ------------------------------------------------------------------ photo */

/**
 * The student's own photo. They can add it until staff approve the account (staff compare it with the
 * face at the counter); after that only staff can change it, so an approved account can't swap faces.
 */
router.post('/me/photo', photoUpload.single('photo'), handle(async (req, res) => {
  const user = me(req);
  if (!req.file) throw new HttpError(400, 'Choose a photo.');
  const retail = user.account_type==='CUSTOMER';
  const profile = () => retail ? customerProfile(user.id) : studentProfile(user.id);
  await db.tx(async () => {
    await db.lockRow('users',user.id);
    const p=await profile();
    if (!retail && p.status === 'ACTIVE' && p.photo) throw new HttpError(403, 'Your photo is locked after approval. Ask at the counter to change it.');
    if (p.status === 'SUSPENDED') throw new HttpError(403, 'Your account is on hold.');
    const name = await savePhoto(req.file!);
    await db.run('UPDATE users SET photo=? WHERE workspace_id=? AND id=?',[name,workspaceId(),user.id]);
    if(p.photo) await db.run('DELETE FROM files WHERE workspace_id=? AND name=?',[workspaceId(),p.photo]);
    await logActivity(user.id, 'PHOTO_ADDED',retail?'customer':'student','id_card_no' in p ? p.id_card_no : user.id);
  });
  res.json(await profile());
}));

/**
 * A student without an email on file adds one. It is saved only after they type the code sent to it,
 * so a typo can't lock them out and nobody can point the codes at someone else's inbox.
 */
router.put('/me/email', handle(async (req, res) => {
  const user = me(req);
  const b = parse(z.object({ email: z.string().trim().toLowerCase().max(120).email('Enter your university email address') }), req.body);
  const p = await studentProfile(user.id);
  if (p.email) throw new HttpError(403, 'To change your email, ask at the counter.');
  await checkStudentEmail(b.email);
  if (await db.get('SELECT 1 AS ok FROM students WHERE lower(email) = ? AND user_id != ?', [b.email, user.id])) throw new HttpError(409, 'This email is already used by another account.');
  const tv = (await db.get<{ token_version: number }>('SELECT token_version FROM users WHERE id = ?', [user.id]))!.token_version;
  res.status(202).json(await startChallenge('EMAIL', b.email, user.id, { email: b.email, v: tv }));
}));
