import crypto from 'node:crypto';
import { db, insertId, logActivity } from './db.js';
import { HttpError, nowIso } from './util.js';
import { currentWorkspace, workspaceId } from './workspace-context.js';

export function requireRetail() {
  if (currentWorkspace().kind !== 'RETAIL') throw new HttpError(403, 'Choose the customers workspace.');
}

export function customerMobile(login: string) {
  if (!/^[+\d()\s-]+$/.test(login)) return null;
  const digits = login.replace(/\D/g, '').replace(/^(91|0)(?=\d{10}$)/, '');
  return /^[6-9]\d{9}$/.test(digits) ? digits : null;
}

const digest = (code: string) => crypto.createHash('sha256').update(code.trim().toUpperCase().replace(/[\s-]/g,'')).digest('hex');
const claimRequired = () => new HttpError(409, 'Ask the counter for a customer claim code to connect this mobile number.', { code:'CUSTOMER_CLAIM_REQUIRED' });
type GuestIdentity = { user_id:number; account_type:string; claim_hash:string|null; claim_expires_at:string|null };
const byMobile = (mobile:string) => db.get<GuestIdentity>(
  'SELECT c.user_id,u.account_type,c.claim_hash,c.claim_expires_at FROM customers c JOIN users u ON u.id=c.user_id WHERE c.mobile=?', [mobile]);

export async function customerClaim(mobile:string, code?:string) {
  const existing = await byMobile(mobile);
  if (!existing) return null;
  if (existing.account_type !== 'GUEST' || !code || !existing.claim_hash || !existing.claim_expires_at || existing.claim_expires_at <= nowIso()) throw claimRequired();
  const proof = digest(code);
  const stored = Buffer.from(existing.claim_hash, 'hex');
  const supplied = Buffer.from(proof, 'hex');
  if (stored.length !== supplied.length || !crypto.timingSafeEqual(supplied, stored)) throw claimRequired();
  return { id:existing.user_id, proof };
}

export async function issueCustomerClaim(id:number, actor:number) {
  requireRetail();
  return db.tx(async () => {
    await db.lockRow('users',id);
    const guest = await db.get("SELECT c.user_id FROM customers c JOIN users u ON u.id=c.user_id WHERE c.user_id=? AND u.account_type='GUEST'",[id]);
    if (!guest) throw new HttpError(404,'Unregistered customer not found.');
    const code = crypto.randomBytes(6).toString('hex').toUpperCase().match(/.{4}/g)!.join('-');
    const expires_at = new Date(Date.now()+24*3600000).toISOString();
    await db.run('UPDATE customers SET claim_hash=?,claim_expires_at=? WHERE workspace_id=? AND user_id=?',[digest(code),expires_at,workspaceId(),id]);
    await logActivity(actor,'CUSTOMER_CLAIM_ISSUED','customer',id);
    return {code,expires_at};
  });
}

export type CustomerRegistration = {
  name:string; mobile:string; email:string; address:string; passwordHash:string;
  claim: { id:number; proof:string } | null;
};
export async function registerCustomer(d:CustomerRegistration, verified:boolean) {
  requireRetail();
  try {
    return await db.tx(async () => {
      // Retail intake takes the same lock before looking up a mobile. Keep guest
      // lookups, proof redemption, and order confirmation in a consistent order.
      if (db.dialect === 'postgres') await db.run('SELECT id FROM workspaces WHERE id=? FOR NO KEY UPDATE', [workspaceId()]);
      const at = nowIso();
      let id: number;
      if (d.claim) {
        id=d.claim.id;
        await db.lockRow('users',id);
        // Recheck the exact grant after email verification. Reissue or redemption invalidates a pending signup.
        const used=await db.run(`UPDATE customers SET address=?,email=?,verified_at=?,claim_hash=NULL,claim_expires_at=NULL
          WHERE workspace_id=? AND user_id=? AND mobile=? AND claim_hash=? AND claim_expires_at>?
          AND user_id IN (SELECT id FROM users WHERE account_type='GUEST')`,
          [d.address,d.email,verified?at:null,workspaceId(),id,d.mobile,d.claim.proof,at]);
        if(used.changes !== 1) throw claimRequired();
        await db.run(`UPDATE users SET account_type='CUSTOMER',login_id=?,name=?,mobile=?,password_hash=?,active=1,token_version=token_version+1,
          must_change_password=0,password_expires_at=NULL WHERE workspace_id=? AND id=?`,[d.mobile,d.name,d.mobile,d.passwordHash,workspaceId(),id]);
      } else {
        if (await byMobile(d.mobile)) throw claimRequired();
        id=await insertId(`INSERT INTO users (workspace_id,account_type,role,login_id,name,mobile,password_hash,created_at)
          VALUES (?,'CUSTOMER','STUDENT',?,?,?,?,?)`,[workspaceId(),d.mobile,d.name,d.mobile,d.passwordHash,at]);
        await db.run('INSERT INTO customers(workspace_id,user_id,mobile,address,email,verified_at) VALUES (?,?,?,?,?,?)',
          [workspaceId(),id,d.mobile,d.address,d.email,verified?at:null]);
      }
      await logActivity(id,d.claim?'CUSTOMER_CLAIMED':'CUSTOMER_REGISTERED','customer',id);
      const user=await db.get<{token_version:number}>('SELECT token_version FROM users WHERE id=?',[id]);
      return { id,version:user!.token_version };
    });
  } catch (e) {
    if (['23505','SQLITE_CONSTRAINT_UNIQUE'].includes(String((e as {code?:string})?.code))) throw claimRequired();
    throw e;
  }
}

export async function customerProfile(id:number) {
  const profile = await db.get<{id:number; name:string; mobile:string; address:string; email:string; photo:string|null; email_verified_at:string|null; status:'ACTIVE';account_type:'CUSTOMER'}>(
    `SELECT u.id,u.name,c.mobile,c.address,c.email,u.photo,c.verified_at AS email_verified_at,u.account_type,'ACTIVE' AS status
    FROM users u JOIN customers c ON c.user_id=u.id WHERE u.id=? AND u.account_type='CUSTOMER'`, [id]);
  if (!profile) throw new HttpError(404,'Customer not found.');
  return profile;
}
