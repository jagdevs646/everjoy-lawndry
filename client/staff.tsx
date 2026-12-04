import { translate, uiLocale } from './i18n';
import { LanguagePicker } from './language-picker';
import { CounterShiftClose } from './shift-close';
import { OfficeStudentForm, type ClaimCode } from './add-student';
import { InvoiceItems, InvoiceSummary, blankLine, type InvoiceLine, type InvoiceQuote } from './invoice';
import { FormEvent, KeyboardEvent, useEffect, useRef, useState } from 'react';
import { Announcement, Hostel, LaundryOffice, api, ApiError, Order, Service, Student, User } from './api';
import { selectedWorkspace, selectWorkspace } from './platform';
import { CustomersList, RetailCounter } from './retail-counter';
import { ChangePassword } from './auth';
import { go, kg, plural, requestId, rupees, toast, useAction, useFormAction, useLoad, useRoute, useScrollTop, when } from './lib';
import { ComplaintsBoard, CounterStudent, DefaultBasketCard, HandOver, OpsSettings, OrderSheet, serviceLine, StudentFacts, StudentLine, StudentSheet } from './ops';
import { CodeEntry, useSignRules } from './signoff';
import { Avatar, Brand, Button, Empty, ErrorNote, Field, Icon, IconName, Loading, PayPill, Scanner, Segmented, Sheet, isAwaiting, StatusPill, Stepper } from './ui';

type Summary = {
  today: { received: number; kg: number; clothes: number; delivered: number; collected: number };
  open: { received: number; washing: number; ready: number; late: number; unconfirmed?: number };
  laundry_offices?: LaundryOffice[];
  pending_students: number; room_changes: number; services: Service[]; open_complaints: number; dues: number; settings: OpsSettings; announcements: Announcement[];
};

export function StaffApp({ user, onSignOut, onUser, onAdmin }: { user: User; onSignOut: () => void; onUser: (u: User) => void; onAdmin?: () => void }) {
  const [location, setLocation] = useState(selectedWorkspace);
  const places = useLoad(() => api<{rows: {id:number; name:string; kind:'RETAIL'|'CAMPUS'; pending:number}[]}>('/access/workspaces'), [], {every:15_000});
  const rows = places.data?.rows;
  const current = rows?.find(w => String(w.id) === location);
  const choose = (id:number) => {
    const next=String(id);
    selectWorkspace(next);
    setLocation(next);
    window.location.hash='/';
  };
  useEffect(() => {
    if (!rows || current) return;
    if (rows.length===1) { selectWorkspace(String(rows[0].id)); setLocation(String(rows[0].id)); }
    else if (location) { selectWorkspace(''); setLocation(''); }
  }, [rows,current,location]);
  if (!rows) return places.error ? <ErrorNote error={places.error} retry={places.reload}/> : <Loading/>;
  if (!current) return <main className="sf-page workspace-chooser">
    <Brand sub={translate("Counter")}/><h1>{rows.length?translate("Where are you working?"):translate("No access yet")}</h1>
    {!rows.length && <p>{translate("Ask the admin to assign you a workspace.")}</p>}
    {rows.map(w=><Button key={w.id} block onClick={()=>choose(w.id)}>{w.name}{w.pending>0 && ' · '+w.pending+' pending'}</Button>)}
    <Button onClick={onSignOut}>{translate("Sign out")}</Button>
  </main>;
  return <CounterWorkspace key={current.id} {...{user,onSignOut,onUser,onAdmin}} retail={current.kind==='RETAIL'} locationPicker={
    <label className="counter-location">{translate("Working at")}{rows.length===1 ? <b>{current.name}</b> : <select value={current.id} onChange={e=>choose(Number(e.target.value))}>
        {rows.map(w=><option value={w.id} key={w.id}>{w.name}{w.pending>0?' · '+w.pending+' pending':''}</option>)}
      </select>}
    </label>
  }/>;
}

