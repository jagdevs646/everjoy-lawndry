import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../server/app.js';
import { db, insertId } from '../server/db.js';
import { outbox } from '../server/mail.js';
import { nowIso } from '../server/util.js';

const app = (await createApp()).listen(0, '127.0.0.1');
await new Promise<void>(resolve => app.once('listening', resolve));
afterAll(async () => {
  await new Promise<void>((resolve, reject) => app.close(error => error ? reject(error) : resolve()));
  await db.close();
});

type Agent = ReturnType<typeof request.agent>;
const prefix = '/api';
const headers = { 'x-ej': '1' };
const retail = { ...headers, 'x-ej-workspace': '2' };
let admin: Agent;
let adminId: number;
const account = (mobile: string) => ({
  mobile, name: 'Retail account', address: '35 Garden Road', email: mobile + '@mail.test', password: 'retail-pass-26',
});
const codeFor = (email: string) => {
  const mail = [...outbox].reverse().find(item => item.to === email);
  expect(mail).toBeTruthy();
  return /\d{6}/.exec(mail!.subject)![0];
};
const signup = (browser: Agent, input: ReturnType<typeof account> & { claimCode?: string }) =>
  browser.post(prefix + '/auth/customer-signup').set(headers).send(input);
const otp = (browser: Agent, challenge: string, code: string, newPassword?: string) =>
  browser.post(prefix + '/auth/otp').set(headers).send({ challenge, code, newPassword });
const login = (browser: Agent, loginId: string, password: string) =>
  browser.post(prefix + '/auth/login').set(headers).send({ loginId, password });

async function setEmailCodes(on: boolean) {
  await admin.put(prefix + '/admin/settings').set(retail).send({ student_email_otp: on }).expect(200);
}

async function guestOrder(mobile: string) {
  const at = nowIso();
  const guest = await insertId(`INSERT INTO users(workspace_id,role,account_type,login_id,name,mobile,password_hash,active,created_at)
    VALUES (2,'STUDENT','GUEST',NULL,'Guest',?,'',0,?)`, [mobile, at]);
  await db.run('INSERT INTO customers (workspace_id,user_id,mobile,address) VALUES (2,?,?,?)', [guest, mobile, '15 Market Street']);
  const order = await insertId(`INSERT INTO orders (workspace_id,student_id,customer_type,order_no,order_key,
    hostel_name,room_no,weight_kg,clothes_count,amount,payment_status,qr_token,received_by,received_at,day_key,month_key,expected_at,updated_at)
    VALUES (2,?,'NON_STUDENT',?,?,'','',2,6,90,'DUE',?,?,?,?,?,?,?)`,
  [guest, 'R-' + guest, 'R' + guest, 'fixture-slip-' + mobile, adminId, at, at.slice(0, 10), at.slice(0, 7), at, at]);
  return { guest, order };
}

beforeAll(async () => {
  admin = request.agent(app);
  const signedIn = await login(admin, 'ADMIN', 'Everjoy@123').expect(200);
  adminId = signedIn.body.user.id;
  await admin.post(prefix + '/auth/password').set(headers)
    .send({ current: 'Everjoy@123', next: 'customer-test-admin' }).expect(200);
});

