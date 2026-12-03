import request from 'supertest';
import { afterAll, expect, it } from 'vitest';
import { createApp } from '../server/app.js';
import { db } from '../server/db.js';

const app=await createApp({demo:true});
afterAll(()=>db.close());

it('prices a campus basket with one free allowance, one express fee and a garment-specific rate', async()=>{
  const agent=request.agent(app);
  const post=(url:string, body:object)=>agent.post('/api'+url).set('x-ej','1').send(body);
  await post('/auth/login',{loginId:'ADMIN',password:'Everjoy@123'}).expect(200);
  await agent.put('/api/admin/settings').set('x-ej','1').send({max_kg_per_order:3,monthly_kg_limit:0,monthly_order_limit:0,
    max_active_orders:0,allow_paid_extra:true,extra_rate_per_kg:10,express_enabled:true,express_fee:20,gst_rate:5,card_required:false}).expect(200);
  const make=async(body:object)=>{
    const r=await post('/admin/services',body).expect(201);
    return Number(r.body.id);
  };
  const wash=await make({name:'Test wash',unit:'KG',rate:30,hosteler_rate:0,uses_allowance:true});
  const dry=await make({name:'Test dry clean',unit:'PIECE',rate:75,hosteler_rate:40,garment_rates:[{name:'Coat',rate:120}]});
  const student=await db.get<{id:number}>(`SELECT u.id FROM users u JOIN students s ON s.user_id=u.id WHERE s.kind='HOSTELER' AND s.status='ACTIVE' AND u.active=1 LIMIT 1`);
  await db.run('UPDATE students SET valid_from=NULL, valid_until=NULL WHERE user_id=?',[student!.id]);
  const body={studentId:student!.id,express:true,items:[
    {serviceId:wash,weightKg:2,clothesCount:4},{serviceId:wash,weightKg:2,clothesCount:3},
    {serviceId:dry,garment:'Coat',clothesCount:1},
  ]};
  expect((await post('/ops/campus/quote',body)).body.details).toMatchObject({code:'OVER_LIMIT',lineIndex:1,keep_kg:1,extra_kg:1});
  const quoted=await post('/ops/campus/quote',{...body,acceptExtra:true}).expect(200);
  expect(quoted.body).toMatchObject({clothes_count:8,weight_kg:4,within_kg:3,extra_kg:1,subtotal:130,express_fee:20,gst_amount:7.5,amount:157.5});
  const final={...body,acceptExtra:true,requestId:'campus-invoice-repeat-01'};
  const saved=await post('/ops/campus/orders',final).expect(201);
  const retry=await post('/ops/campus/orders',final).expect(200);
  expect(retry.body.id).toBe(saved.body.id);
  expect((await db.all('SELECT amount FROM invoice_items WHERE order_id=? ORDER BY line_no',[saved.body.id])).map(row=>row.amount)).toEqual([0,10,120]);
  expect(saved.body.amount).toBe(157.5);
  const legacy={studentId:student!.id,serviceId:wash,weightKg:1,clothesCount:2};
  await post('/ops/quote',legacy).expect(426);
  await post('/ops/orders',legacy).expect(426);
  await agent.put('/api/admin/settings').set('x-ej','1').send({gst_rate:0}).expect(200);
  await post('/ops/quote',{...legacy,serviceId:dry}).expect(426);
  await post('/ops/quote',legacy).expect(200);
  await agent.delete('/api/admin/services/' + dry).set('x-ej','1').set('x-ej-workspace','2').expect(404);
  await agent.delete('/api/admin/services/' + dry).set('x-ej','1').expect(200);
  await agent.delete('/api/admin/services/' + dry).set('x-ej','1').expect(404);
  for (const path of ['/api/services', '/api/admin/services']) {
    const { body: catalog } = await agent.get(path).expect(200);
    expect(catalog.rows.some((item: { id: number }) => item.id === dry)).toBe(false);
  }
  await post('/ops/campus/quote', { ...body, acceptExtra:true }).expect(422);
  const historical = await agent.get('/api/ops/orders/' + saved.body.id).expect(200);
  expect(historical.body.items[2]).toMatchObject({ service_name:'Test dry clean', garment:'Coat', amount:120 });
  expect(await make({name:'Test dry clean',unit:'PIECE',rate:75,hosteler_rate:40})).not.toBe(dry);
});

