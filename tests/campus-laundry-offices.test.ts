import request from 'supertest';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createApp } from '../server/app.js';
import { db } from '../server/db.js';

const app = await createApp({ demo: true });
afterAll(() => db.close());

const admin = request.agent(app);
const staff = request.agent(app);
const student = request.agent(app);
const post = (agent: typeof admin, url: string, body: object) => agent.post('/api' + url).set('x-ej', '1').send(body);
const lookup = (code: string, laundryOfficeId?: number) => staff.get('/api/ops/students/lookup').query({ code, laundryOfficeId });
const saveOffice = (id: number, body: object) => admin.put('/api/admin/laundry-offices/' + id).set('x-ej', '1').send(body);

let hostel: number;
let otherHostel: number;
let studentId: number;
let serviceId: number;
let north: number;
let south: number;

beforeAll(async () => {
  for (const [agent, loginId] of [[admin, 'ADMIN'], [staff, 'STAFF1'], [student, 'EJ2026006']] as const) {
    const result = await post(agent, '/auth/login', { loginId, password: 'Everjoy@123' }).expect(200);
    if (loginId === 'EJ2026006') studentId = result.body.user.id;
  }
  const profile = await db.get<{ hostel_id: number }>('SELECT hostel_id FROM students WHERE user_id=?', [studentId]);
  const other = await db.get<{ id: number }>("SELECT id FROM hostels WHERE workspace_id=1 AND name='Girls Hostel 1'");
  const wash = await db.get<{ id: number }>("SELECT id FROM services WHERE workspace_id=1 AND name='Wash & fold'");
  hostel = profile!.hostel_id;
  otherHostel = other!.id;
  serviceId = wash!.id;
  await admin.put('/api/admin/settings').set('x-ej', '1').send({
    card_required: false, sign_dropoff: false, sign_pickup: false, max_active_orders: 0, gst_rate: 0,
  }).expect(200);
});

it('routes drop-offs by approved hostel and saves the intake office with each order', async () => {
  const office = (name: string, location: string, hostelIds: number[]) => ({ name, location, hostelIds });
  const line = { serviceId, weightKg: 1, clothesCount: 2 };
  const invoice = { studentId, items: [line] };
  const legacy = { studentId, ...line };

  await lookup('EJS:EJ2026006').expect(200);
  const old = await post(staff, '/ops/orders', { ...legacy, requestId: 'before-office-1' }).expect(201);
  expect(old.body.laundry_office_id).toBeNull();

  north = (await post(admin, '/admin/laundry-offices', office('North Laundry', 'Library entrance', [otherHostel])).expect(201)).body.id;
  expect((await lookup('EJS:EJ2026006').expect(409)).body.details.code).toBe('NO_LAUNDRY_OFFICE');

  south = (await post(admin, '/admin/laundry-offices', office('South Laundry', 'Block B, ground floor', [hostel])).expect(201)).body.id;
  expect((await lookup('EJS:EJ2026006').expect(409)).body.details.code).toBe('CHOOSE_LAUNDRY_OFFICE');
  expect((await lookup('EJS:EJ2026006', north).expect(409)).body.details).toMatchObject({
    code: 'WRONG_LAUNDRY_OFFICE', laundry_office: { id: south, name: 'South Laundry', location: 'Block B, ground floor' },
  });
  expect((await staff.get('/api/ops/students/' + studentId).query({ dropoff: 1, laundryOfficeId: north }).expect(409)).body.details.code)
    .toBe('WRONG_LAUNDRY_OFFICE');
  await staff.get('/api/ops/students/' + studentId).expect(200);
  await lookup('EJS:EJ2026006', south).expect(200);

  const legacyDenied = { ...legacy, laundryOfficeId: north, requestId: 'wrong-office-1' };
  await post(staff, '/ops/quote', legacyDenied).expect(409);
  await post(staff, '/ops/orders', legacyDenied).expect(409);
  await post(staff, '/ops/campus/quote', { ...invoice, laundryOfficeId: north }).expect(409);
  await post(staff, '/ops/campus/orders', { ...invoice, laundryOfficeId: north, requestId: 'wrong-office-2' }).expect(409);
  await post(staff, '/ops/campus/orders', { ...invoice, requestId: 'wrong-office-3' }).expect(409);
  expect(await db.get("SELECT id FROM orders WHERE request_id LIKE 'wrong-office-%'")).toBeUndefined();

  const intake = { ...invoice, laundryOfficeId: south, requestId: 'right-office-1' };
  await post(staff, '/ops/campus/quote', intake).expect(200);
  const order = (await post(staff, '/ops/campus/orders', intake).expect(201)).body;
  expect(order).toMatchObject({ laundry_office_id: south, laundry_office_name: 'South Laundry' });
  let home = (await student.get('/api/me/home').expect(200)).body;
  expect(home.laundry_office).toMatchObject({ id: south, location: 'Block B, ground floor' });

  await student.patch('/api/me/profile').set('x-ej', '1').send({
    mobile: '9876500006', hostelId: otherHostel, roomNo: 'C-12',
  }).expect(200);
  home = (await student.get('/api/me/home').expect(200)).body;
  expect(home.laundry_office.id).toBe(south);
  await post(staff, '/ops/students/' + studentId + '/room-change', { decision: 'APPROVE' }).expect(200);
  expect((await student.get('/api/me/home').expect(200)).body.laundry_office.id).toBe(north);
  await post(staff, '/ops/campus/orders', { ...intake, requestId: 'stale-office-1' }).expect(409);
  expect((await post(staff, '/ops/campus/orders', intake).expect(200)).body.id).toBe(order.id);
  expect((await student.get('/api/me/orders/' + order.id).expect(200)).body.laundry_office_name).toBe('South Laundry');
  expect((await staff.get('/api/ops/orders/' + old.body.id).expect(200)).body.laundry_office_id).toBeNull();
});

it('limits configuration to campus admins and requires explicit hostel transfers', async () => {
  const body = { name: 'South Laundry', location: 'New location', hostelIds: [hostel, otherHostel] };
  await post(staff, '/admin/laundry-offices', body).expect(403);
  await admin.get('/api/admin/laundry-offices').set('x-ej-workspace', '2').expect(403);
  await saveOffice(south, body).expect(409);
  await saveOffice(south, { ...body, moveHostelIds: [otherHostel] }).expect(200);
  const directory = (await admin.get('/api/admin/laundry-offices').expect(200)).body;
  expect(directory.hostels.find((h: { id: number }) => h.id === otherHostel).laundry_office_id).toBe(south);
  await lookup('EJS:EJ2026006', south).expect(200);
  expect((await admin.get('/api/admin/backup?scope=selected').expect(200)).body.tables.laundry_offices).toHaveLength(2);

  const campus = (await post(admin, '/admin/workspaces', { name: 'Other Campus', code: 'OTHER', hostels: ['Other dorm'] }).expect(201)).body.id;
  const dir = (await admin.get('/api/admin/laundry-offices').set('x-ej-workspace', String(campus)).expect(200)).body;
  expect(dir.rows).toEqual([]);
  await saveOffice(south, { ...body, hostelIds: [dir.hostels[0].id] }).expect(400);
  await admin.put('/api/admin/laundry-offices/' + south).set('x-ej', '1').set('x-ej-workspace', String(campus)).send({
    ...body, hostelIds: [dir.hostels[0].id],
  }).expect(404);
});