describe('registered retail accounts', () => {
  it('allows password registration by default in production when email delivery is unavailable', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('BREVO_API_KEY', '');
    vi.stubEnv('MAIL_FROM', '');
    try {
      const browser = request.agent(app);
      const created = await signup(browser, account('9876120099')).expect(201);
      expect(created.body.user.account_type).toBe('CUSTOMER');
      const existing = await guestOrder('9876120098');
      const attempt = await signup(request.agent(app), account('9876120098')).expect(409);
      expect(attempt.body.details.code).toBe('CUSTOMER_CLAIM_REQUIRED');
      const record = await db.get('SELECT account_type FROM users WHERE id=?', [existing.guest]);
      expect(record?.account_type).toBe('GUEST');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('verifies the email, keeps customer home scoped and supports password login and reset', async () => {
    const data = account('9876120001');
    const browser = request.agent(app);
    const started = await signup(browser, data).expect(202);
    expect(started.body.purpose).toBe('CUSTOMER_SIGNUP');
    await browser.get(prefix + '/me/home').expect(401);
    const code = codeFor(data.email);
    await otp(browser, started.body.challenge, code === '000000' ? '111111' : '000000').expect(400);
    const created = await otp(browser, started.body.challenge, code).expect(201);
    expect(created.body.user).toMatchObject({ account_type: 'CUSTOMER', workspace_id: 2, login_id: data.mobile });
    expect(created.body.user.complete_profile).toBeUndefined();
    expect((await browser.get(prefix + '/auth/me').expect(200)).body.profile.email_verified_at).toBeTruthy();
    const { body: home } = await browser.get(prefix + '/me/home').expect(200);
    expect(home.profile).toMatchObject({ address: data.address, mobile: data.mobile });
    expect(home.profile).not.toHaveProperty('hostel_id');
    expect(home).not.toHaveProperty('usage');
    expect(home).not.toHaveProperty('plan');
    expect(home.info).not.toHaveProperty('monthly_order_limit');
    expect(home.services.length).toBeGreaterThan(0);
    await browser.get(prefix + '/me/home').set('x-ej-workspace', '1').expect(403);
    await browser.post(prefix + '/ops/retail/orders').set(retail).send({}).expect(403);
    await admin.post(prefix + '/admin/announcements').set(retail)
      .send({ title: 'Retail notice', body: 'Open later on Sunday', notify: true }).expect(201);
    expect((await browser.get(prefix + '/announcements')).body.rows).toEqual(expect.arrayContaining([expect.objectContaining({ title: 'Retail notice' })]));
    expect((await browser.get(prefix + '/notifications')).body.rows).toEqual(expect.arrayContaining([expect.objectContaining({ title: expect.stringContaining('Retail notice') })]));

    const old = request.agent(app);
    const update = await old.post(prefix + '/auth/login').set({ ...headers, 'x-ej-client': 'app' })
      .send({ loginId: data.mobile, password: data.password }).expect(426);
    expect(update.body.details.code).toBe('UPDATE_APP');
    const other = request.agent(app);
    const pending = await login(other, '+91 98761 20001', data.password).expect(200);
    expect(pending.body.purpose).toBe('LOGIN');
    await otp(other, pending.body.challenge, codeFor(data.email)).expect(200);
    const reset = await other.post(prefix + '/auth/forgot').set(headers).send({ loginId: data.mobile }).expect(200);
    const resetCode = codeFor(data.email);
    await otp(other, reset.body.challenge, resetCode, 'new-retail-pass-27').expect(200);
    await browser.get(prefix + '/me/home').expect(401);
    await login(request.agent(app), data.mobile, data.password).expect(401);
    const confirmed = await login(request.agent(app), data.mobile, 'new-retail-pass-27').expect(200);
    expect(confirmed.body.purpose).toBe('LOGIN');
  });

  it('preserves past orders only for the person with the current staff claim', async () => {
    await setEmailCodes(false);
    const data = account('9876120002');
    const { guest, order } = await guestOrder(data.mobile);
    const stranger = request.agent(app);
    const refused = await signup(stranger, data).expect(409);
    expect(refused.body.details.code).toBe('CUSTOMER_CLAIM_REQUIRED');
    expect(JSON.stringify(refused.body)).not.toContain('15 Market Street');
    await admin.post(prefix + '/ops/customers/' + guest + '/claim-code').set(headers).expect(403);
    const issue = async () => (await admin.post(prefix + '/ops/customers/' + guest + '/claim-code').set(retail).expect(200)).body.code;
    const old = await issue();
    const current = await issue();
    await signup(stranger, { ...data, claimCode: old }).expect(409);
    const browser = request.agent(app);
    const created = await signup(browser, { ...data, claimCode: current }).expect(201);
    expect(created.body.user.id).toBe(guest);
    const { body: home } = await browser.get(prefix + '/me/home').expect(200);
    expect(home.open).toHaveLength(1);
    expect(home.open[0]).toMatchObject({ id: order, amount: 90, payment_status: 'DUE' });
    expect(home.open[0].qr_key).toBeTruthy();
    expect(home.open[0]).not.toHaveProperty('qr_token');
    expect(home.open[0]).not.toHaveProperty('id_card_no');
    expect(home.due).toBe(90);
    await signup(stranger, { ...data, claimCode: current }).expect(409);
    await admin.post(prefix + '/ops/customers/' + guest + '/claim-code').set(retail).expect(404);
    const patched = await browser.patch(prefix + '/me/profile').set(headers).send({ name: 'On file', address: '7 Blanket Lane' }).expect(200);
    expect(patched.body.address).toBe('7 Blanket Lane');
    await browser.patch(prefix + '/me/profile').set(headers).send({ name: 'On file', address: '7 Blanket Lane', mobile: '9876122233' }).expect(400);
    const other = request.agent(app);
    await signup(other, account('9876120003')).expect(201);
    expect((await other.get(prefix + '/me/orders').expect(200)).body.rows).toEqual([]);
    await other.get(prefix + '/me/orders/' + order).expect(404);
    const complaint = await browser.post(prefix + '/me/complaints').set(headers)
      .send({ orderId: order, category: 'Wrong count', description: 'A towel was missing.' }).expect(201);
    expect(complaint.body.order_id).toBe(order);
    expect((await other.get(prefix + '/me/complaints').expect(200)).body.rows).toEqual([]);
  });

  it('rejects an email confirmation when the guest claim changes or another account consumes it', async () => {
    await setEmailCodes(true);
    const data = account('9876120004');
    const { guest } = await guestOrder(data.mobile);
    const issue = async () => (await admin.post(prefix + '/ops/customers/' + guest + '/claim-code').set(retail).expect(200)).body.code;
    const old = await issue();
    const browser = request.agent(app);
    const pending = await signup(browser, { ...data, claimCode: old }).expect(202);
    const staleEmailCode = codeFor(data.email);
    const current = await issue();
    await otp(browser, pending.body.challenge, staleEmailCode).expect(409);
    const first = await signup(browser, { ...data, claimCode: current }).expect(202);
    const codeFirst = codeFor(data.email);
    const second = await signup(request.agent(app), { ...data, claimCode: current }).expect(202);
    const codeSecond = codeFor(data.email);
    const results = await Promise.all([
      otp(request.agent(app), first.body.challenge, codeFirst),
      otp(request.agent(app), second.body.challenge, codeSecond),
    ]);
    expect(results.map(result => result.status).sort()).toEqual([201, 409]);
    expect(results.find(result => result.status === 201)?.body.user.id).toBe(guest);
    const guestRow = await db.get('SELECT claim_hash,claim_expires_at FROM customers WHERE user_id=?', [guest]);
    expect(guestRow).toEqual({ claim_hash:null, claim_expires_at:null });
  });
});
