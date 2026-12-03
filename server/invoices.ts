import { z } from 'zod';
import { db } from './db.js';
import { workspaceId } from './workspace-context.js';
import { HttpError, round2, zId } from './util.js';
import type { Service } from './rules.js';

export const invoiceItemInput = z.object({
  serviceId: zId, garment: z.string().trim().max(80).default(''),
  weightKg: z.coerce.number().min(0).max(50).default(0),
  clothesCount: z.coerce.number().int().min(1).max(300),
});
export type InvoiceItem = {
  service_id: number; service_name: string; garment: string; unit: 'KG' | 'PIECE'; rate: number;
  weight_kg: number; clothes_count: number; amount: number; within_kg: number; extra_kg: number;
};

export function invoiceItemFor(input: z.output<typeof invoiceItemInput>, catalog: Service[]): InvoiceItem {
  const service = catalog.find(s => s.id === input.serviceId && s.active);
  if (!service) throw new HttpError(422, 'Choose a service offered in this workspace.');
  const garment = service.garment_rates.find(g => g.name === input.garment);
  if ((input.garment || service.garment_rates.length) && !garment) throw new HttpError(422, 'Choose a garment listed for ' + service.name + '.');
  const weight = service.unit === 'KG' ? round2(input.weightKg) : 0;
  if (service.unit === 'KG' && !weight) throw new HttpError(422, 'Enter the weight for ' + service.name + '.');
  const rate = garment?.rate ?? service.rate;
  return { service_id:service.id, service_name:service.name, garment:garment?.name || '', unit:service.unit,
    rate, weight_kg:weight, clothes_count:input.clothesCount, within_kg:0, extra_kg:0,
    amount:round2(rate * (service.unit === 'KG' ? weight : input.clothesCount)) };
}

export function invoiceTotals(items: InvoiceItem[], expressFee:number, gstRate:number) {
  const subtotal = round2(items.reduce((sum,x) => sum + x.amount, 0));
  const gst_amount = round2((subtotal + expressFee) * gstRate / 100);
  return { subtotal, express_fee:expressFee, gst_rate:gstRate, gst_amount, amount:round2(subtotal + expressFee + gst_amount) };
}

export function checkQuotedAmount(shown: number | undefined, amount: number) {
  if (shown !== undefined && round2(shown) !== amount) {
    throw new HttpError(409, 'The price changed. Review the updated invoice before taking the order.', { code: 'PRICE_CHANGED' });
  }
}

/** Persist the line and tax amounts used by the server when the order was placed. */
export async function saveInvoice(orderId:number, items:InvoiceItem[], totals:ReturnType<typeof invoiceTotals>) {
  for (const [index,item] of items.entries()) {
    await db.run(`INSERT INTO invoice_items(workspace_id,order_id,line_no,service_id,service_name,garment,unit,rate,weight_kg,clothes_count,amount,within_kg,extra_kg)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,[workspaceId(),orderId,index+1,item.service_id,item.service_name,item.garment,item.unit,item.rate,item.weight_kg,item.clothes_count,item.amount,item.within_kg,item.extra_kg]);
  }
  await db.run('UPDATE orders SET subtotal=?,express_fee=?,gst_rate=?,gst_amount=? WHERE workspace_id=? AND id=?',
    [totals.subtotal,totals.express_fee,totals.gst_rate,totals.gst_amount,workspaceId(),orderId]);
}