function CounterWorkspace({ user, onSignOut, onUser, onAdmin, locationPicker, retail }: {
  user: User; onSignOut: () => void; onUser: (u: User) => void; onAdmin?: () => void; locationPicker: React.ReactNode; retail:boolean;
}) {
  const parts = useRoute();
  const page = ['pickup', 'orders', 'students', 'issues'].includes(parts[0]) ? parts[0] : 'counter';
  const sum = useLoad(() => api<Summary>('/ops/summary'), [], { every: 30_000 });
  const [orderId, setOrderId] = useState<number | null>(null);
  const [studentId, setStudentId] = useState<number | null>(null);
  const [menu, setMenu] = useState(false);
  const [shiftOpen, setShiftOpen] = useState(false);
  const [retailOrder,setRetailOrder]=useState<Order|null>(null);
  const s = sum.data;
  useScrollTop(page);
  const isAdmin = user.role === 'ADMIN';
  const refresh = () => void sum.reload();

  return (
    <div className="sf-shell">
      <header className="sf-top">
        <Brand sub={translate("Counter")} />
        {locationPicker}
        {s && (
          <p className="sf-today" aria-label={translate("Today at the counter")}>
            <span><b>{s.today.received}</b>{" "}{translate("in")}</span>
            <span><b>{kg(s.today.kg)}</b></span>
            <span><b>{s.today.delivered}</b>{" "}{translate("out")}</span>
          </p>
        )}
        <button className="sf-user" onClick={() => setMenu(true)} aria-label={translate("Account menu")}><span className="avatar">{user.name.split(' ').map(x => x[0]).slice(0, 2).join('')}</span></button>
      </header>
      <main className="sf-main">
        {page === 'counter' && retail && (retailOrder ? <Created o={retailOrder} onNext={()=>setRetailOrder(null)} onOpen={()=>setOrderId(retailOrder.id)}/> :
          !s ? sum.error ? <ErrorNote error={sum.error} retry={sum.reload}/> : <Loading/> :
          <RetailCounter settings={s.settings} services={s.services} onCreated={order=>{setRetailOrder(order);refresh();}}/>)}
        {page === 'counter' && !retail && (s ? <Counter settings={s.settings} services={s.services} offices={s.laundry_offices ?? []}
          onCreated={refresh} openOrder={setOrderId} openStudent={setStudentId} pending={s.pending_students} notices={s.announcements} />
          : <div className="sf-page"><h1>{translate("New order")}</h1>{sum.error ? <ErrorNote error={sum.error} retry={sum.reload} /> : <Loading />}</div>)}
        {page === 'pickup' && <Pickup retail={retail} settings={s?.settings} onDone={refresh} openOrder={setOrderId} isAdmin={isAdmin} />}
        {page === 'orders' && <Orders retail={retail} summary={s} onChanged={refresh} openOrder={setOrderId} />}
        {page === 'students' && retail && <div className="sf-page"><CustomersList openOrder={setOrderId}/></div>}
        {page === 'students' && !retail && <Students openStudent={setStudentId} pending={s?.pending_students ?? 0} roomChanges={s?.room_changes ?? 0} />}
        {page === 'issues' && <div className="sf-page"><h1>{translate("Complaints")}</h1><ComplaintsBoard onOpenOrder={setOrderId} /></div>}
      </main>
      <nav className="sf-tabs" aria-label={translate("Counter")}>
        <Tab to="" icon="plus" label={translate("New order")} on={page === 'counter'} />
        <Tab to="pickup" icon="scan" label={translate("Pickup")} on={page === 'pickup'} badge={s?.open.ready} />
        <Tab to="orders" icon="washer" label={translate("Orders")} on={page === 'orders'} badge={s?.open.late} alert />
        <Tab to="students" icon="users" label={retail?translate("Customers"):translate("Students")} on={page === 'students'} badge={(s?.pending_students ?? 0) + (s?.room_changes ?? 0)} />
        <Tab to="issues" icon="help" label={translate("Issues")} on={page === 'issues'} badge={s?.open_complaints} />
        {/* Computer only: today's numbers and the account, under the menu */}
        {s && (
          <div className="sf-side-stats" aria-label={translate("Counter today")}>
            <h2>{translate("Today")}</h2>
            <dl>
              <div><dt>{translate("Taken in")}</dt><dd>{s.today.received}</dd></div>
              <div><dt>{translate("Weight")}</dt><dd>{kg(s.today.kg)}</dd></div>
              <div><dt>{translate("Handed back")}</dt><dd>{s.today.delivered}</dd></div>
            </dl>
            <h2>{translate("Now")}</h2>
            <dl>
              <div><dt>{translate("Received")}</dt><dd>{s.open.received}</dd></div>
              <div><dt>{translate("Washing")}</dt><dd>{s.open.washing}</dd></div>
              <div><dt>{translate("On the shelf")}</dt><dd>{s.open.ready}</dd></div>
              <div className={s.open.late ? 'late' : ''}><dt>{translate("Late")}</dt><dd>{s.open.late}</dd></div>
            </dl>
          </div>
        )}
        <button type="button" className="sf-side-user" onClick={() => setMenu(true)}>
          <span className="avatar">{user.name.split(' ').map(x => x[0]).slice(0, 2).join('')}</span>
          <span><b>{user.name}</b><small>{isAdmin ? translate("Admin") : translate("Staff")}, {user.login_id}</small></span>
        </button>
      </nav>
      {orderId && <OrderSheet id={orderId} isAdmin={isAdmin} payFirst={s?.settings.pay_before_pickup ?? true} close={() => setOrderId(null)} onChanged={refresh} />}
      {studentId && <StudentSheet id={studentId} isAdmin={isAdmin} close={() => setStudentId(null)} onChanged={refresh} onOpenOrder={id => { setStudentId(null); setOrderId(id); }} />}
      {shiftOpen && <CounterShiftClose close={() => setShiftOpen(false)} />}
      {menu && (
        <Sheet title={user.name} onClose={() => setMenu(false)} size="sm">
          <div className="stack">
            <LanguagePicker />
            <p className="muted">{translate("Signed in as")}{" "}{user.login_id}</p>
            <details className="pw-details"><summary>{translate("Change password")}</summary><ChangePassword user={user} onDone={u => { onUser(u); setMenu(false); }} /></details>
            <a className="btn btn-quiet btn-block" href="guide/staff.html"><Icon name="help" size={18} />{translate("Guide for staff and admin")}</a>
            <Button block icon="rupee" onClick={() => { setMenu(false); setShiftOpen(true); }}>{translate("Close shift")}</Button>
            {onAdmin && <Button block icon="chart" onClick={() => { setMenu(false); onAdmin(); }}>{translate("Back to admin office")}</Button>}
            <Button block tone="danger" icon="logout" onClick={onSignOut}>{translate("Sign out")}</Button>
          </div>
        </Sheet>
      )}
    </div>
  );
}

function Tab({ to, icon, label, on, badge, alert }: { to: string; icon: IconName; label: string; on: boolean; badge?: number; alert?: boolean }) {
  return (
    <a href={`#/${to}`} className={on ? 'on' : ''} aria-current={on ? 'page' : undefined}>
      <span className="tab-icon"><Icon name={icon} size={24} />{!!badge && <i className={`dot-badge${alert ? ' alert' : ''}`}>{badge > 99 ? '99+' : badge}</i>}</span>
      {translate(label)}
    </a>
  );
}

/* --------------------------------------------------------------- counter */

type Quote = InvoiceQuote & { expected_at:string; cooldown_override_until?: string | null };
/** The server's answer when an order is over a free limit: remove kg, or (if allowed) charge for them. */
type OverLimit = { lineIndex:number; code: 'OVER_LIMIT'; extra_kg: number; keep_kg: number; can_charge: boolean; extra_charge?: number; rate?: number };

