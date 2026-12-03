const { _android, request } = require('playwright-core');
const assert = require('node:assert/strict');
const { existsSync } = require('node:fs');

const app = 'com.everjoy.lawndry';
const demo = { loginId: 'ADMIN', password: 'Everjoy@123' };
const mobile = '9876508173';

async function json(response, status = 200) {
  assert.equal(response.status(), status, await response.text());
  return response.json();
}

async function seed(backend) {
  await json(await backend.post('auth/login', { data: demo }));
  const { rows: workspaces } = await json(await backend.get('access/workspaces'));
  const retail = workspaces.find(row => row.kind === 'RETAIL');
  const campus = workspaces.find(row => row.kind === 'CAMPUS');
  assert.ok(retail && campus, 'Expected a campus and retail workspace');
  const { rows: staff } = await json(await backend.get('admin/staff'));
  const counter = staff.find(row => row.login_id === 'STAFF1');
  assert.ok(counter, 'Expected demo staff');
  await json(await backend.put('admin/staff/' + counter.id + '/access', { data: { workspaces: [campus.id, retail.id] } }));
  const retailHeaders = { 'x-ej-workspace': String(retail.id) };
  await json(await backend.put('admin/settings', { headers: retailHeaders, data: { gst_rate: 12.5, card_required: false } }));
  const { rows: catalog } = await json(await backend.get('admin/services', { headers: retailHeaders }));
  for (const [name, rate, garment_rates] of [
    ['Wash & fold', 30, []], ['Ironing only', 10, []], ['Dry cleaning', 80, [{ name: 'Coat', rate: 120 }]],
  ]) {
    const service = catalog.find(row => row.name === name);
    assert.ok(service, 'Missing demo service ' + name);
    await json(await backend.patch('admin/services/' + service.id, { headers: retailHeaders, data: { rate, garment_rates } }));
  }
  return retailHeaders;
}

async function openFreshApp(device) {
  const cleared = await device.shell('pm clear ' + app);
  assert.match(cleared.toString(), /Success/);
  await device.shell('am start -n ' + app + '/.MainActivity');
  const view = await device.webView({ pkg: app, timeout: 60_000 });
  const page = await view.page();
  page.setDefaultTimeout(20_000);
  return page;
}

