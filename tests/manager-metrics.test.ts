import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../server/app.js';
import { db, insertId } from '../server/db.js';
import { addDays, dayKey, nowIso } from '../server/util.js';

const today=dayKey();
const range='from='+addDays(today,-45)+'&to='+today;
const app=(await createApp()).listen(0,'127.0.0.1');
await new Promise<void>(resolve=>app.once('listening',resolve));
const admin=request.agent(app);
let campusB:number;
let retail:number;
let operator:number;
const date=(daysAgo:number)=>addDays(today,-daysAgo);
const at=(daysAgo:number)=>date(daysAgo)+'T05:00:00.000Z';

async function person(workspace:number, name:string, accountType:'MEMBER'|'GUEST') {
  return insertId(`INSERT INTO users(role,login_id,name,password_hash,created_at,workspace_id,account_type)
    VALUES ('STUDENT',?,?, 'fixture-hash',?,?,?)`,[accountType==='GUEST'?null:name,name,at(60),workspace,accountType]);
}
async function hostel(workspace:number, name:string) {
  return insertId('INSERT INTO hostels(name,workspace_id) VALUES (?,?)',[name,workspace]);
}

type OrderFixture = {workspace:number; person:number; age:number; amount:number; code:string;
  weight?:number; payment?:'DUE'|'PAID'|'WAIVED'; method?:'CASH'|'UPI'; status?:'READY'|'RECEIVED'|'CANCELLED'; ready?:string;
  freeKg?:number; serviceId?:number; rate?:number};
