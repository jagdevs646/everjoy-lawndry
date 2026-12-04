import { dropoffOffice } from './campus-laundries.js';
import { Router } from 'express';
import { z } from 'zod';
import type { AuthedRequest } from './auth.js';
import { db } from './db.js';
import { checkQuotedAmount, invoiceCards, invoiceItemFor, invoiceItemInput, invoiceTotals, saveInvoice } from './invoices.js';
import { orderDetail } from './queries.js';
import { checkStudentCooldown, getSettings, listServices, monthUsage, persistQuotedOrder, quote, studentForOrder } from './rules.js';
import { openRequest, orderForSign } from './signoff.js';
import { handle, HttpError, parse, round2, zId } from './util.js';
import { currentWorkspace } from './workspace-context.js';

const campusInput = z.object({
  studentId: zId, laundryOfficeId: zId.optional(), items: z.array(invoiceItemInput).min(1).max(30),
  express: z.boolean().default(false), tagNo:z.string().trim().max(60).default(''),
  acceptExtra:z.boolean().default(false), quotedAmount:z.number().finite().nonnegative().optional(), note:z.string().trim().max(200).default(''),
  cooldownOverrideUntil: z.iso.datetime().optional(),
});
type CampusInput = z.output<typeof campusInput>;

async function campusQuote(input:CampusInput) {
  const [settings,student,catalog,usage] = await Promise.all([
    getSettings(),studentForOrder(input.studentId),listServices(),monthUsage(input.studentId),
  ]);
  const laundryOfficeId = await dropoffOffice(student.hostel_id, input.laundryOfficeId);
  const items = input.items.map(line=>invoiceItemFor(line,catalog));
  const cooldownUntil = await checkStudentCooldown(input, settings, student.kind);
  const { tagNos, tag_no, basket_cards } = await invoiceCards(settings, input.items.map(line => line.tagNo || input.tagNo));
  const clothes = items.reduce((n,line)=>n+line.clothes_count,0);
  const weight = round2(items.reduce((n,line)=>n+line.weight_kg,0));
  if (clothes>300 || weight>50) throw new HttpError(422,'An order can contain up to 300 pieces and 50 kg.');
  let within = 0, extra = 0;
  let first: Awaited<ReturnType<typeof quote>> | undefined;
  for (const [index,line] of input.items.entries()) {
    const item = items[index];
    const service = catalog.find(row=>row.id===line.serviceId)!;
    try {
      const priced = await quote({ ...input, ...line, weightKg:item.weight_kg },0,undefined,{
        settings,student,usage,service,withinUsed:within,tagNo:tagNos[index],cooldownUntil,laundryOfficeId,
      });
      first ??= priced;
      item.tag_no = tagNos[index];
      item.within_kg = priced.within_kg;
      item.extra_kg = priced.extra_kg;
      if (!item.garment) item.rate = priced.service.rate;
      item.amount = round2(item.rate*(item.unit==='KG'?item.weight_kg:item.clothes_count)+priced.breakdown.extra);
      within = round2(within + item.within_kg);
      extra = round2(extra + item.extra_kg);
    } catch (e) {
      if(e instanceof HttpError && e.details?.code==='OVER_LIMIT') {
        throw new HttpError(e.status,e.message,{...e.details,lineIndex:index});
      }
      throw e;
    }
  }
  const base=first!;
  const totals=invoiceTotals(items,base.breakdown.express,settings.gst_rate);
  const label=items.map(item=>item.service_name+(item.garment?' · '+item.garment:'')).join(', ');
  return { ...base,...totals,items,tag_no,basket_cards,weight_kg:weight,clothes_count:clothes,within_kg:within,extra_kg:extra,
    service:items.length===1 ? {...base.service,name:label,rate:items[0].rate} : {id:null,name:label,unit:null,rate:null},
    charge_note:extra ? extra+' kg over the free limit' : null,
  };
}

export const campusInvoices=Router();
campusInvoices.use((req,_res,next)=>{
  if(currentWorkspace().kind!=='CAMPUS') return next(new HttpError(403,'Choose a campus.'));
  next();
});
campusInvoices.post('/quote',handle(async(req,res)=>res.json(await campusQuote(parse(campusInput,req.body)))));
campusInvoices.post('/orders',handle(async(req,res)=>{
  const input=parse(campusInput,req.body);
  const key=parse(z.string().min(8).max(64),req.body.requestId);
  const actor=(req as AuthedRequest).user.id;
  const saved=await db.tx(async()=>{
    await db.lockRow('users',input.studentId);
    const existing=await db.get<{id:number;student_id:number}>('SELECT id,student_id FROM orders WHERE request_id=?',[key]);
    if(existing){
      if(existing.student_id!==input.studentId) throw new HttpError(409,'This request already belongs to another order.');
      return {id:existing.id,duplicate:true};
    }
    await db.lockRow('workspaces', currentWorkspace().id);
    const q=await campusQuote(input);
    checkQuotedAmount(input.quotedAmount, q.amount);
    const order=await persistQuotedOrder(actor,q,input.note || null,key);
    await saveInvoice(order.id,q.items,q);
    const sign=await orderForSign(order.id);
    if((await getSettings()).sign_dropoff && q.student.kind!=='WALKIN') await openRequest(sign,'DROPOFF',actor);
    return order;
  });
  res.status(saved.duplicate?200:201).json(await orderDetail(saved.id));
}));
