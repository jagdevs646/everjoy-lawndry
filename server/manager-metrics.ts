import { db } from './db.js';
import { addDays, dayKey, localDateTimeIso, round2 } from './util.js';
import { inWorkspace, workspaceId, scopeFilter, type Workspace } from './workspace-context.js';

const DAY = 86_400_000;
const daysBetween = (from:string, to:string) => Math.round((Date.parse(to)-Date.parse(from))/DAY);
const ratio = (value:number, total:number, scale=1) => total ? round2(value * scale / total) : null;

/** A workspace calendar is shared by the overview and date-range reports. */
export function officePlaces() {
  return db.all<Workspace>(`SELECT id,code,name,kind,status,timezone FROM workspaces w WHERE ${scopeFilter(workspaceId(),'w.id')} ORDER BY w.id`);
}

/** A row per service line. Older orders carry the same information on the order. */
export const reportLines = `report_lines AS (
  SELECT i.order_id, i.workspace_id, i.service_id, i.service_name, i.unit, i.rate,
    i.weight_kg, i.clothes_count, i.amount, i.within_kg
  FROM invoice_items i
  UNION ALL
  SELECT o.id,o.workspace_id,o.service_id,COALESCE(o.service_name,'Wash & fold'),o.unit,o.rate,
    o.weight_kg,o.clothes_count,o.amount,o.within_kg
  FROM orders o WHERE NOT EXISTS (SELECT 1 FROM invoice_items i WHERE i.order_id=o.id)
)`;

type OverviewVolumes = {
  today_orders:number; today_kg:number; today_delivered:number;
  month_orders:number; month_kg:number; month_revenue:number; month_people:number;
};

export async function overviewVolumes(places:Workspace[], now:Date) {
  const dates = places.flatMap(place=>inWorkspace(place,()=>{
    const today=dayKey(now);
    return [place.id,today,today.slice(0,7),localDateTimeIso(today,'00:00')];
  }));
  const workdays=places.map(()=>'(CAST(? AS INTEGER),?,?,?)').join(',');
  const row = await db.get<OverviewVolumes>(`WITH workdays(workspace,today,month,opens) AS (VALUES ${workdays})
    SELECT COUNT(CASE WHEN o.day_key=w.today AND o.status!='CANCELLED' THEN 1 END) AS today_orders,
      COALESCE(SUM(CASE WHEN o.day_key=w.today AND o.status!='CANCELLED' THEN o.weight_kg ELSE 0 END),0) AS today_kg,
      COUNT(CASE WHEN o.delivered_at>=w.opens AND o.status='DELIVERED' THEN 1 END) AS today_delivered,
      COUNT(CASE WHEN o.month_key=w.month AND o.status!='CANCELLED' THEN 1 END) AS month_orders,
      COALESCE(SUM(CASE WHEN o.month_key=w.month AND o.status!='CANCELLED' THEN o.weight_kg ELSE 0 END),0) AS month_kg,
      COALESCE(SUM(CASE WHEN o.month_key=w.month AND o.payment_status='PAID' THEN o.amount ELSE 0 END),0) AS month_revenue,
      COUNT(DISTINCT CASE WHEN o.month_key=w.month AND o.status!='CANCELLED' THEN o.student_id END) AS month_people
    FROM orders o JOIN workdays w ON w.workspace=o.workspace_id
    WHERE o.month_key=w.month OR o.day_key=w.today OR o.delivered_at>=w.opens`,dates);
  return {
    today:{orders:row!.today_orders,kg:round2(row!.today_kg),delivered:row!.today_delivered},
    month:{orders:row!.month_orders,kg:round2(row!.month_kg),revenue:round2(row!.month_revenue),students:row!.month_people},
  };
}

type MoneySums = Record<'billed' | 'collected' | 'cash' | 'upi' | 'retained'
  | 'due' | 'waived' | 'due_recent' | 'due_mid' | 'due_old', number>;