it('shares baskets within one order, reserves every card, and releases them after handover', async () => {
  const agent = request.agent(app);
  const post = (path: string, data: object) => agent.post('/api' + path).set('x-ej', '1').send(data);
  await post('/auth/login', { loginId:'ADMIN', password:'Everjoy@123' }).expect(200);
  const settings = { card_required:true, card_series:[], sign_dropoff:false, sign_pickup:false, max_active_orders:0, gst_rate:0 };
  await agent.put('/api/admin/settings').set('x-ej', '1').send(settings).expect(200);
  const wash = await db.get<{ id: number }>("SELECT id FROM services WHERE workspace_id=1 AND name='Wash & fold'");
  const iron = await db.get<{ id: number }>("SELECT id FROM services WHERE workspace_id=1 AND name='Ironing only'");
  const student = await db.get<{ user_id: number }>("SELECT user_id FROM students WHERE id_card_no='EJ2026006'");
  const line = { serviceId: wash!.id, weightKg:1, clothesCount:2 };
  const body = { studentId:student!.user_id, tagNo:'BIN-100', items:[
    line, { ...line, tagNo:'BIN100' }, { serviceId:iron!.id, clothesCount:1, tagNo:'BIN-200' },
  ] };
  await post('/ops/campus/quote', { ...body, tagNo:'' }).expect(422);
  const order = (await post('/ops/campus/orders', { ...body, requestId:'basket-cards-001' }).expect(201)).body;
  expect(order).toMatchObject({ tag_no:'BIN100', basket_cards:'BIN100, BIN200' });
  expect(order.items.map((item: { tag_no: string }) => item.tag_no)).toEqual(['BIN100','BIN100','BIN200']);
  for (const card of ['BIN100','BIN200']) expect((await post('/ops/scan', { code:card }).expect(200)).body.id).toBe(order.id);
  const secondary = await post('/ops/scan', { code:'BIN200' }).expect(200);
  expect(secondary.body.matched_card).toBe('BIN200');
  expect((await agent.get('/api/ops/orders?q=BIN200')).body.rows.map((row:{id:number}) => row.id)).toContain(order.id);
  await post('/ops/orders', { ...line, studentId:body.studentId, tagNo:'BIN-200' }).expect(409);
  await agent.patch('/api/ops/orders/' + order.id + '/card').set('x-ej','1').send({ tagNo:'BIN100' }).expect(409);
  const edit = await agent.patch('/api/ops/orders/' + order.id + '/card').set('x-ej','1')
    .send({ lineCards:['BIN-100','BIN-100','BIN-300'] }).expect(200);
  expect(edit.body.basket_cards).toBe('BIN100, BIN300');
  await post('/ops/scan', { code:'BIN200' }).expect(404);
  expect((await post('/ops/scan', { code:'BIN300' }).expect(200)).body.id).toBe(order.id);
  await post('/ops/orders/' + order.id + '/deliver', { returnedCount:5, payMethod:'CASH' }).expect(200);
  await post('/ops/scan', { code:'BIN300' }).expect(404);
  const second = { ...body, tagNo:'', items:[{ ...line, tagNo:'BIN-300' }] };
  const results = await Promise.all([
    post('/ops/campus/orders', { ...second, requestId:'basket-cards-race-01' }),
    post('/ops/campus/orders', { ...second, requestId:'basket-cards-race-02' }),
  ]);
  expect(results.map(r=>r.status).sort()).toEqual([201,409]);
});