function Counter({ settings, services, offices, onCreated, openOrder, openStudent, pending, notices }: { settings?: OpsSettings; services: Service[]; offices: LaundryOffice[]; onCreated: () => void; openOrder: (id: number) => void; openStudent: (id: number) => void; pending: number; notices: Announcement[] }) {
  const [student, setStudent] = useState<CounterStudent | null>(null);
  const [created, setCreated] = useState<Order | null>(null);
  const officeKey = 'ej-laundry-office-' + selectedWorkspace();
  const [officeChoice, setOfficeChoice] = useState(() => {
    try { return sessionStorage.getItem(officeKey) ?? ''; } catch { return ''; }
  });
  const office = offices.length === 1 ? offices[0] : offices.find(row => String(row.id) === officeChoice);
  function chooseOffice(value: string) {
    setOfficeChoice(value);
    setStudent(null);
    try { sessionStorage.setItem(officeKey, value); } catch { /* storage unavailable */ }
  }
  if (created) return <Created o={created} onNext={() => { setCreated(null); setStudent(null); }} onOpen={() => openOrder(created.id)} />;
  return (
    <div className="sf-page counter">
      <header className="intake-heading"><h1>{translate("New order")}</h1></header>
      {!!offices.length && <div className="intake-office">
        <Icon name="building" size={22} />
        {offices.length > 1 && !student ? <Field label={translate("Drop-off office")} hint={office?.location}>
          <select value={String(office?.id ?? '')} onChange={event => chooseOffice(event.target.value)}>
            <option value="">{translate("Choose a laundry office")}</option>
            {offices.map(row => <option value={row.id} key={row.id}>{row.name}</option>)}
          </select>
        </Field> : <div><small>{translate("Drop-off office")}</small><strong>{office?.name}</strong><p>{office?.location}</p></div>}
      </div>}
      {offices.length > 0 && !office ? <p className="muted">{translate("Choose the office where you are taking laundry.")}</p> : !student ? (
          <div className="counter-cols intake-start">
            <section className="counter-find">
              <h2>{translate("Find a student")}</h2>
              <p className="muted">{translate("Scan their Everjoy QR or search by ID card, name or room.")}</p>
              <FindStudent key={office?.id} officeId={office?.id} onFound={setStudent} />
            </section>
            {(pending > 0 || notices.length > 0) &&
            <div className="counter-side">
              {pending > 0 && <button className="sf-callout" onClick={() => go('students')}><Icon name="card" />{plural(pending, 'student')}{" "}{translate("waiting for approval")}<Icon name="next" size={18} /></button>}
              {notices.map(n => <p key={n.id} className="sf-notice"><Icon name="megaphone" size={18} /><span><b>{n.title}</b> {n.body}</span></p>)}
            </div>}
          </div>
      ) : (
        <OrderForm student={student} officeId={office?.id} settings={settings} services={services} onChangeStudent={() => setStudent(null)} onStudent={setStudent}
          onCreated={o => { setCreated(o); onCreated(); }} openOrder={openOrder} openStudent={openStudent} />
      )}
    </div>
  );
}

function FindStudent({ officeId, onFound }: { officeId?: number; onFound: (s: CounterStudent) => void }) {
  const [code, setCode] = useState('');
  const [scan, setScan] = useState(false);
  const [suggestions, setSuggestions] = useState<Student[] | null>(null);
  const { busy, error, setError, submit } = useFormAction();
  const input = useRef<HTMLInputElement>(null);
  const lookupVersion = useRef(0);
  useEffect(() => {
    input.current?.focus();
    return () => { lookupVersion.current++; };
  }, []);
  const officeQuery = officeId ? `&laundryOfficeId=${officeId}` : '';
  const lookup = async (value = code) => {
    if (!value.trim()) return;
    const version = ++lookupVersion.current;
    setSuggestions(null);
    const r = await submit(() => api<{ student: CounterStudent | null; suggestions: Student[] }>(`/ops/students/lookup?code=${encodeURIComponent(value)}${officeQuery}`));
    if (!r || version !== lookupVersion.current) return;
    if (r.student) onFound(r.student);
    else { setSuggestions(r.suggestions); if (!r.suggestions.length) setError(translate("No student with ID “{value1}”. Ask them to register on the website first.", { value1: value })); }
  };
  const pick = async (id: number) => {
    const version = ++lookupVersion.current;
    const r = await submit(() => api<CounterStudent>(`/ops/students/${id}?dropoff=1${officeQuery}`));
    if (r && version === lookupVersion.current) onFound(r);
  };
  return (
    <div className="find">
      <form className="find-row" onSubmit={(e: FormEvent) => { e.preventDefault(); void lookup(); }}>
        <label className="sr-only" htmlFor="idcard">{translate("ID card no., name or room")}</label>
        <input id="idcard" ref={input} className="find-input" value={code} onChange={e => { setCode(e.target.value); setSuggestions(null); setError(''); }}
          placeholder={translate("ID card no., name or room")} autoCapitalize="characters" autoComplete="off" spellCheck={false} enterKeyHint="search" />
        <Button tone="primary" size="lg" busy={busy} icon="search" aria-label={translate("Find student")} />
        <Button size="lg" type="button" icon="camera" onClick={() => setScan(!scan)} aria-label={scan ? translate("Close camera") : translate("Scan ID card")} className={scan ? 'on' : ''} />
      </form>
      {scan && <Scanner hint={translate("Point at the ID card barcode or the student’s ID QR")} onResult={t => { setScan(false); setCode(t.replace(/^EJS:/, '')); void lookup(t); }} />}
      {error && <ErrorNote error={error} />}
      {suggestions && suggestions.length > 0 && (
        <ul className="suggest">
          {suggestions.map(s => (
            <li key={s.id}><button onClick={() => pick(s.id)}>
              <b>{s.name}</b><span>{s.id_card_no}, {s.hostel_name}{translate(", room")}{" "}{s.room_no}</span>
              {s.status !== 'ACTIVE' && <span className={`pill acc-${s.status.toLowerCase()}`}>{s.status === 'PENDING' ? translate("Not approved") : s.status.toLowerCase()}</span>}
            </button></li>
          ))}
        </ul>
      )}

    </div>
  );
}