async function order(input:OrderFixture) {
  const {workspace,person,age,amount,code,weight=1.25,payment='DUE',method,status='RECEIVED',ready,freeKg=0,serviceId,rate} = input;
  return insertId(`INSERT INTO orders(workspace_id,order_no,student_id,hostel_name,room_no,weight_kg,clothes_count,
    status,amount,payment_status,paid_method,qr_token,received_by,received_at,day_key,month_key,expected_at,ready_at,
    updated_at,service_id,plan_hosteler,rate,within_kg,customer_type) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,[
    workspace,code,person,workspace===retail?'':'Campus hostel','',weight,2,status,amount,payment,method??null,code,operator,
    at(age),date(age),date(age).slice(0,7),at(Math.max(age-1,0)),ready??null,nowIso(),serviceId??null,freeKg>0?1:0,rate??null,freeKg,workspace===retail?'NON_STUDENT':'STUDENT',
  ]);
}

beforeAll(async()=>{
  const login=await admin.post('/api/auth/login').set('x-ej','1').send({loginId:'ADMIN',password:'Everjoy@123'}).expect(200);
  operator=login.body.user.id;
  await admin.post('/api/auth/password').set('x-ej','1').send({current:'Everjoy@123',next:'reporting-fixture-password'}).expect(200);
  const places=await admin.get('/api/admin/workspaces').set('x-ej-workspace','-1').expect(200);
  retail=places.body.rows.find((w:{kind:string})=>w.kind==='RETAIL').id;
  const second=await admin.post('/api/admin/workspaces').set('x-ej','1').set('x-ej-workspace','-1')
    .send({name:'Reporting College',code:'REPORT',monthly_value:31000,monthly_operating_cost:15500}).expect(201);
  campusB=second.body.id;

  const h1=await hostel(1,'Campus hostel');
  const h2=await hostel(campusB,'College hostel');
  const a=await person(1,'First campus student','MEMBER');
  const b=await person(campusB,'Second campus student','MEMBER');
  const guest=await person(retail,'Retail guest','GUEST');
  await db.run(`INSERT INTO students(user_id,id_card_no,hostel_id,room_no,status,workspace_id,valid_until,claimable,claimed_at)
    VALUES (?,'A-REPORT',?,'1','ACTIVE',1,?,0,?),(?,'B-REPORT',?,'2','PENDING',?,?,1,NULL)`,[a,h1,addDays(today,8),at(10),b,h2,campusB,addDays(today,3)]);
  await db.run(`INSERT INTO customers(user_id,workspace_id,mobile) VALUES (?,?, '9812345000')`,[guest,retail]);
  const wash=await db.get<{id:number;rate:number}>("SELECT id,rate FROM services WHERE workspace_id=1 AND name='Wash & fold'");
  const retailServices=await db.all<{id:number;name:string}>('SELECT id,name FROM services WHERE workspace_id=? ORDER BY id LIMIT 2',[retail]);

  await order({workspace:1,person:a,age:3,amount:100,code:'REPORT-NEW'});
  await order({workspace:1,person:a,age:15,amount:90,code:'REPORT-MID',status:'READY',ready:at(14)});
  await order({workspace:1,person:a,age:35,amount:80,code:'REPORT-OLD'});
  await order({workspace:1,person:a,age:2,amount:120,code:'REPORT-CASH',payment:'PAID',method:'CASH'});
  await order({workspace:1,person:a,age:1,amount:40,code:'REPORT-WAIVED',payment:'WAIVED'});
  await order({workspace:1,person:a,age:1,amount:25,code:'REPORT-CANCELLED',status:'CANCELLED',payment:'PAID',method:'CASH'});
  const free=await order({workspace:1,person:a,age:0,amount:0,code:'REPORT-FREE',freeKg:1.25,serviceId:wash!.id,rate:0,status:'READY',ready:at(0)});
  await db.run("INSERT INTO order_events(order_id,workspace_id,type,at) VALUES (?,1,'CORRECTED',?)",[free,at(0)]);
  await db.run(`INSERT INTO complaints(student_id,order_id,workspace_id,category,description,created_at,updated_at)
    VALUES (?,?,1,'Quality','Fixture complaint',?,?)`,[a,free,at(0),at(0)]);
  await order({workspace:campusB,person:b,age:2,amount:200,code:'REPORT-COLLEGE',payment:'PAID',method:'UPI'});
  const retailOrder=await order({workspace:retail,person:guest,age:1,amount:144,code:'REPORT-RETAIL',weight:2,payment:'PAID',method:'CASH'});
  await db.run(`INSERT INTO invoice_items(order_id,workspace_id,line_no,service_id,service_name,garment,unit,rate,weight_kg,clothes_count,amount)
    VALUES (?,?,1,?,?,'','KG',50,2,1,100),(?,?,2,?,?,'Coat','PIECE',20,0,1,20)`,
    [retailOrder,retail,retailServices[0].id,retailServices[0].name,retailOrder,retail,retailServices[1].id,'Dry clean']);
  await order({workspace:retail,person:guest,age:52,amount:60,code:'REPORT-REPEAT',payment:'PAID',method:'UPI'});
});

afterAll(async()=>{
  await new Promise<void>((resolve,reject)=>app.close(err=>err?reject(err):resolve()));
  await db.close();
});

const query=(name:string,scope:number)=>admin.get('/api/admin/'+name+'?'+range).set('x-ej-workspace',String(scope));

describe('manager reports',()=>{
  it('reconciles billed, collected, aging, orders and weight across all scopes',async()=>{
    const [all,campuses,a,b,store]=await Promise.all([-1,-2,1,campusB,retail].map(scope=>query('report',scope).expect(200).then(r=>r.body)));
    expect(all.money).toMatchObject({billed:799,collected:489,cash:289,upi:200,due:270,waived:40,due_recent:100,due_mid:90,due_old:80,retained:25});
    expect(store.money).toMatchObject({billed:144,collected:144,cash:144,upi:0,average_order:144,per_kg:72});
    expect(store.byService.map((line:{collected:number})=>line.collected).sort((x:number,y:number)=>x-y)).toEqual([20,100]);
    for(const key of ['billed','collected','cash','upi','due','waived','due_recent','due_mid','due_old']){
      expect(campuses.money[key]).toBe(a.money[key]+b.money[key]);
      expect(all.money[key]).toBe(campuses.money[key]+store.money[key]);
    }
    for(const key of ['orders','kg','clothes']){
      expect(campuses.totals[key]).toBe(a.totals[key]+b.totals[key]);
      expect(all.totals[key]).toBe(campuses.totals[key]+store.totals[key]);
    }
    expect(store.topStudents[0]).toMatchObject({name:'Retail guest',id_card_no:''});
  });

  it('uses the selected campus or retail workspace and counts invoice orders once',async()=>{
    const all=(await query('manager-metrics',-1).expect(200)).body;
    expect(all.campuses.map((c:{id:number})=>c.id)).toEqual([1,campusB]);
    expect(all.campuses[0]).toMatchObject({roster:{listed:1,claimed:1,plans_ending:1},current:{included_kg:1.25,on_time:100,complaints_per_100:16.67},previous:{orders:0}});
    expect(all.campuses[0].current.equivalent).toBeGreaterThan(0);
    // ₹31,000 contract, half as much cost, same interval and kg.
    expect(all.campuses[1].economics.cost_per_kg).toBeCloseTo(all.campuses[1].economics.margin_per_kg,1);
    expect(all.retail).toMatchObject({returning:1,repeat_rate:100,top:[{name:'Retail guest',orders:1,billed:144}]});
    expect(all.heatmap.flat().reduce((x:number,y:number)=>x+y)).toBe(8);
    expect(all.quality).toMatchObject({orders:9,cancelled:1,corrected:1});
    expect((await query('manager-metrics',-2).expect(200)).body.retail).toBeNull();
    expect((await query('manager-metrics',retail).expect(200)).body.campuses).toEqual([]);
    const stats=(await query('stats',retail).expect(200)).body;
    expect(stats.overall.orders).toBe(1);
    expect(stats.byService).toHaveLength(2);
    expect(stats.byService.every((s:{orders:number})=>s.orders===1)).toBe(true);
    await request(app).get('/api/admin/manager-metrics?'+range).set('x-ej-workspace','-1').expect(403);
    await admin.get('/api/admin/manager-metrics?from=2026-02-30&to=2026-03-31').expect(400);
  });

  it('reconciles overview and gives each scope its own attention counts',async()=>{
    const [all,campuses,a,b,store]=await Promise.all([-1,-2,1,campusB,retail].map(scope=>query('overview',scope).expect(200).then(r=>r.body)));
    for (const key of ['in_progress','ready','late','uncollected','dues','pending_students','complaints']){
      expect(campuses.open[key]).toBe(a.open[key]+b.open[key]);
      expect(all.open[key]).toBe(campuses.open[key]+store.open[key]);
    }
    expect(all.open).toMatchObject({uncollected:1,dues:270,pending_students:1,complaints:1});
    expect(all.today.orders).toBe(a.today.orders+b.today.orders+store.today.orders);
    expect(all.month.orders).toBe(a.month.orders+b.month.orders+store.month.orders);
  });
});

describe('Office queue and shift workflows', () => {
  it('matches attention counts with workspace-specific queues', async () => {
    const overview = (await query('overview', -1).expect(200)).body;
    const campus = overview.attentionByWorkspace.find((row: { code: string }) => row.code === 'CAMPUS');
    const aged = (await admin.get('/api/ops/orders?status=AGED_READY').set('x-ej-workspace','1').expect(200)).body;
    expect(aged.total).toBe(campus.open.uncollected);
    expect(aged.rows.map((row: { order_no: string }) => row.order_no)).toEqual(['REPORT-MID']);
    const pending = (await admin.get('/api/ops/students?status=PENDING').set('x-ej-workspace',String(campusB)).expect(200)).body;
    expect(pending.total).toBe(overview.open.pending_students);
    expect(pending.rows[0].name).toBe('Second campus student');
  });

  it('snapshots dated receipts and records review and revision history', async () => {
    const from = at(2), to = new Date(Date.parse(from) + 3600_000).toISOString();
    await db.run('UPDATE orders SET paid_at=? WHERE order_no=?', [from, 'REPORT-CASH']);
    await db.run('UPDATE orders SET paid_at=? WHERE order_no=?', [from, 'REPORT-CANCELLED']);
    const report = await query('report', 1).expect(200);
    expect(report.body.receipts).toMatchObject({ cash: 145, upi: 0, retained: 25 });
    const base = { from, to, opening: 100, cashIn: 0, cashOut: 10, counted: 230, verifiedUpi: 0 };
    const post = (scope: number, path: string, body: object) =>
      admin.post('/api/' + path).set('x-ej','1').set('x-ej-workspace',String(scope)).send(body);
    const requestId = crypto.randomUUID();
    await post(1, 'ops/shift-closes', { ...base, requestId }).expect(400);
    const first = (await post(1, 'ops/shift-closes', { ...base, requestId, note: 'Cash short ₹5' }).expect(201)).body.id;
    const again = (await post(1, 'ops/shift-closes', { ...base, requestId, note: 'Cash short ₹5' }).expect(200)).body;
    expect(again.id).toBe(first);
    await post(1, 'ops/shift-closes', { ...base, requestId: crypto.randomUUID(), note: 'Duplicate shift' }).expect(409);
    await post(retail, `admin/shift-closes/${first}/review`, { state: 'ACCEPTED' }).expect(404);
    await post(-1, `admin/shift-closes/${first}/review`, { state: 'ACCEPTED' }).expect(409);
    await post(1, `admin/shift-closes/${first}/review`, { state: 'RETURNED', note: 'Recount drawer' }).expect(204);
    const next = (await post(1, 'ops/shift-closes', { ...base, counted: 235, note: 'Recorded a cash movement', requestId: crypto.randomUUID(), revisionOf: first }).expect(201)).body.id;
    await post(1, `admin/shift-closes/${next}/review`, { state: 'ACCEPTED' }).expect(204);
    const list = (await admin.get('/api/admin/shift-closes').set('x-ej-workspace','-1').expect(200)).body.rows;
    expect(list).toMatchObject([
      { id: next, revision_of: first, state: 'ACCEPTED', recorded_cash: 145, counted: 235 },
      { id: first, state: 'RETURNED', superseded: 1, recorded_cash: 145, counted: 230 },
    ]);
    expect((await admin.get('/api/admin/shift-closes').set('x-ej-workspace',String(retail)).expect(200)).body.rows).toEqual([]);
    const backup = (await admin.get('/api/admin/backup?scope=selected').set('x-ej-workspace','1').expect(200)).body;
    expect(backup.tables.shift_closes).toHaveLength(2);
  });
});