/** Payments are for orders received in the period, matching the existing register report. */
export async function moneyReport(from:string, to:string, now=new Date()) {
  const cutoff = (days:number) => new Date(now.getTime()-days*DAY).toISOString();
  const row = await db.get<MoneySums & { order_count: number; weight: number }>(`SELECT
    COALESCE(SUM(CASE WHEN status!='CANCELLED' OR payment_status='PAID' THEN amount ELSE 0 END),0) AS billed,
    COALESCE(SUM(CASE WHEN payment_status='PAID' THEN amount ELSE 0 END),0) AS collected,
    COALESCE(SUM(CASE WHEN payment_status='PAID' AND paid_method='CASH' THEN amount ELSE 0 END),0) AS cash,
    COALESCE(SUM(CASE WHEN payment_status='PAID' AND paid_method='UPI' THEN amount ELSE 0 END),0) AS upi,
    COALESCE(SUM(CASE WHEN status='CANCELLED' AND payment_status='PAID' THEN amount ELSE 0 END),0) AS retained,
    COALESCE(SUM(CASE WHEN status!='CANCELLED' AND payment_status='DUE' THEN amount ELSE 0 END),0) AS due,
    COALESCE(SUM(CASE WHEN status!='CANCELLED' AND payment_status='WAIVED' THEN amount ELSE 0 END),0) AS waived,
    COALESCE(SUM(CASE WHEN status!='CANCELLED' AND payment_status='DUE' AND received_at>? THEN amount ELSE 0 END),0) AS due_recent,
    COALESCE(SUM(CASE WHEN status!='CANCELLED' AND payment_status='DUE' AND received_at<=? AND received_at>? THEN amount ELSE 0 END),0) AS due_mid,
    COALESCE(SUM(CASE WHEN status!='CANCELLED' AND payment_status='DUE' AND received_at<=? THEN amount ELSE 0 END),0) AS due_old,
    COALESCE(SUM(CASE WHEN status!='CANCELLED' THEN 1 ELSE 0 END),0) AS order_count,
    COALESCE(SUM(CASE WHEN status!='CANCELLED' THEN weight_kg ELSE 0 END),0) AS weight
    FROM orders WHERE day_key BETWEEN ? AND ?`, [cutoff(8),cutoff(8),cutoff(31),cutoff(31),from,to]);
  const {order_count, weight, ...sums} = row!;
  const revenue = sums.billed - sums.retained;
  const totals = Object.fromEntries(Object.entries(sums).map(([key,value])=>[key,round2(value)])) as MoneySums;
  return {...totals,
    average_order:ratio(revenue,order_count), per_kg:ratio(revenue,weight)};
}

type Campus = Workspace & {monthly_value:number|null; contract_from:string|null; contract_until:string|null; operating_cost:string|null};
type CampusPeriod = {orders:number; kg:number; ready:number; on_time:number; due:number; included_kg:number};
async function campusPeriod(from:string,to:string) {
  const period = await db.get<CampusPeriod>(`SELECT COUNT(*) AS orders, COALESCE(SUM(o.weight_kg),0) AS kg,
    COUNT(o.ready_at) AS ready, COUNT(CASE WHEN o.ready_at<=o.expected_at THEN 1 END) AS on_time,
    COALESCE(SUM(CASE WHEN o.payment_status='DUE' THEN o.amount ELSE 0 END),0) AS due,
    COALESCE(SUM(o.within_kg),0) AS included_kg
    FROM orders o WHERE o.day_key BETWEEN ? AND ? AND o.status!='CANCELLED'`,[from,to]);
  const free = await db.get<{equivalent:number;unpriced:number}>(`WITH ${reportLines},
    free_lines AS (SELECT l.order_id,s.rate AS standard_rate,
      CASE WHEN COALESCE(l.unit,s.unit)='PIECE' THEN l.clothes_count
           WHEN l.within_kg>0 THEN l.within_kg
           WHEN s.uses_allowance=0 THEN l.weight_kg
           ELSE 0 END AS units
      FROM report_lines l JOIN orders o ON o.id=l.order_id
      LEFT JOIN services s ON s.id=l.service_id OR (l.service_id IS NULL AND s.workspace_id=l.workspace_id AND lower(s.name)=lower(l.service_name))
      WHERE o.day_key BETWEEN ? AND ? AND o.status!='CANCELLED' AND COALESCE(l.rate,0)=0 AND (l.within_kg>0 OR o.plan_hosteler=1))
    SELECT COALESCE(SUM(standard_rate*units),0) AS equivalent,
      COUNT(DISTINCT CASE WHEN standard_rate IS NULL THEN order_id END) AS unpriced FROM free_lines`,[from,to]);
  const complaints=await db.get<{n:number}>('SELECT COUNT(*) AS n FROM complaints WHERE created_at>=? AND created_at<?',
    [localDateTimeIso(from,'00:00'), localDateTimeIso(addDays(to,1),'00:00')]);
  const p=period!;
  return {orders:p.orders,kg:round2(p.kg),due:round2(p.due),on_time:ratio(p.on_time,p.ready,100),
    complaints_per_100:ratio(complaints!.n,p.orders,100),included_kg:round2(p.included_kg),equivalent:round2(free!.equivalent),unpriced:free!.unpriced};
}