async function verifyInvoice(device, backend, retailHeaders) {
  let page = await openFreshApp(device);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.locator('[autocomplete=username]').fill('STAFF1');
  await page.locator('input[type=password]').fill(demo.password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.getByRole('button', { name: /^Everjoy Customers/ }).click();
  await page.getByRole('button', { name: 'Unregistered customer', exact: true }).click();
  await page.getByLabel('Mobile', { exact: true }).fill(mobile);
  await page.getByLabel('Name', { exact: true }).fill('Android Counter Guest');
  await page.getByLabel('Address', { exact: true }).fill('12 Test Street');
  const lines = page.locator('fieldset.invoice-line');
  await lines.nth(0).getByLabel('Laundry service').selectOption({ label: 'Wash & fold' });
  await lines.nth(0).getByLabel('Weight (kg)').fill('2');
  await lines.nth(0).getByLabel('Number of clothes').fill('3');
  await page.getByRole('button', { name: 'Add another service' }).click();
  await lines.nth(1).getByLabel('Laundry service').selectOption({ label: 'Ironing only' });
  await lines.nth(1).getByLabel('Pieces').fill('2');
  assert.equal(await lines.nth(1).getByLabel('Weight (kg)').count(), 0);
  await page.getByRole('button', { name: 'Add another service' }).click();
  await lines.nth(2).getByLabel('Laundry service').selectOption({ label: 'Dry cleaning' });
  await lines.nth(2).getByLabel('Garment').selectOption({ label: 'Coat · ₹120' });
  await lines.nth(2).getByLabel('Pieces').fill('1');

  const invoice = page.getByRole('region', { name: 'Invoice' });
  await invoice.getByText('GST (12.5%)', { exact: true }).waitFor();
  assert.match(await invoice.innerText(), /Coat/);
  assert.match(await invoice.innerText(), /₹25/);
  assert.equal((await invoice.locator('.invoice-total dd').innerText()).trim(), '₹225');
  assert.equal(await page.getByRole('switch', { name: 'Payment received now' }).isChecked(), true);
  await page.getByRole('button', { name: 'Take order', exact: true }).click();
  const label = page.locator('.created-no');
  await label.waitFor();
  const orderNo = (await label.innerText()).trim();

  const list = await json(await backend.get('ops/orders', { headers: retailHeaders, params: { q: mobile } }));
  const row = list.rows.find(order => order.order_no === orderNo);
  assert.ok(row, 'Saved order should be searchable by mobile');
  assert.equal(row.customer_type, 'NON_STUDENT');
  assert.equal(row.payment_status, 'PAID');
  assert.equal(row.paid_method, 'CASH');
  assert.equal(Number(row.amount), 225);
  const detail = await json(await backend.get('ops/orders/' + row.id, { headers: retailHeaders }));
  assert.equal(detail.items?.length, 3);
  assert.equal(Number(detail.gst_amount), 25);
  assert.equal(detail.dropoff_ack, 'COUNTER');

  await page.getByRole('button', { name: 'Open this order', exact: true }).click();
  const orderSheet = page.getByRole('dialog');
  await orderSheet.getByRole('region', { name: 'Invoice' }).getByText('Total bill', { exact: true }).waitFor();
  await orderSheet.getByRole('button', { name: 'Ready', exact: true }).click();
  await orderSheet.getByRole('button', { name: 'Hand over to customer', exact: true }).click();
  await orderSheet.getByRole('button', { name: 'Hand over 6 pieces', exact: true }).click();
  await orderSheet.getByText('Handed over', { exact: true }).first().waitFor();
  const delivered = await json(await backend.get('ops/orders/' + row.id, { headers: retailHeaders }));
  assert.equal(delivered.status, 'DELIVERED');
  assert.equal(delivered.pickup_ack, 'COUNTER');
  assert.deepEqual(errors, []);
  console.log('Android WebView saved three services on one paid ₹225 retail invoice with ₹25 GST and confirmed guest pickup at the counter.');
  return { orderNo, customerId: row.student_id };
}

async function verifyCustomer(device, backend, retailHeaders, previous) {
  assert.ok(previous.customerId, 'Expected a customer on the saved invoice');
  await json(await backend.put('admin/settings', { headers: retailHeaders, data: { student_email_otp: false } }));
  const proof = await json(await backend.post('ops/customers/' + previous.customerId + '/claim-code', { headers: retailHeaders }));
  assert.ok(proof.code, 'Expected a customer claim code');

  let page = await openFreshApp(device);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.getByRole('link', { name: 'Not a student? Create a customer account' }).click();
  await page.getByLabel('Full name').fill('Android Counter Guest');
  await page.getByLabel('Mobile number').fill(mobile);
  await page.getByLabel('Email', { exact: true }).fill('native-demo-customer@example.test');
  await page.getByLabel('Address').fill('12 Test Street');
  const passwords = page.locator('input[autocomplete="new-password"]');
  await passwords.nth(1).waitFor();
  const heights = await passwords.evaluateAll(fields => fields.map(field => field.getBoundingClientRect().height));
  assert.equal(heights.length, 2);
  assert.equal(heights[0], heights[1]);
  console.log('Customer signup password heights in Android WebView:', heights);
  await passwords.nth(0).fill('device-customer-password');
  await passwords.nth(1).fill('device-customer-password');
  const save = page.getByRole('button', { name: 'Create account', exact: true });
  await save.click();
  const claimField = page.locator('input[autocomplete="one-time-code"]');
  await claimField.waitFor();
  await claimField.fill(proof.code);
  const activation = page.waitForResponse(r=>r.url().endsWith('/auth/customer-signup')&&r.request().method()==='POST');
  await save.click();
  const response = await activation;
  const result = await response.json().catch(()=>({}));
  console.log('Customer activation response',response.status(),result.error||result.user?.account_type||result.purpose);
  try {
    await page.locator('html[data-theme=customer] .st-home').waitFor();
  } catch (e) {
    console.log('Customer activation screen:',(await page.locator('body').innerText()).slice(0,900));
    throw e;
  }
  await device.shell('am force-stop ' + app);
  await device.shell('am start -n ' + app + '/.MainActivity');
  page = await (await device.webView({ pkg: app, timeout: 60_000 })).page();
  page.on('pageerror', error => errors.push(error.message));
  await page.locator('html[data-theme=customer] .st-home').waitFor();
  assert.equal(await page.getByText('Show my ID at the counter', { exact: true }).count(), 0);
  await page.getByRole('link', { name: 'My orders', exact: true }).click();
  await page.getByText(previous.orderNo, { exact: true }).first().waitFor();
  assert.deepEqual(errors, []);
  console.log('Android WebView required the counter claim code, opened the customer theme and retained the guest invoice in order history.');
}

async function run() {
  const [device] = await _android.devices({ omitDriverInstall: true });
  assert.ok(device, 'Android emulator is required');
  const backend = await request.newContext({
    baseURL: 'http://127.0.0.1:3344/api/',
    extraHTTPHeaders: { 'x-ej': '1' },
  });
  try {
    const retailHeaders = await seed(backend);
    const previous = await verifyInvoice(device, backend, retailHeaders);
    if (existsSync('server/customer-accounts.ts')) await verifyCustomer(device, backend, retailHeaders, previous);
  } finally {
    await backend.dispose();
    await device.close();
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
