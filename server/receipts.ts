import { db } from './db.js';
import { addDays, localDateTimeIso, round2 } from './util.js';
import { inWorkspace, type Workspace } from './workspace-context.js';

/** Payments recorded by timestamp, including money retained on cancelled orders. */
export async function receiptsBetween(from: string, to: string) {
  const row = await db.get<{ cash: number; upi: number; retained: number; unknownMethod: number }>(`
    SELECT COALESCE(SUM(CASE WHEN paid_method='CASH' THEN amount END),0) AS cash,
      COALESCE(SUM(CASE WHEN paid_method='UPI' THEN amount END),0) AS upi,
      COALESCE(SUM(CASE WHEN status='CANCELLED' THEN amount END),0) AS retained,
      COALESCE(SUM(CASE WHEN paid_method IS NULL OR paid_method NOT IN ('CASH','UPI') THEN amount END),0) AS "unknownMethod"
    FROM orders WHERE payment_status='PAID' AND paid_at>=? AND paid_at<?
  `, [from, to]);
  return { cash: round2(row!.cash), upi: round2(row!.upi), retained: round2(row!.retained), unknownMethod: round2(row!.unknownMethod) };
}

export async function receiptsForDates(places: Workspace[], from: string, to: string) {
  const rows = await Promise.all(places.map(place => inWorkspace(place, async () => {
    const receipt = await receiptsBetween(localDateTimeIso(from, '00:00'), localDateTimeIso(addDays(to, 1), '00:00'));
    const undated = await db.get<{ total: number }>("SELECT COALESCE(SUM(amount),0) AS total FROM orders WHERE payment_status='PAID' AND paid_at IS NULL");
    return { ...receipt, undated: Number(undated?.total ?? 0) };
  })));
  const sum = (key: keyof (typeof rows)[number]) => round2(rows.reduce((n, row) => n + row[key], 0));
  return { cash: sum('cash'), upi: sum('upi'), retained: sum('retained'), unknownMethod: sum('unknownMethod'), undated: sum('undated') };
}