// Split at calendar month boundaries. Contract values and costs are monthly amounts.
function monthsInRange(from:string,to:string) {
  let months=0;
  for(let start=from; start<=to;) {
    const nextMonth = new Date(start+'T12:00:00Z');
    nextMonth.setUTCDate(1);
    nextMonth.setUTCMonth(nextMonth.getUTCMonth()+1);
    const monthEnd = addDays(nextMonth.toISOString().slice(0,10),-1);
    const end=monthEnd<to?monthEnd:to;
    months+=(daysBetween(start,end)+1)/Number(monthEnd.slice(-2));
    start=addDays(end,1);
  }
  return months;
}

async function campusMetrics(w:Campus, from:string, to:string, previousFrom:string, previousTo:string, now:Date) {
  const today=dayKey(now);
  const roster=await db.get<{listed:number; claimed:number; unclaimed:number; ordered:number; plans_ending:number; codes_expiring:number}>(`SELECT COUNT(*) AS listed,
    COUNT(CASE WHEN s.claimed_at IS NOT NULL THEN 1 END) AS claimed,
    COUNT(CASE WHEN s.claimable=1 THEN 1 END) AS unclaimed,
    COUNT(CASE WHEN EXISTS(SELECT 1 FROM orders o WHERE o.student_id=s.user_id AND o.month_key=? AND o.status!='CANCELLED') THEN 1 END) AS ordered,
    COUNT(CASE WHEN s.status='ACTIVE' AND s.valid_until BETWEEN ? AND ? THEN 1 END) AS plans_ending,
    COUNT(CASE WHEN s.claimable=1 AND s.claim_expires_at BETWEEN ? AND ? THEN 1 END) AS codes_expiring
    FROM students s WHERE s.kind!='WALKIN' AND s.left_at IS NULL`,
    [today.slice(0,7),today,addDays(today,30),now.toISOString(),new Date(now.getTime()+7*DAY).toISOString()]);
  const current=await campusPeriod(from,to);
  const previous=await campusPeriod(previousFrom,previousTo);
  const start=w.contract_from && w.contract_from>from ? w.contract_from:from;
  const end=[to,today,...(w.contract_until?[w.contract_until]:[])].sort()[0];
  const months=monthsInRange(start,end);
  const covered=await db.get<{kg:number}>(`SELECT COALESCE(SUM(weight_kg),0) AS kg FROM orders
    WHERE day_key BETWEEN ? AND ? AND status!='CANCELLED'`,[start,end]);
  const cost:number|null=JSON.parse(w.operating_cost ?? 'null');
  const contract = w.monthly_value === null ? null : round2(w.monthly_value*months);
  const expenses = cost===null ? null : round2(cost*months);
  return {id:w.id,name:w.name,current,previous,roster:{...roster!,utilisation:ratio(roster!.ordered,roster!.listed,100)},
    economics:{contract,expenses,covered_kg:round2(covered!.kg),income_per_kg:contract===null?null:ratio(contract,covered!.kg),
      cost_per_kg:expenses===null?null:ratio(expenses,covered!.kg),margin_per_kg:contract===null||expenses===null?null:ratio(contract-expenses,covered!.kg)}};
}

