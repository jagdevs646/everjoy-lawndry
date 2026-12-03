import { Router } from 'express';
import { z } from 'zod';
import { db, insertId, logActivity } from '../db.js';
import { currentWorkspace, workspaceId } from '../workspace-context.js';
import { handle, HttpError, likeContains, nowIso, parse, round2, zId, zText } from '../util.js';
import { type AuthedRequest, requireRole } from '../auth.js';
import { zMobile } from './public.js';
import { orderDetail } from '../queries.js';
import { getSettings, listServices, persistQuotedOrder, readyTime, recordPayment } from '../rules.js';
import { checkQuotedAmount, invoiceCards, invoiceItemFor, invoiceItemInput, invoiceTotals, saveInvoice } from '../invoices.js';
import { openRequest, orderForSign, recordSignoff, statementFor } from '../signoff.js';

export const router = Router();
const profileInput = z.object({ name:zText(2,80), mobile:zMobile, address:zText(2,300) });
const itemFields = invoiceItemInput.shape;
const intake = profileInput.extend({
  items:z.array(invoiceItemInput).min(1).max(50).optional(), serviceId:zId.optional(),
  weightKg:itemFields.weightKg, clothesCount:itemFields.clothesCount.optional(), garment:itemFields.garment,
  express:z.boolean().default(false), note:z.string().trim().max(200).default(''), tagNo:z.string().max(60).default(''),
  paymentMode:z.enum(['CASH','UPI']), paidNow:z.boolean().default(true), quotedAmount:z.number().finite().nonnegative().optional(), requestId:z.string().min(8).max(64).optional(),
});
type Profile = z.output<typeof profileInput>;
type Customer = Profile & { user_id:number; account_type:'CUSTOMER'|'GUEST'; active:number; orders:number };
const customerSql = `SELECT c.user_id,c.mobile,c.address,u.name,u.account_type,u.active,
  (SELECT COUNT(*) FROM orders o WHERE o.student_id=c.user_id) AS orders
  FROM customers c JOIN users u ON u.id=c.user_id`;
const findCustomer = (mobile:string) => db.get<Customer>(customerSql+' WHERE c.mobile=?',[mobile]);
const actor = (req:unknown) => (req as AuthedRequest).user.id;

router.use(['/ops/customers','/ops/retail','/ops/walk-in'], requireRole('STAFF','ADMIN'), (_req,_res,next)=>{
  next(currentWorkspace().kind==='RETAIL' ? undefined : new HttpError(403,'Choose the customers workspace. Ask the admin for access if needed.'));
});

router.get('/ops/customers', handle(async (req,res) => {
  const search=parse(z.string().trim().max(100).default(''),req.query.q);
  const pattern=likeContains(search);
  const filter=search ? " WHERE LOWER(u.name) LIKE LOWER(?) ESCAPE '\\' OR c.mobile LIKE ? ESCAPE '\\'" : '';
  const rows=await db.all<Customer>(customerSql+filter+' ORDER BY u.name,c.user_id',search?[pattern,pattern]:[]);
  res.json({rows});
}));
router.get('/ops/customers/:id', handle(async (req,res) => {
  const found=await db.get<Customer>(customerSql+' WHERE c.user_id=?',[parse(zId,req.params.id)]);
  if(!found) throw new HttpError(404,'Customer not found.');
  res.json(found);
}));

/** Lock the workspace catalog row before looking up a mobile. It exists even when
 * the customer does not, so simultaneous first visits cannot leave orphaned identities. */
async function lockIntake() {
  if (db.dialect==='postgres') await db.run('SELECT id FROM workspaces WHERE id=? FOR NO KEY UPDATE',[workspaceId()]);
}
async function saveCustomer(profile:Profile, operator:number) {
  const previous=await findCustomer(profile.mobile);
  if(previous) {
    if(previous.account_type==='GUEST' && (previous.address!==profile.address || previous.name!==profile.name)) {
      await db.run('UPDATE customers SET address=? WHERE workspace_id=? AND user_id=?',[profile.address,workspaceId(),previous.user_id]);
      await db.run('UPDATE users SET name=? WHERE workspace_id=? AND id=?',[profile.name,workspaceId(),previous.user_id]);
      await logActivity(operator,'CUSTOMER_UPDATED','customer',previous.user_id);
    }
    return {customer:(await findCustomer(profile.mobile))!,created:false};
  }
  const id=await insertId(`INSERT INTO users(workspace_id,account_type,role,login_id,name,mobile,password_hash,active,created_at)
    VALUES (?,'GUEST','STUDENT',NULL,?,?,'',0,?)`,[workspaceId(),profile.name,profile.mobile,nowIso()]);
  await db.run('INSERT INTO customers(workspace_id,user_id,mobile,address) VALUES (?,?,?,?)',[workspaceId(),id,profile.mobile,profile.address]);
  await logActivity(operator,'CUSTOMER_CREATED','customer',id);
  return {customer:(await findCustomer(profile.mobile))!,created:true};
}
router.post('/ops/customers',handle(async(req,res)=>{
  const profile=parse(profileInput,req.body);
  const saved=await db.tx(async()=>{await lockIntake(); return saveCustomer(profile,actor(req));});
  res.status(saved.created?201:200).json(saved.customer);
}));

