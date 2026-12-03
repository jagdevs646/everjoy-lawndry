import { api } from './api';
import { kg, rupees, useLoad } from './lib';
import { ErrorNote, Loading } from './ui';
import type { managerMetrics } from '../server/manager-metrics';

type Metrics = Awaited<ReturnType<typeof managerMetrics>>;
type Campus = Metrics['campuses'][number];
const pct = (n:number|null) => n===null?'—':n.toLocaleString('en-IN')+'%';
const money = (n:number|null) => n===null?'—':rupees(n);

function Change({current,previous,unit=''}:{current:number|null;previous:number|null;unit?:string}) {
  if(current===null || previous===null) return <small>—</small>;
  const delta=Math.round((current-previous)*100)/100;
  return <small>{delta>0?'+':''}{delta.toLocaleString('en-IN')}{unit}</small>;
}

function CampusComparison({data}:{data:Metrics}) {
  return <section className="ad-card">
    <h2>Campus comparison</h2>
    <p className="muted small">Each change compares with {data.previousFrom} through {data.previousTo}. On-time rates use orders marked ready.</p>
    <div className="ledger-wrap flat"><table className="ledger fit"><thead><tr><th>Campus</th><th>Orders</th><th>Kg</th><th>On time</th><th>Complaints per 100 orders</th><th>Outstanding</th></tr></thead>
      <tbody>{data.campuses.map(c=><tr key={c.id}><td>{c.name}</td>
        <td>{c.current.orders}<Change current={c.current.orders} previous={c.previous.orders}/></td>
        <td>{kg(c.current.kg)}<Change current={c.current.kg} previous={c.previous.kg} unit=" kg"/></td>
        <td>{pct(c.current.on_time)}<Change current={c.current.on_time} previous={c.previous.on_time} unit=" pp"/></td>
        <td>{c.current.complaints_per_100??'—'}<Change current={c.current.complaints_per_100} previous={c.previous.complaints_per_100}/></td>
        <td>{money(c.current.due)}<Change current={c.current.due} previous={c.previous.due} unit=" ₹"/></td></tr>)}</tbody>
    </table></div>
  </section>;
}

function CampusPlans({campuses}:{campuses:Campus[]}) {
  return <>
    <section className="ad-card"><h2>Campus adoption and renewals</h2>
      <p className="muted small">Utilisation is the share of the current student list with an order this month. Claims count completed office activations.</p>
      <div className="ledger-wrap flat"><table className="ledger fit"><thead><tr><th>Campus</th><th>On list</th><th>Claimed</th><th>Awaiting claim</th><th>Ordered this month</th><th>Utilisation</th><th>Plans ending in 30 days</th><th>Codes expiring in 7 days</th></tr></thead>
        <tbody>{campuses.map(({id,name,roster:r})=><tr key={id}><td>{name}</td><td>{r.listed}</td><td>{r.claimed}</td><td>{r.unclaimed}</td><td>{r.ordered}</td><td>{pct(r.utilisation)}</td><td>{r.plans_ending}</td><td>{r.codes_expiring}</td></tr>)}</tbody>
      </table></div>
    </section>
    <section className="ad-card"><h2>Campus contracts and laundry volume</h2>
      <p className="muted small">Free service is valued at each campus’s current standard rates. Contract income and operating costs use the amounts in the campus directory, prorated across the contract days in this period through today. Margin per kg uses contract income less operating costs.</p>
      <div className="ledger-wrap flat"><table className="ledger fit"><thead><tr><th>Campus</th><th>Included kg</th><th>Free service value</th><th>Contract income</th><th>Contract kg</th><th>Income / kg</th><th>Cost / kg</th><th>Margin / kg</th></tr></thead>
        <tbody>{campuses.map(({id,name,current:c,economics:e})=><tr key={id}><td>{name}</td><td>{kg(c.included_kg)}</td><td>{rupees(c.equivalent)}{c.unpriced>0 && <small>{c.unpriced} orders missing prices</small>}</td><td>{money(e.contract)}</td><td>{kg(e.covered_kg)}</td><td>{money(e.income_per_kg)}</td><td>{money(e.cost_per_kg)}</td><td>{money(e.margin_per_kg)}</td></tr>)}</tbody>
      </table></div>
    </section>
  </>;
}