function OrderForm({ student, officeId, settings, services, onChangeStudent, onStudent, onCreated, openOrder, openStudent }: {
  student: CounterStudent; officeId?: number; settings?: OpsSettings; services: Service[]; onChangeStudent: () => void; onStudent: (s: CounterStudent) => void; onCreated: (o: Order) => void; openOrder: (id: number) => void; openStudent: (id: number) => void;
}) {
  const [items,setItems]=useState<InvoiceLine[]>([blankLine(services[0]?.id)]);
  const [express, setExpress] = useState(false);
  const [note, setNote] = useState('');
  const [tag, setTag] = useState('');
  const [acceptExtra, setAcceptExtra] = useState(false);
  const [cooldown, setCooldown] = useState(student.cooldown);
  const [overrideUntil, setOverrideUntil] = useState<string>();
  const [quote, setQuote] = useState<Quote | null>(null);
  const [quoteError, setQuoteError] = useState('');
  const [over, setOver] = useState<OverLimit | null>(null);
  const rid = useRef(requestId());
  const { busy, error, setError, submit } = useFormAction();
  const approve = useAction();
  const hosteler=student.plan.hosteler;
  const c=items.reduce((total,line)=>total+line.clothesCount,0);
  const w=items.reduce((total,line)=>total+line.weightKg,0);
  const ready=items.every(line=>{
    const service=services.find(row=>row.id===line.serviceId);
    return service && line.clothesCount>0 && (service.unit!=='KG' || line.weightKg>0) && (!service.garment_rates?.length || !!line.garment);
  });
  const cardNeeded=!!settings?.card_required;
  const cardMissing = cardNeeded && items.some(line => !line.tagNo?.trim() && !tag);
  const cooldownBlocked = !!cooldown && overrideUntil !== cooldown.until;
  const body = () => ({ studentId:student.id,laundryOfficeId:officeId,items,express,acceptExtra,tagNo:tag,cooldownOverrideUntil:overrideUntil });
  const quoteKey=JSON.stringify(body());
  const [pricedKey,setPricedKey]=useState('');
  const [refreshQuote,setRefreshQuote]=useState(0);
  const showCooldown = (e: ApiError) => {
    setCooldown({ until: e.details!.cooldown_until, timezone: e.details!.timezone });
    setOverrideUntil(undefined);
  };
  useEffect(()=>{
    let current=true;
    setQuote(null); setOver(null); setQuoteError('');
    if(!ready || student.status!=='ACTIVE') return;
    const timer=setTimeout(()=>{
      api<Quote>('/ops/campus/quote',{body:JSON.parse(quoteKey)}).then(r=>{
        if(current){
          setQuote(r);
          setPricedKey(quoteKey);
          if (!r.cooldown_override_until) setCooldown(null);
        }
      }).catch((e:ApiError)=>{
        if(!current) return;
        if (e.details?.code === 'STUDENT_COOLDOWN') { showCooldown(e); return; }
        if(e.details?.code==='OVER_LIMIT') setOver(e.details as OverLimit);
        setQuoteError(e.message);
      });
    },250);
    return ()=>{current=false;clearTimeout(timer);};
  },[quoteKey,ready,student.status,refreshQuote]);
  useEffect(() => {
    if (!cooldown) return;
    const timer = window.setInterval(() => {
      if (Date.parse(cooldown.until) > Date.now()) return;
      window.clearInterval(timer);
      setCooldown(null);
      setOverrideUntil(undefined);
      setRefreshQuote(n => n + 1);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [cooldown]);

  const take = async (e: FormEvent) => {
    e.preventDefault();
    if (cooldownBlocked || !quote || pricedKey !== quoteKey || !!quoteError || cardMissing) return;
    const o = await submit(async () => {
      try {
        return await api<Order>('/ops/campus/orders', { body: { ...body(), note, quotedAmount:quote?.amount, requestId: rid.current } });
      } catch (e) {
        if (e instanceof ApiError && e.details?.code==='PRICE_CHANGED') {
          setQuote(null);
          setRefreshQuote(n=>n+1);
        }
        if (e instanceof ApiError && e.details?.code === 'STUDENT_COOLDOWN') {
          setQuote(null);
          showCooldown(e);
        }
        throw e;
      }
    });
    if (o) { rid.current = requestId(); onCreated(o); }
  };
  const approveNow = async () => {
    const r = await approve.run(() => api<CounterStudent>(`/ops/students/${student.id}/review`, { body: { decision: 'APPROVE' } }), translate("{value1} approved", { value1: student.name }));
    if (r) onStudent(r);
  };
  const keepWithin = () => { if (!over) return; setItems(items.map((line,i)=>i===over.lineIndex ? {...line,weightKg:over.keep_kg} : line)); setError(''); };
  const blocked = student.status !== 'ACTIVE';
  const walkIn = student.kind === 'WALKIN';
  return (
    <form className="order-form" onSubmit={take}>
      <div className="who intake-student">
        <StudentLine o={{ student_name: student.name, id_card_no: walkIn ? 'walk-in' : student.id_card_no, hostel_name: walkIn ? student.mobile : student.hostel_name, room_no: walkIn ? '-' : student.room_no, mobile: student.mobile, student_photo: student.photo }} photoSize={56} />
        <div className="who-actions">
          <Button size="sm" type="button" onClick={() => openStudent(student.id)}>{translate("Details")}</Button>
          <Button size="sm" type="button" icon="swap" onClick={onChangeStudent}>{translate("Change")}</Button>
        </div>
      </div>
      {!hosteler && <p className="plan-line"><Icon name="alert" size={16} />{translate(student.plan.label)}.</p>}
      {hosteler && <p className="who-usage">{translate("This month:")}{" "}{plural(student.usage.orders, 'order')}, {kg(student.usage.kg)}{student.usage.kg_limit ? translate(" of {value1}", { value1: kg(student.usage.kg_limit) }) : ''}. {student.open.length ? translate("{value1} in progress.", { value1: plural(student.open.length, 'order') }) : translate("Nothing in progress.")}</p>}
      {student.open.length > 0 && (
        <ul className="who-open">
          {student.open.map(o => <li key={o.id}><button type="button" onClick={() => openOrder(o.id)}><b>{o.basket_cards || o.tag_no || o.order_no}</b><span>{o.service_name ? `${o.service_name}, ` : ''}{o.clothes_count}{" "}{translate("clothes")}</span><StatusPill status={o.status} /></button></li>)}
        </ul>
      )}
      {cooldown && <div className="approve-box">
        <p role="status"><b>{translate("Student cooldown")}</b>{" "}{translate("· Next drop-off from")}{" "}{new Date(cooldown.until).toLocaleString(uiLocale(), {
          timeZone: cooldown.timezone, dateStyle: 'medium', timeStyle: 'short',
        })}{" "}{translate("(campus time).")}</p>
        <label className="select-all cooldown-override">
          <input type="checkbox" checked={!cooldownBlocked} onChange={e => {
            setOverrideUntil(e.target.checked ? cooldown.until : undefined);
            setError('');
          }} />{translate("Accept this order during cooldown")}</label>
      </div>}

      {blocked ? (
        student.status === 'PENDING' ? (
          <div className="approve-box">
            <p><b>{translate("Not approved yet.")}</b>{" "}{translate("Match the ID card with the university portal, then approve to take the order.")}</p>
            <StudentFacts s={student} />
            <Button tone="good" size="lg" block icon="check" busy={approve.busy} type="button" onClick={approveNow}>{translate("Details match, approve")}</Button>
            <Button block type="button" onClick={() => openStudent(student.id)}>{translate("Reject or edit")}</Button>
          </div>
        ) : <ErrorNote error={translate("This account is {value1}{value2}. Orders cannot be taken.", { value1: student.status.toLowerCase(), value2: student.review_note ? `: ${student.review_note}` : '' })} />
      ) : !services.length ? <ErrorNote error={translate("No services are available in this workspace.")} /> : (
        <>
          <div className="of-cols">
          <div className="of-fields">
          <InvoiceItems services={services} items={items} onChange={lines=>{setItems(lines);setAcceptExtra(false);}}
            basket={<DefaultBasketCard value={tag} onChange={setTag} required={cardNeeded} />} />
          <div className="intake-options">
          {settings?.express_enabled && (
            <Segmented label={translate("Speed")} value={express ? 'EXPRESS' : 'REGULAR'} onChange={v => setExpress(v === 'EXPRESS')} options={[{ value: 'REGULAR', label: 'Regular' }, { value: 'EXPRESS', label: `Express, ${rupees(settings.express_fee)}` }]} />
          )}
          <details className="note-details" open={!!note}>
            <summary>{translate("Add a note")}</summary>
            <input value={note} onChange={e => setNote(e.target.value)} placeholder={translate("e.g. 1 blanket, white kurta wash separately")} maxLength={200} aria-label={translate("Note")} />
          </details>
          </div>
          </div>

          <div className="of-side">
          {over ? (
            <div className="over-choice" role="group" aria-label={translate("Over the free limit")}>
              <p><Icon name="alert" size={18} /><span>{quoteError}</span></p>
              <div className="over-options">
                {over.keep_kg > 0 && (
                  <button type="button" onClick={keepWithin}>
                    <b>{translate("Take back")}{" "}{kg(over.extra_kg)}</b>
                    <small>{translate("Student keeps some clothes. Order stays free at")}{" "}{kg(over.keep_kg)}.</small>
                  </button>
                )}
                {over.can_charge && (
                  <button type="button" className="pay" onClick={() => setAcceptExtra(true)}>
                    <b>{translate("Charge")}{" "}{rupees(over.extra_charge)}</b>
                    <small>{kg(over.extra_kg)}{" "}{translate("extra at")}{" "}{rupees(over.rate)}{translate("/kg, paid at pickup.")}</small>
                  </button>
                )}
              </div>
            </div>
          ) : (
            <>
              {quoteError && <ErrorNote error={quoteError}/>}
              <InvoiceSummary quote={quote && pricedKey===quoteKey ? quote : null}/>
              {acceptExtra && <button type="button" className="link-btn" onClick={()=>setAcceptExtra(false)}>{translate("Change extra weight")}</button>}
            </>
          )}
          {error && <ErrorNote error={error} />}
          <div className="intake-checkout">
            <span>{plural(c, 'piece')}{w ? ` · ${kg(w)}` : ''}</span>
            {quote && pricedKey === quoteKey && <small>{translate("Ready by")}{" "}{when(quote.expected_at, 'short')}</small>}
            <Button tone="primary" size="lg" block busy={busy} disabled={cooldownBlocked || !quote || pricedKey!==quoteKey || !!quoteError || cardMissing}>{translate("Take order")}</Button>
          </div>
          </div>
          </div>
        </>
      )}
    </form>
  );
}

function Created({ o, onNext, onOpen }: { o: Order; onNext: () => void; onOpen: () => void }) {
  const next = useRef<HTMLButtonElement>(null);
  const retail = o.customer_type === 'NON_STUDENT';
  const rules = useSignRules();
  const [signed, setSigned] = useState(false);
  // When the student must sign, don't put the focus on "Next student".
  useEffect(() => { if (!rules.sign_dropoff || o.customer_kind === 'WALKIN') next.current?.focus(); }, [rules.sign_dropoff, o.customer_kind]);
  return (
    <div className="sf-page created" role="status">
      {o.tag_no ? <>
        <p className="created-label">{o.basket_cards ? translate("Basket cards assigned") : translate("Basket card assigned")}</p>
        <p className={`created-no${o.basket_cards ? ' multi-basket' : ''}`}>{o.basket_cards || o.tag_no}</p>
        <p className="created-sub">{translate("Order no.")}{" "}{o.order_no}</p>
      </> : <>
        <p className="created-label">{translate("Order taken. Write this on the bag tag:")}</p>
        <p className="created-no">{o.order_no}</p>
      </>}
      <p className="created-meta">{o.student_name}{retail ? ` · ${o.mobile || ''}` : translate(", room {value1}", { value1: o.room_no })}. {serviceLine(o)}: {plural(o.clothes_count, 'piece')}{Number(o.weight_kg) > 0 ? `, ${kg(o.weight_kg)}` : ''}{o.amount ? `. ${rupees(o.amount)} ${o.payment_status==='PAID'?'paid by '+(o.paid_method || o.intake_mode):'due at pickup'}` : ''}.</p>
      <p className="created-sub">{o.customer_kind === 'WALKIN' ? translate("Walk-in: tell them the order no. They show it at pickup.") : retail ? translate("The digital slip is on the customer’s phone.") : translate("The digital slip is already on the student’s phone.")}</p>
      {rules.sign_dropoff && o.customer_kind !== 'WALKIN' && !signed && <CodeEntry o={o} kind="DROPOFF" onDone={() => setSigned(true)} />}
      {signed && <div className="code-done"><Icon name="check" size={22} /><span><b>{translate("Confirmed by the")}{" "}{retail?translate("customer"):translate("student")}</b><small>{translate("They gave the code from their phone.")}</small></span></div>}
      <Button ref={next} tone={rules.sign_dropoff && !signed && o.customer_kind !== 'WALKIN' ? 'quiet' : 'primary'} size="lg" block icon="plus" onClick={onNext}>{rules.sign_dropoff && !signed && o.customer_kind !== 'WALKIN' ? translate("Next {value1} (not confirmed yet)", { value1: retail?'customer':'student' }) : retail?translate("Next customer"):translate("Next student")}</Button>
      <Button block onClick={onOpen}>{translate("Open this order")}</Button>
    </div>
  );
}

/* ----------------------------------------------------------------- pickup */

function Pickup({ retail, settings, onDone, openOrder, isAdmin }: { retail:boolean; settings?: OpsSettings; onDone: () => void; openOrder: (id: number) => void; isAdmin?: boolean }) {
  const [code, setCode] = useState('');
  const [scan, setScan] = useState(true);
  const [found, setFound] = useState<Order | null>(null);
  const [handed, setHanded] = useState<Order | null>(null);
  const { busy, error, setError, submit } = useFormAction();
  const [q, setQ] = useState('');
  const ready = useLoad(() => api<{ rows: Order[]; total: number }>(`/ops/orders?status=READY&limit=100${q ? `&q=${encodeURIComponent(q)}` : ''}`), [q, handed?.id], { every: 30_000 });
  const lookup = async (value: string) => {
    if (!value.trim()) return;
    setScan(false);
    const r = await submit(() => api<Order>('/ops/scan', { body: { code: value } }));
    if (r) { setFound(r); setCode(''); }
  };
  const reset = () => { setFound(null); setHanded(null); setError(''); setScan(true); };

  if (handed) return (
    <div className="sf-page created" role="status">
      <p className="created-label">{translate("Handed over")}</p>
      <p className="created-no">{handed.order_no}</p>
      <p className="created-meta">{handed.student_name}: {plural(handed.returned_count ?? 0, 'piece')}{" "}{translate("returned")}{handed.payment_status === 'PAID' ? translate(", {value1} received", { value1: rupees(handed.amount) }) : ''}.</p>
      <Button tone="primary" size="lg" block icon="scan" onClick={reset}>{translate("Scan next slip")}</Button>
    </div>
  );

  return (
    <div className="sf-page pickup">
      <h1>{translate("Pickup")}</h1>
      {!found ? (
        <>
          {scan ? <Scanner hint={retail?translate("Scan the QR on the customer’s slip"):translate("Scan the QR on the student’s slip")} onResult={lookup} /> : <Button size="lg" block icon="camera" onClick={() => setScan(true)}>{translate("Scan slip QR")}</Button>}
          <form className="find-row" onSubmit={e => { e.preventDefault(); void lookup(code); }}>
            <label className="sr-only" htmlFor="orderno">{translate("Order number")}</label>
            <input id="orderno" className="find-input upper" value={code} onChange={e => setCode(e.target.value)} placeholder={translate("or type card no. (A1002) or order no.")} autoCapitalize="characters" autoComplete="off" spellCheck={false} />
            <Button tone="primary" size="lg" busy={busy} icon="search" aria-label={translate("Find order")} />
          </form>
          {error && <ErrorNote error={error} />}
          <h2 className="sub">{translate("Ready for pickup")}{" "}{ready.data ? `(${ready.data.total})` : ''}</h2>
          <input className="filter-input" value={q} onChange={e => setQ(e.target.value)} placeholder={retail?translate("Filter by name, mobile or order no."):translate("Filter by name, room or ID")} aria-label={translate("Filter ready orders")} />
          {!ready.data ? <Loading /> : !ready.data.rows.length ? <Empty icon="check" title={translate("Nothing waiting")}>{translate("Orders marked ready show up here.")}</Empty> : (
            <ul className="order-rows">
              {ready.data.rows.map(o => <OrderRow key={o.id} o={o} onOpen={() => { setFound(null); void lookup(o.order_no); }} />)}
            </ul>
          )}
        </>
      ) : (
        <div className="stack">
          <div className="pick-head">
            {found.tag_no && <span className={`pick-no card-no${found.basket_cards ? ' multi-basket' : ''}`}>{found.basket_cards || found.tag_no}</span>}
            <span className={found.tag_no ? 'pick-sub' : 'pick-no'}>{found.order_no}</span>
            <StatusPill status={found.status} late={found.late} />
            <PayPill o={found} />
          </div>
          {found.status === 'DELIVERED' ? (
            <div className="stop-box"><Icon name="alert" size={28} /><b>{translate("Already handed over")}</b><p>{when(found.delivered_at, 'short')}{" "}{translate("by")}{" "}{found.delivered_by_name}{translate(". Do not give clothes again.")}</p></div>
          ) : found.status === 'CANCELLED' ? (
            <div className="stop-box"><Icon name="x" size={28} /><b>{translate("This order was cancelled")}</b><p>{found.cancel_reason}</p></div>
          ) : (
            <>
              <div className={`verify${found.via !== 'QR' ? ' strict' : ''}`}>
                <StudentLine o={found} photoSize={96} />
                <p>{found.customer_type==='NON_STUDENT' ? translate("Match the order number, customer name and mobile before handover.") : found.via === 'QR' ? translate("Slip QR verified. Check the face matches the photo and the ID card.")
                  : found.via === 'CARD' ? translate("Found by card {value1}: check the person matches the photo and their ID card before handing over.", { value1: found.matched_card || found.tag_no })
                  : translate("Typed order no.: check the student’s physical ID card before handing over.")}</p>
              </div>
              <HandOver o={found} payFirst={settings?.pay_before_pickup ?? true} isAdmin={isAdmin} onDone={o => { setHanded(o); onDone(); }} />
            </>
          )}
          <Button block onClick={() => openOrder(found.id)}>{translate("Order details")}</Button>
          <Button tone="plain" block onClick={reset}>{translate("Scan another")}</Button>
        </div>
      )}
    </div>
  );
}

function OrderRow({ o, onOpen, selectable, selected, onSelect }: { o: Order; onOpen: () => void; selectable?: boolean; selected?: boolean; onSelect?: (on: boolean) => void }) {
  return (
    <li className={`order-row${selected ? ' sel' : ''}${o.late ? ' late' : ''}`}>
      {selectable ? <label className="row-check"><input type="checkbox" checked={!!selected} onChange={e => onSelect?.(e.target.checked)} aria-label={translate("Select {value1}", { value1: o.order_no })} /></label>
        : onSelect && <span className="row-check lock" title={translate("Waiting for the student’s code")}><Icon name="lock" size={18} /></span>}
      <button onClick={onOpen}>
        <span className="or-no">{o.tag_no ? <span className="card-no">{o.basket_cards || o.tag_no}</span> : o.order_no}{o.tag_no && <small>{o.order_no}</small>}</span>
        <span className="or-who"><b>{o.student_name}</b><small>{o.customer_type==='NON_STUDENT'?<>{translate("Non-student ·")}{" "}{o.mobile}</>:<>{o.hostel_name}{translate(", room")}{" "}{o.room_no}</>}</small></span>
        <span className="or-load">{o.clothes_count}<small>{translate("pcs")}</small></span>
        <span className="or-load">{Number(o.weight_kg).toFixed(1)}<small>{translate("kg")}</small></span>
        <span className="or-state"><StatusPill status={o.status} late={o.late} awaiting={isAwaiting(o)} />{o.payment_status === 'DUE' && <PayPill o={o} />}<small>{o.status === 'READY' ? translate("since {value1}", { value1: when(o.ready_at, 'time') }) : translate("due {value1}", { value1: when(o.expected_at, 'short') })}</small></span>
      </button>
    </li>
  );
}

/* ----------------------------------------------------------------- orders */

const LANES = [
  { key: 'RECEIVED', label: 'Received' },
  { key: 'WASHING', label: 'Washing' },
  { key: 'READY', label: 'Ready' },
  { key: 'LATE', label: 'Late' },
] as const;
type Lane = typeof LANES[number]['key'];

function Orders({ retail, summary, onChanged, openOrder }: { retail:boolean; summary?: Summary; onChanged: () => void; openOrder: (id: number) => void }) {
  const [lane, setLane] = useState<Lane>('RECEIVED');
  const [q, setQ] = useState('');
  const [sel, setSel] = useState<Set<number>>(new Set());
  const list = useLoad(() => api<{ rows: Order[]; total: number }>(`/ops/orders?status=${lane}&limit=300${q ? `&q=${encodeURIComponent(q)}` : ''}`), [lane, q], { every: 30_000 });
  const { busy, run } = useAction();
  useEffect(() => setSel(new Set()), [lane, q]);
  const counts: Record<Lane, number | undefined> = { RECEIVED: summary?.open.received, WASHING: summary?.open.washing, READY: summary?.open.ready, LATE: summary?.open.late };
  const rows = list.data?.rows ?? [];
  const move = async (status: 'WASHING' | 'READY' | 'RECEIVED') => {
    const ids = [...sel];
    const r = await run(() => api<{ changed: number }>('/ops/orders/status', { body: { ids, status } }));
    if (r) { toast(translate("{value1} moved to {value2}{value3}", { value1: plural(r.changed, 'order'), value2: status === 'READY' ? 'Ready' : status.toLowerCase(), value3: status === 'READY' && !retail ? '. Students were notified.' : '' })); setSel(new Set()); void list.reload(); onChanged(); }
  };
  // Orders the student has not confirmed with the code stay where they are: they can't be selected to move.
  const movable = rows.filter(r => !isAwaiting(r));
  const allOn = movable.length > 0 && movable.every(r => sel.has(r.id));
  const nextFor: Record<Lane, ('WASHING' | 'READY' | 'RECEIVED')[]> = { RECEIVED: ['WASHING', 'READY'], WASHING: ['READY'], READY: ['WASHING'], LATE: ['WASHING', 'READY'] };

  return (
    <div className="sf-page orders">
      <h1>{translate("Orders")}</h1>
      <div className="lanes" role="tablist" aria-label={translate("Order status")}>
        {LANES.map(l => (
          <button key={l.key} role="tab" aria-selected={lane === l.key} className={`${lane === l.key ? 'on' : ''} lane-${l.key.toLowerCase()}`} onClick={() => setLane(l.key)}>
            <b>{counts[l.key] ?? '–'}</b>{translate(l.label)}
          </button>
        ))}
      </div>
      <div className="orders-tools">
        <input className="filter-input" value={q} onChange={e => setQ(e.target.value)} placeholder={retail?translate("Search order no., name or mobile"):translate("Search order no., name, room or ID")} aria-label={translate("Search orders")} />
        {movable.length > 0 && <label className="select-all"><input type="checkbox" checked={allOn} onChange={e => setSel(e.target.checked ? new Set(movable.map(r => r.id)) : new Set())} />{translate("Select all")}</label>}
      </div>
      {!list.data ? (list.error ? <ErrorNote error={list.error} retry={list.reload} /> : <Loading />) : !rows.length ? <Empty icon="washer" title={lane === 'LATE' ? translate("Nothing is late") : translate("No orders in {value1}", { value1: lane.toLowerCase() })} /> : (
        <ul className="order-rows">
          {rows.map(o => <OrderRow key={o.id} o={o} onOpen={() => openOrder(o.id)} selectable={!isAwaiting(o)} selected={sel.has(o.id)} onSelect={on => { const n = new Set(sel); if (on) n.add(o.id); else n.delete(o.id); setSel(n); }} />)}
        </ul>
      )}
      {sel.size > 0 && (
        <div className="bulk-bar" role="region" aria-label={translate("Bulk actions")}>
          <span>{sel.size}{" "}{translate("selected")}</span>
          {nextFor[lane].map(s => <Button key={s} tone={s === 'READY' ? 'primary' : 'quiet'} busy={busy} onClick={() => move(s)}>{s === 'READY' ? translate("Mark ready") : s === 'WASHING' ? translate("Move to washing") : translate("Back to received")}</Button>)}
        </div>
      )}
    </div>
  );
}

/* --------------------------------------------------------------- students */

function Students({ openStudent, pending, roomChanges }: { openStudent: (id: number) => void; pending: number; roomChanges: number }) {
  const [view, setView] = useState<'PENDING' | 'ROOMS' | ''>(pending ? 'PENDING' : roomChanges ? 'ROOMS' : '');
  const [input,setInput]=useState('');
  const [q,setQ]=useState('');
  const [adding,setAdding]=useState(false);
  const [claim,setClaim]=useState<ClaimCode>();
  const hostels=useLoad(()=>api<{hostels:Hostel[]}>('/public/info'),[]);
  useEffect(()=>{const timer=setTimeout(()=>setQ(input.trim()),250);return ()=>clearTimeout(timer);},[input]);
  const lookup=async()=>{
    if(view==='ROOMS') {
      const r=await api<{rows:Student[]}>('/ops/room-changes');
      return {rows:r.rows,view,q};
    }
    if(!view && !q) return {rows:[] as Student[],view,q};
    const r=await api<{rows:Student[]}>(`/ops/students?status=${view}&limit=30&q=${encodeURIComponent(q)}`);
    return {rows:r.rows,view,q};
  };
  const loaded=useLoad(lookup,[view,q],{every:30_000});
  const list={...loaded,data:loaded.data?.view===view && (view==='ROOMS' || loaded.data?.q===input.trim())?loaded.data:undefined};
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); };
  return (
    <div className="sf-page">
      <div className="row-between"><h1>{translate("Students")}</h1><Button icon="plus" disabled={!hostels.data} onClick={()=>setAdding(true)}>{translate("Add student")}</Button></div>
      {adding && hostels.data && <OfficeStudentForm endpoint="/ops/enrol-student" hostels={hostels.data.hostels} close={()=>setAdding(false)} done={codes=>{setAdding(false);setClaim(codes[0]);void loaded.reload();}}/>}
      {claim && <Sheet title={translate("Student added")} onClose={()=>setClaim(undefined)}><p>{translate("Give")}{" "}{claim.name}{" "}{translate("their claim code to set up the account.")}</p><strong>{claim.code}</strong><p>{translate("ID card")}{" "}{claim.idCardNo}</p></Sheet>}
      <Segmented label={translate("Show")} value={view} onChange={setView} options={[{ value: 'PENDING', label: `New${pending ? ` (${pending})` : ''}` }, { value: 'ROOMS', label: `Room changes${roomChanges ? ` (${roomChanges})` : ''}` }, { value: '', label: 'Search' }]} />
      {view !== 'ROOMS' && <input className="filter-input" value={input} onChange={e => setInput(e.target.value)} onKeyDown={onKey} placeholder={translate("Search name, ID card, hostel, room or mobile")} aria-label={translate("Search students")} />}
      {!view && !input.trim() ? <p className='muted'>{translate("Enter a student’s details to find their account.")}</p> : list.error ? <ErrorNote error={list.error} retry={list.reload}/> : !list.data ? <Loading /> : !list.data.rows.length ? <Empty icon="users" title={view === 'PENDING' ? translate("No one is waiting") : view === 'ROOMS' ? translate("No room changes waiting") : translate("No students found")}>{view === 'PENDING' ? translate("New sign-ups appear here for you to check against the university portal.") : view === 'ROOMS' ? translate("When a student changes hostel or room in their profile, it waits here for you to check.") : ''}</Empty> : (
        <ul className="student-rows">
          {list.data.rows.map(s => (
            <li key={s.id}><button onClick={() => openStudent(s.id)}>
              <Avatar name={s.name} photo={s.photo} size={40} />
              <span className="sr-who"><b>{s.name}</b><small>{view === 'ROOMS' ? `${s.hostel_name} ${s.room_no} → ${s.pending_hostel_name} ${s.pending_room_no}` : translate("{value1}, {value2}, room {value3}", { value1: s.id_card_no, value2: s.hostel_name, value3: s.room_no })}</small></span>
              {view === 'ROOMS' ? <span className="pill acc-pending">{translate("Check")}</span> : s.status !== 'ACTIVE' ? <span className={`pill acc-${s.status.toLowerCase()}`}>{s.status === 'PENDING' ? translate("Check") : s.status.toLowerCase()}</span> : <small className="sr-month">{s.month_orders}{" "}{translate("this month")}</small>}
              <Icon name="next" size={18} />
            </button></li>
          ))}
        </ul>
      )}
    </div>
  );
}

export { OrderRow };
