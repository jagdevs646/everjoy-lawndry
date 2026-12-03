import { db } from './db.js';

/** Walk-ins created by older campus clients during the workspace rollout. Keep the
 * original user/signoff rows so the signed audit fingerprint still verifies. */
async function moveLegacyGuests() {
  const retail = (await db.get<{id:number}>("SELECT id FROM workspaces WHERE kind='RETAIL' ORDER BY id LIMIT 1"))!.id;
  const guests = await db.all<{id:number;mobile:string;card:string;workspace_id:number}>(`SELECT u.id,u.mobile,s.id_card_no AS card,u.workspace_id
    FROM users u JOIN students s ON s.user_id=u.id WHERE s.kind='WALKIN' AND u.account_type='MEMBER' ORDER BY u.id`);
  for (const guest of guests) {
    const existing = await db.get<{user_id:number}>('SELECT user_id FROM customers WHERE workspace_id=? AND mobile=?',[retail,guest.mobile]);
    const owner = existing?.user_id ?? guest.id;
    if (!existing) await db.run('INSERT INTO customers(user_id,workspace_id,mobile) VALUES (?,?,?)',[owner,retail,guest.mobile]);
    // Move by order before assigning a different canonical customer. Historical payment,
    // timestamps, basket numbers and evidence remain untouched.
    const inOrders = 'order_id IN (SELECT id FROM orders WHERE student_id=?)';
    for (const table of ['order_events','order_signoffs','confirm_requests','handover_requests']) {
      await db.run('UPDATE '+table+' SET workspace_id=? WHERE '+inOrders,[retail,guest.id]);
    }
    await db.run(`UPDATE files SET workspace_id=? WHERE name IN (SELECT photo FROM complaints WHERE student_id=? UNION
      SELECT signature FROM order_signoffs WHERE student_id=? UNION SELECT photo FROM users WHERE id=?)`,[retail,guest.id,guest.id,guest.id]);
    await db.run('UPDATE complaint_updates SET workspace_id=? WHERE complaint_id IN (SELECT id FROM complaints WHERE student_id=?)',[retail,guest.id]);
    await db.run('UPDATE complaints SET workspace_id=?,student_id=? WHERE student_id=?',[retail,owner,guest.id]);
    await db.run('UPDATE notifications SET workspace_id=?,user_id=? WHERE user_id=?',[retail,owner,guest.id]);
    await db.run(`UPDATE activity SET workspace_id=? WHERE workspace_id=? AND ((entity='order' AND entity_id IN
      (SELECT order_no FROM orders WHERE student_id=? UNION SELECT CAST(id AS TEXT) FROM orders WHERE student_id=?)) OR (entity='student' AND entity_id=?))`,
      [retail,guest.workspace_id,guest.id,guest.id,guest.card]);
    await db.run(`UPDATE orders SET workspace_id=?,student_id=?,customer_type='NON_STUDENT',service_id=(
      SELECT dst.id FROM services src JOIN services dst ON lower(dst.name)=lower(src.name) AND dst.workspace_id=? WHERE src.id=orders.service_id)
      WHERE student_id=?`,[retail,owner,retail,guest.id]);
    await db.run("UPDATE users SET workspace_id=?,account_type='GUEST',active=0,login_id=NULL WHERE id=?",[retail,guest.id]);
    // Multiple campuses could have issued the same pseudo-card. Keep these archived
    // records in their original namespaces. Actual customers are separately keyed by mobile.
  }
}

export async function migrateInvoices() {
  if (await db.get("SELECT name FROM schema_versions WHERE name='retail-invoices-v1'")) return;
  await db.tx(async () => {
    if (db.dialect==='postgres') await db.run('LOCK TABLE schema_versions IN EXCLUSIVE MODE');
    if (await db.get("SELECT name FROM schema_versions WHERE name='retail-invoices-v1'")) return;
    await db.run("ALTER TABLE services ADD COLUMN garment_rates TEXT NOT NULL DEFAULT '[]'");
    for (const key of ['subtotal','express_fee','gst_rate','gst_amount']) await db.run('ALTER TABLE orders ADD COLUMN '+key+' DOUBLE PRECISION');
    await db.run(`CREATE TABLE invoice_items (
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id), order_id INTEGER NOT NULL REFERENCES orders(id), line_no INTEGER NOT NULL,
      service_id INTEGER NOT NULL REFERENCES services(id), service_name TEXT NOT NULL, garment TEXT NOT NULL, unit TEXT NOT NULL,
      rate DOUBLE PRECISION NOT NULL, weight_kg DOUBLE PRECISION NOT NULL, clothes_count INTEGER NOT NULL, amount DOUBLE PRECISION NOT NULL,
      within_kg DOUBLE PRECISION NOT NULL DEFAULT 0, extra_kg DOUBLE PRECISION NOT NULL DEFAULT 0, PRIMARY KEY(order_id,line_no))`);
    await db.run('CREATE INDEX idx_invoice_workspace ON invoice_items(workspace_id,order_id)');
    await moveLegacyGuests();
    await db.run("INSERT INTO schema_versions(name) VALUES ('retail-invoices-v1')");
  });
}

export async function migrateInvoiceCards() {
  if (await db.get("SELECT name FROM schema_versions WHERE name='invoice-cards-v1'")) return;
  await db.tx(async () => {
    if (db.dialect === 'postgres') await db.run('LOCK TABLE schema_versions IN EXCLUSIVE MODE');
    if (await db.get("SELECT name FROM schema_versions WHERE name='invoice-cards-v1'")) return;
    await db.run('ALTER TABLE invoice_items ADD COLUMN tag_no TEXT');
    await db.run('ALTER TABLE invoice_items ADD COLUMN tag_key TEXT');
    await db.run('CREATE INDEX idx_invoice_basket_card ON invoice_items(workspace_id, tag_key) WHERE tag_key IS NOT NULL');
    await db.run("INSERT INTO schema_versions(name) VALUES ('invoice-cards-v1')");
  });
}