function IntakeHeatmap({slots}:{slots:number[][]}) {
  const days=['Mon','Tue','Wed','Thu','Fri','Sat','Sun'];
  const max=Math.max(...slots.flat());
  if(!max) return <section className="ad-card"><h2>Counter traffic</h2><p>No orders received in this period.</p></section>;
  return <section className="ad-card"><h2>Counter traffic</h2>
    <p className="muted small">Drop-offs by weekday and hour in each counter’s local time. Darker cells indicate more orders.</p>
    <div className="intake-heatmap" tabIndex={0} aria-label="Orders by weekday and hour"><table>
      <thead><tr><th scope="col">Day</th>{slots[0].map((_,h)=><th scope="col" key={h}>{String(h).padStart(2,'0')}</th>)}</tr></thead>
      <tbody>{slots.map((hours,d)=><tr key={days[d]}><th scope="row">{days[d]}</th>{hours.map((n,h)=><td key={h} style={{backgroundColor:n?`rgba(105,33,51,${0.1+0.85*n/max})`:undefined,color:n/max>0.55?'white':undefined}}>{n||'·'}</td>)}</tr>)}</tbody>
    </table></div>
  </section>;
}

export function ManagerStats({from,to,view}:{from:string;to:string;view:'operations'|'people'|'business'}) {
  const metrics=useLoad(()=>api<Metrics>('/admin/manager-metrics?'+new URLSearchParams({from,to})),[from,to]);
  const m=metrics.data;
  if(!m) return metrics.error?<ErrorNote error={metrics.error} retry={metrics.reload}/>:<Loading/>;
  return <>
    {view === 'business' && m.campuses.length>0 && <><CampusComparison data={m}/><CampusPlans campuses={m.campuses}/></>}
    <div className="ad-grid" hidden={view === 'people' || (view === 'business' && !m.retail)}>
      <section className="ad-card" hidden={view !== 'operations'}><h2>Order quality</h2>
        <dl className="month-facts"><div><dt>Cancelled orders</dt><dd>{m.quality.cancelled} <small>{pct(m.quality.cancelled_rate)}</small></dd></div>
          <div><dt>Corrected orders</dt><dd>{m.quality.corrected} <small>{pct(m.quality.corrected_rate)}</small></dd></div></dl>
      </section>
      {view === 'business' && m.retail && <section className="ad-card"><h2>Returning customers</h2>
        <dl className="month-facts"><div><dt>First order this period</dt><dd>{m.retail.new_customers}</dd></div>
          <div><dt>Ordered before this period</dt><dd>{m.retail.returning}</dd></div><div><dt>Repeat customer rate</dt><dd>{pct(m.retail.repeat_rate)}</dd></div></dl>
        <p className="muted small">Repeat customers placed at least two orders by the end of the period.</p>
        {m.retail.top.length>0 && <table className="mini-table"><thead><tr><th>Top customers</th><th>Orders</th><th>Billed</th></tr></thead>
          <tbody>{m.retail.top.map(c=><tr key={c.id}><td>{c.name}</td><td>{c.orders}</td><td>{money(c.billed)}</td></tr>)}</tbody></table>}
      </section>}
    </div>
    {view === 'operations' && <IntakeHeatmap slots={m.heatmap}/>}
    {view === 'people' && m.staff.length>0 && <section className="ad-card"><h2>Staff by workspace</h2>
      <div className="ledger-wrap flat"><table className="ledger fit"><thead><tr><th>Workspace</th><th>Person</th><th>Orders taken</th><th>Handed over</th></tr></thead>
        <tbody>{m.staff.map(s=><tr key={s.workspace_id+'-'+s.id}><td>{s.workspace}</td><td>{s.name}</td><td>{s.taken}</td><td>{s.handed_over}</td></tr>)}</tbody>
      </table></div>
    </section>}
  </>;
}