export async function managerMetrics(from:string,to:string,now=new Date()) {
  const days=daysBetween(from,to)+1, previousTo=addDays(from,-1), previousFrom=addDays(from,-days);
  // All result sets describe the same membership, order state and prices.
  return db.tx(async()=>{
    if(db.dialect==='postgres') await db.run('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
    const places=await db.all<Campus>(`SELECT w.*,(SELECT value FROM workspace_settings s
      WHERE s.workspace_id=w.id AND s.key='monthly_operating_cost') AS operating_cost
      FROM workspaces w WHERE ${scopeFilter(workspaceId(),'w.id')} ORDER BY w.name,w.id`);
    const campuses=[];
    for(const w of places) if(w.kind==='CAMPUS') {
      campuses.push(await inWorkspace(w,()=>campusMetrics(w,from,to,previousFrom,previousTo,now)));
    }
    const quality=await db.get<{orders:number; cancelled:number; corrected:number}>(`SELECT COUNT(*) AS orders,
      COUNT(CASE WHEN o.status='CANCELLED' THEN 1 END) AS cancelled,
      COUNT(CASE WHEN EXISTS(SELECT 1 FROM order_events e WHERE e.order_id=o.id AND e.type='CORRECTED') THEN 1 END) AS corrected
      FROM orders o WHERE o.day_key BETWEEN ? AND ?`,[from,to]);
    const staff=await db.all<{id:number;name:string;workspace:string;workspace_id:number;taken:number;handed_over:number}>(`SELECT u.id,u.name,w.name AS workspace,w.id AS workspace_id,
      SUM(CASE WHEN o.received_by=u.id THEN 1 ELSE 0 END) AS taken,
      SUM(CASE WHEN o.delivered_by=u.id THEN 1 ELSE 0 END) AS handed_over
      FROM orders o JOIN actor_names u ON u.id=o.received_by OR u.id=o.delivered_by
      JOIN workspaces w ON w.id=o.workspace_id WHERE o.day_key BETWEEN ? AND ? AND o.status!='CANCELLED'
      GROUP BY u.id,u.name,w.id,w.name ORDER BY w.name,taken DESC,u.name`,[from,to]);
    const slots=await db.all<{workspace_id:number;slot:string;n:number}>(`SELECT workspace_id,substr(received_at,1,16) AS slot,COUNT(*) AS n FROM orders
      WHERE day_key BETWEEN ? AND ? AND status!='CANCELLED' GROUP BY workspace_id,substr(received_at,1,16)`,[from,to]);
    const clocks=new Map(places.map(w=>[w.id,new Intl.DateTimeFormat('en-US',{timeZone:w.timezone, weekday:'short',hour:'2-digit',hourCycle:'h23'})]));
    const weekdays=['Mon','Tue','Wed','Thu','Fri','Sat','Sun'];
    const heatmap=weekdays.map(()=>Array<number>(24).fill(0));
    for(const slot of slots){
      const clock=clocks.get(slot.workspace_id);
      const instant=new Date(slot.slot+':00Z');
      if(!clock || Number.isNaN(instant.valueOf())) continue;
      const parts=clock.formatToParts(instant);
      const day=weekdays.indexOf(parts.find(p=>p.type==='weekday')!.value);
      const hour=Number(parts.find(p=>p.type==='hour')!.value);
      heatmap[day][hour]+=slot.n;
    }
    const retail=places.some(w=>w.kind==='RETAIL') ? await retailMetrics(from,to) : null;
    return {from,to,previousFrom,previousTo,campuses,quality:{...quality!,cancelled_rate:ratio(quality!.cancelled,quality!.orders,100),corrected_rate:ratio(quality!.corrected,quality!.orders,100)},staff,heatmap,retail};
  });
}

async function retailMetrics(from:string,to:string) {
  // Only customers with an order during the period enter the denominator. A return visit
  // can follow a first visit earlier in the period or any time before it.
  const customers=await db.all<{id:number;name:string;orders:number;value:number;previous:number}>(`SELECT u.id,u.name,COUNT(*) AS orders,SUM(o.amount) AS value,
    CASE WHEN EXISTS(SELECT 1 FROM orders older WHERE older.student_id=u.id AND older.workspace_id=o.workspace_id
      AND older.status!='CANCELLED' AND older.day_key<?) THEN 1 ELSE 0 END AS previous
    FROM orders o JOIN workspaces w ON w.id=o.workspace_id JOIN users u ON u.id=o.student_id
    WHERE w.kind='RETAIL' AND o.day_key BETWEEN ? AND ? AND o.status!='CANCELLED'
    GROUP BY u.id,u.name,o.workspace_id ORDER BY orders DESC,value DESC,u.id`,[from,from,to]);
  const returning=customers.filter(c=>c.previous).length;
  const repeat=customers.filter(c=>c.previous||c.orders>1).length;
  return {new_customers:customers.length-returning,returning,repeat,repeat_rate:ratio(repeat,customers.length,100),
    top:customers.slice(0,5).map(c=>({id:c.id,name:c.name,orders:c.orders,billed:round2(c.value)}))};
}