// The previous app lacks address, itemised billing and payment method. Keep its
// endpoint available and explain how to use the new counter without saving partial data.
router.post('/ops/walk-in',handle(async (_req,_res)=>{
  throw new HttpError(426,'Please use the website or update the app for customer intake, address and billing.');
}));

async function retailQuote(input:z.output<typeof intake>, customer?:Customer) {
  if(currentWorkspace().status==='PAUSED') throw new HttpError(409,'This workspace is paused for new orders.');
  if(customer?.account_type==='CUSTOMER' && !customer.active) throw new HttpError(409,'This customer account is switched off.');
  const rawItems=input.items ?? [parse(invoiceItemInput,input)];
  const settings=await getSettings();
  const catalog=await listServices();
  const { tagNos, tag_no, basket_cards } = await invoiceCards(settings, rawItems.map(line => line.tagNo || input.tagNo));
  const items=rawItems.map((line,i)=>({ ...invoiceItemFor(line,catalog), tag_no:tagNos[i] }));
  const clothes_count=items.reduce((n,x)=>n+x.clothes_count,0);
  const weight_kg=round2(items.reduce((n,x)=>n+x.weight_kg,0));
  if(clothes_count>300 || weight_kg>50) throw new HttpError(422,'One order can contain up to 300 pieces or 50 kg.');
  if(input.express && !settings.express_enabled) throw new HttpError(422,'Express service is switched off.');
  const totals=invoiceTotals(items,input.express ? settings.express_fee : 0,settings.gst_rate);
  const first=items[0];
  const service={ id:items.length===1?first.service_id:null, name:[...new Set(items.map(x=>x.service_name))].join(', '),
    unit:items.length===1?first.unit:null, rate:items.length===1?first.rate:null };
  const student={id:customer?.user_id ?? 0, name:customer?.name ?? input.name, mobile:input.mobile, hostel_name:'', room_no:'',
    id_card_no:input.mobile, kind:customer?.account_type==='CUSTOMER'?'CUSTOMER':'WALKIN'};
  return {items,...totals, student, service, clothes_count, weight_kg, tag_no, basket_cards, within_kg:0, extra_kg:0,
    charge_note:items.map(x=>x.service_name+(x.garment?' ('+x.garment+')':'')+' ₹'+x.rate+' × '+(x.unit==='KG'?x.weight_kg:x.clothes_count)).join(', '),
    expected_at:readyTime(settings,input.express), express:input.express, plan:{hosteler:false,label:'Customer price'},
    breakdown:{service:totals.subtotal,extra:0,express:totals.express_fee} };
}

router.post('/ops/retail/quote',handle(async (req,res)=>{
  const input=parse(intake,req.body);
  res.json(await retailQuote(input,await findCustomer(input.mobile)));
}));
router.post('/ops/retail/orders',handle(async (req,res)=>{
  const input=parse(intake,req.body);
  const operator=actor(req);
  const result=await db.tx(async()=>{
    await lockIntake();
    if(input.requestId) {
      const old=await db.get<{id:number;mobile:string;received_by:number}>('SELECT id,mobile,received_by FROM orders WHERE request_id=?',[input.requestId]);
      if(old) {
        if(old.mobile!==input.mobile || old.received_by!==operator) throw new HttpError(409,'This submission belongs to another order.');
        return {id:old.id,duplicate:true};
      }
    }
    const {customer}=await saveCustomer(input,operator);
    const quote=await retailQuote(input,customer);
    checkQuotedAmount(input.quotedAmount, quote.amount);
    const created=await persistQuotedOrder(operator,quote,input.note||null,input.requestId);
    await saveInvoice(created.id,quote.items,quote);
    await db.run('UPDATE orders SET intake_mode=? WHERE workspace_id=? AND id=?',[input.paymentMode,workspaceId(),created.id]);
    if(input.paidNow && quote.amount > 0) await recordPayment(operator,created.id,input.paymentMode,'');
    const o=await orderForSign(created.id);
    if(customer.account_type==='GUEST') {
      const at=nowIso();
      await recordSignoff({o,kind:'DROPOFF',proof:{method:'COUNTER'},staffId:operator,at,statement:statementFor('DROPOFF',o,at),origin:{ip:req.ip,userAgent:req.get('user-agent')}});
    } else if((await getSettings()).sign_dropoff) await openRequest(o,'DROPOFF',operator);
    return created;
  });
  res.status(result.duplicate?200:201).json(await orderDetail(result.id));
}));
