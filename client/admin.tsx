import { LaundryOffices } from './laundry-offices';
import { translate, uiLocale } from './i18n';
import { LanguagePicker } from './language-picker';
import { OfficeStudentForm, type ClaimCode } from './add-student';
import { FormEvent, ReactNode, useEffect, useId, useRef, useState } from 'react';
import { Announcement, api, ApiError, blobUrl, Complaint, download, saveDownload, Hostel, Order, Service, Student, User } from './api';
import { ManagerStats } from './manager-stats';
import { Campuses, ScopePicker, officeScopes, officeLink, type Place } from './workspaces';
import { selectedWorkspace, selectWorkspace } from './platform';
import { ShiftCloses } from './shift-close';
import { CustomersList } from './retail-counter';
import { ChangePassword } from './auth';
import { ago, kg, planPeriod, plural, rupees, shiftDay, toast, todayKey, useAction, useFormAction, useLoad, useRoute, useScrollTop, when } from './lib';
import { ComplaintSheet, OrderSheet, SemesterChips, StudentSheet } from './ops';
import { GridFrame, useGrid } from './grid';
import { Avatar, Brand, Button, Empty, ErrorNote, Field, Icon, IconButton, IconName, invalidatePaymentInfo, Loading, PayPill, Segmented, Sheet, isAwaiting, StatusPill, Switch } from './ui';

type Overview = {
  today: { orders: number; kg: number; delivered: number };
  month: { orders: number; kg: number; revenue: number; students: number };
  open: { in_progress: number; ready: number; late: number; uncollected: number; dues: number; pending_students: number; complaints: number; unsigned?: number; disputed?: number };
  attentionByWorkspace?: { code: string; name: string; open: Overview['open'] }[];
  totals: { students: number; staff: number };
  days: { day: string; orders: number; kg: number }[];
  hostels: { name: string; orders: number; kg: number }[];
  setup: { key: string; label: string; done: boolean }[];
  upi_configured: boolean;
  recent: { action: string; entity_id: string | null; detail: string; created_at: string; actor_name: string | null }[];
};

/**
 * On phones the admin tables turn into one card per row (admin.css). Each cell gets its column title
 * as data-label so the card can show "Hostel, room: Boys Hostel 2, B-108". Kept up to date as pages change.
 */
function useTableLabels(root: React.RefObject<HTMLElement | null>, pageKey: string) {
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const label = () => {
      for (const table of el.querySelectorAll<HTMLTableElement>('table.ledger')) {
        const heads = [...table.querySelectorAll('thead th')].map(th => (th.textContent ?? '').trim());
        for (const row of table.querySelectorAll('tbody tr')) {
          [...row.children].forEach((td, i) => { const t = heads[i] ?? ''; if (td.getAttribute('data-label') !== t) td.setAttribute('data-label', t); });
        }
      }
    };
    label();
    const mo = new MutationObserver(label);
    mo.observe(el, { childList: true, characterData: true, subtree: true });
    return () => mo.disconnect();
  }, [root, pageKey]);
}

/** Bottom tab bar on phones: the pages used most; "More" opens the full menu. */
const PHONE_TABS = ['', 'register', 'students', 'complaints'];
const PORTFOLIO_TABS = ['', 'stats', 'reports', 'campuses'];

const NAV: { key: string; label: string; icon: IconName }[] = [
  { key: '', label: 'Home', icon: 'chart' },
  { key: 'register', label: 'Orders', icon: 'list' },
  { key: 'students', label: 'Students', icon: 'users' },
  { key: 'complaints', label: 'Complaints', icon: 'help' },
  { key: 'notices', label: 'Notices', icon: 'megaphone' },
  { key: 'stats', label: 'Analytics', icon: 'clock' },
  { key: 'reports', label: 'Reports', icon: 'download' },
  { key: 'campuses', label: 'Workspaces', icon: 'list' },
  { key: 'staff', label: 'Team & access', icon: 'card' },
  { key: 'settings', label: 'Workspace settings', icon: 'sliders' },
  { key: 'data', label: 'Data exports', icon: 'database' },
  { key: 'shift-close', label: 'Shift closes', icon: 'rupee' },
  { key: 'activity', label: 'Activity log', icon: 'activity' },
];

const NAV_GROUPS = [
  { title: '', pages: [''] },
  { title: 'Operations', pages: ['register', 'students', 'complaints', 'notices'] },
  { title: 'Performance', pages: ['stats', 'reports', 'shift-close'] },
  { title: 'Administration', pages: ['campuses', 'staff', 'settings', 'data', 'activity'] },
];

function officeQuery() {
  return new URLSearchParams(window.location.hash.split('?')[1] || '');
}
function officeFilters<T extends Record<string, string>>(defaults: T): T {
  const query = officeQuery();
  return Object.fromEntries(Object.entries(defaults).map(([key, value]) => [key, query.get(key) ?? value])) as T;
}
function replaceOfficeFilters(filters: Record<string, string>) {
  const hash = window.location.hash.split('?')[0];
  window.history.replaceState(window.history.state, '', hash + '?' + new URLSearchParams(filters));
}

type OfficeProps = { user: User; onSignOut: () => void; onUser: (u: User) => void; onCounter: () => void };
export function AdminApp(props: OfficeProps) {
  const parts = useRoute();
  const places = useLoad(() => api<{rows:Place[]}>('/access/workspaces'), []);
  const rows = places.data?.rows || [];
  const choices = [...officeScopes, ...rows];
  const scoped = parts[0] === 'w';
  const page = (scoped ? parts[2] : parts[0]) || '';
  const query = officeQuery().toString();
  const place = scoped ? choices.find(w => w.code === parts[1]) : choices.find(w => String(w.id) === selectedWorkspace()) || rows[0];
  const [ready,setReady] = useState('');
  useEffect(() => {
    if (!place || !places.data) return;
    selectWorkspace(String(place.id));
    setReady(String(place.id));
    if (!scoped) window.location.replace(officeLink(place,page + (query ? '?' + query : '')));
  }, [place?.id, place?.code, scoped, page, !!places.data]);
  if (!places.data) return places.error ? <ErrorNote error={places.error} retry={places.reload}/> : <Loading/>;
  if (!place) return <section className="ad-card"><h1>{translate("Workspace unavailable")}</h1><a href={officeLink(rows[0] || officeScopes[0])}>{translate("Open office")}</a></section>;
  if (ready !== String(place.id) || !scoped) return <Loading/>;
  return <Office key={place.id} {...props} place={place} places={rows} page={page} query={query} refresh={places.reload}/>;
}
function Office({user,onSignOut,onUser,onCounter,place,places,page,query,refresh}: OfficeProps & {place:Place; places:Place[]; page:string; query:string; refresh:()=>Promise<void>}) {
  const aggregate = place.id < 0;
  const retail = place.kind === 'RETAIL';
  const nav = NAV.filter(n => !aggregate || ['', 'stats','activity','reports','campuses','staff','data','shift-close'].includes(n.key))
    .map(n => retail && n.key==='students' ? {...n,label:'Customers'} : n);
  const current = nav.find(n => n.key === page) || NAV.find(n=>n.key===page) || nav[0];
  const dirtySettings = useRef(false);
  const permitNavigation = () => !dirtySettings.current || window.confirm(translate("Discard unsaved workspace settings?"));
  const tabs = aggregate ? PORTFOLIO_TABS : PHONE_TABS;
  const pick = (w:Place) => {
    if (!permitNavigation()) return;
    const params = officeQuery().toString();
    window.location.hash = officeLink(w, page + (params ? '?' + params : ''));
  };
  const picker = <ScopePicker places={places} selected={place} change={pick}/>;
  const [drawer, setDrawer] = useState(false);
  const [orderId, setOrderId] = useState<number | null>(null);
  const [studentId, setStudentId] = useState<number | null>(null);
  const [bump, setBump] = useState(0);
  const [pw, setPw] = useState(false);
  useEffect(() => setDrawer(false), [page]);
  useScrollTop(current.key);
  const mainRef = useRef<HTMLElement>(null);
  const mainKey = `${current.key}:${query}`;
  useTableLabels(mainRef, mainKey);
  const changed = () => setBump(b => b + 1);
  const open = { order: setOrderId, student: setStudentId };

  return (
    <div className={`ad-shell${drawer ? ' drawer-open' : ''}`}>
      <aside className="ad-side">
        <div className="ad-side-head"><Brand sub={translate("Office")} /></div>

        <nav aria-label={translate("Admin")}>
          {NAV_GROUPS.map(group => {
            const links = group.pages.flatMap(key => nav.filter(item => item.key === key));
            return links.length > 0 && <div className="ad-nav-group" key={group.title}>
              {group.title && <p>{translate(group.title)}</p>}
              {links.map(n => <a key={n.key} href={officeLink(place,n.key)} onClick={e => { if (n.key !== current.key && !permitNavigation()) e.preventDefault(); }} className={current.key === n.key ? 'on' : ''} aria-current={current.key === n.key ? 'page' : undefined}><Icon name={n.icon} size={17} />{translate(n.label)}</a>)}
            </div>;
          })}
        </nav>
        <div className="ad-side-foot">
          {!aggregate && <button onClick={() => { if (permitNavigation()) onCounter(); }}><Icon name="washer" size={18} />{translate("Open the counter")}</button>}
          <a href="guide/staff.html"><Icon name="help" size={18} />{translate("Guide")}</a>
          <button onClick={() => setPw(true)}><Icon name="lock" size={18} />{translate("Change password")}</button>
          <button onClick={onSignOut}><Icon name="logout" size={18} />{translate("Sign out")}</button>
          <small>{user.name}</small>
        </div>
      </aside>
      <div className="ad-scrim" onClick={() => setDrawer(false)} aria-hidden="true" />
      <div className="ad-body">
        <header className="ad-top">
          <div className="ad-context">
            <div className="ad-location"><span>{translate("Office")}</span>{picker}</div>
            <div className="ad-top-actions">
              {!aggregate && <Button icon="washer" onClick={() => { if (permitNavigation()) onCounter(); }} className="ad-counter-btn">{translate("Counter")}</Button>}
              <details className="ad-account">
                <summary aria-label={translate("Account menu")}><Icon name="users" size={18} /><span>{user.name}</span></summary>
                <div><LanguagePicker /><button onClick={() => setPw(true)}>{translate("Change password")}</button><a href="guide/staff.html">{translate("Guide")}</a><button onClick={onSignOut}>{translate("Sign out")}</button></div>
              </details>
            </div>
          </div>
          <div className="ad-page-title">
            <h1>{translate(current.label)}</h1>
            {current.key === '' && <p>{new Date().toLocaleDateString(uiLocale(), { timeZone: place.timezone, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</p>}
          </div>
        </header>
        <main className="ad-main" key={mainKey} ref={mainRef}>
          {!nav.some(n=>n.key===current.key) ? <section className="ad-card"><h2>{translate("Pick a campus or workspace")}</h2><ScopePicker places={places} selected={place} change={pick} specific/></section> : <>
          {current.key === '' && <OverviewPage place={place} version={bump} onPassword={() => setPw(true)} />}
          {current.key === 'register' && <Register open={open} retail={retail} version={bump} place={place} />}
          {current.key === 'students' && (retail ? <CustomersList openOrder={setOrderId} showHeading={false}/> : <Students open={open} version={bump} />)}
          {current.key === 'complaints' && <Complaints onOpenOrder={setOrderId} />}
          {current.key === 'notices' && <Notices retail={retail} />}
          {current.key === 'stats' && <Stats place={place} />}
          {current.key === 'reports' && <Reports retail={retail} place={place} />}
          {current.key === 'staff' && <Staff me={user} readOnly={aggregate} places={places} />}
          {current.key === 'settings' && <Settings retail={retail} dirtyRef={dirtySettings} />}
          {current.key === 'campuses' && <Campuses onChanged={()=>void refresh()}/>}
          {current.key === 'data' && <DataExports place={place} />}
          {current.key === 'shift-close' && <ShiftCloses place={place} />}
          {current.key === 'activity' && <Activity />}</>}
        </main>
      </div>
      <nav className="ad-tabs" aria-label={translate("Admin, main pages")}>
        {nav.filter(n => tabs.includes(n.key)).map(n => (
          <a key={n.key} href={officeLink(place,n.key)} onClick={e => { if (n.key !== current.key && !permitNavigation()) e.preventDefault(); }} className={current.key === n.key ? 'on' : ''} aria-current={current.key === n.key ? 'page' : undefined}>
            <span className="tab-icon"><Icon name={n.icon} size={22} /></span>{n.key === 'students' ? translate("People") : translate(n.label)}
          </a>
        ))}
        <button type="button" className={!tabs.includes(current.key) ? 'on' : ''} onClick={() => setDrawer(true)} aria-label={translate("More pages")}>
          <span className="tab-icon"><Icon name="menu" size={22} /></span>{translate("More")}</button>
      </nav>
      {orderId && <OrderSheet id={orderId} isAdmin payFirst close={() => setOrderId(null)} onChanged={changed} />}
      {studentId && <StudentSheet id={studentId} isAdmin close={() => setStudentId(null)} onChanged={changed} onOpenOrder={id => { setStudentId(null); setOrderId(id); }} />}
      {pw && <Sheet title={translate("Change password")} onClose={() => setPw(false)} size="sm"><ChangePassword user={user} onDone={u => { onUser(u); setPw(false); }} /></Sheet>}
    </div>
  );
}

type Openers = { order: (id: number) => void; student: (id: number) => void };

/* --------------------------------------------------------------- overview */

function OverviewPage({ place, onPassword, version }: { place: Place; onPassword: () => void; version: number }) {
  const d = useLoad(() => api<Overview>('/admin/overview'), [version], { every: 60_000 });
  if (!d.data) return d.error ? <ErrorNote error={d.error} retry={d.reload} /> : <Loading />;
  const o = d.data;
  const setupLeft = place.id > 0 && place.kind === 'CAMPUS' ? o.setup.filter(s => !s.done) : [];
  const items: { key: keyof Overview['open']; n: number; text: string; to: string; icon: IconName; tone?: string }[] = [
    { key: 'pending_students', n: o.open.pending_students, text: translate('{count} waiting for approval', { count: plural(o.open.pending_students, 'student') }), to: 'students?status=PENDING', icon: 'card' },
    { key: 'late', n: o.open.late, text: translate('{count} past the promised time', { count: plural(o.open.late, 'order') }), to: 'register?status=LATE&from=', icon: 'clock', tone: 'bad' },
    { key: 'uncollected', n: o.open.uncollected, text: translate('{count} ready for over 3 days, not collected', { count: plural(o.open.uncollected, 'order') }), to: 'register?status=AGED_READY&from=', icon: 'shirt' },
    { key: 'complaints', n: o.open.complaints, text: translate('{count} open', { count: plural(o.open.complaints, 'complaint') }), to: 'complaints', icon: 'help', tone: 'bad' },
    { key: 'disputed', n: o.open.disputed ?? 0, text: translate('{count} disputed', { count: plural(o.open.disputed ?? 0, 'drop-off') }), to: 'register?status=DISPUTED&from=', icon: 'alert', tone: 'bad' },
    { key: 'unsigned', n: o.open.unsigned ?? 0, text: translate('{count} awaiting confirmation for over 12 hours', { count: plural(o.open.unsigned ?? 0, 'drop-off') }), to: 'register?status=AGED_UNSIGNED&from=', icon: 'edit' },
    { key: 'dues', n: o.open.dues, text: translate('{amount} still to be collected', { amount: rupees(o.open.dues) }), to: 'register?payment=DUE&from=', icon: 'rupee' },
  ];
  const attention = items.filter(a => a.n > 0);

  return (
    <div className="ad-overview">
      <div className="ad-grid office-today">
        <section className="ad-card">
          <h2>{translate("Needs attention")}</h2>
          {attention.length ? <ul className="attention">
            {attention.map(a => <li key={a.key} className={a.tone}>
              {place.id > 0 ? <a href={officeLink(place, a.to)}><Icon name={a.icon} size={18} />{a.text}<Icon name="next" size={16} /></a> :
                <details>
                  <summary>{a.text}</summary>
                  {(o.attentionByWorkspace ?? []).map(w => {
                    const count = w.open[a.key] ?? 0;
                    return count > 0 && <a key={w.code} href={`#/w/${w.code}/${a.to}`}>
                      <span>{w.name}</span><b>{a.key === 'dues' ? rupees(count) : count}</b>
                    </a>;
                  })}
                </details>}
            </li>)}
          </ul> : <p className="muted">{translate("All clear. Nothing late, nothing waiting.")}</p>}
        </section>
        <section className="ad-card report-block">
          <h2>{translate("Counter activity")}</h2>
          <Row k="Received today" v={`${plural(o.today.orders, 'order')} · ${kg(o.today.kg)}`} />
          <Row k="Ready now" v={plural(o.open.ready, 'order')} />
          <Row k="Handed over today" v={plural(o.today.delivered, 'order')} />
          <Row k="In progress now" v={plural(o.open.in_progress, 'order')} />
        </section>
      </div>
      {setupLeft.length > 0 && (
        <section className="ad-card setup">
          <h2>{translate("Finish setting up")}</h2>
          <ul>{o.setup.map(s => <li key={s.key} className={s.done ? 'done' : ''}><Icon name={s.done ? 'check' : 'clock'} size={18} /><a href={officeLink(place, s.key === 'hostels' ? 'settings?section=students' : s.key === 'rules' ? 'settings?section=orders' : s.key === 'staff' ? 'staff' : '')} onClick={e => { if (s.key === 'password') { e.preventDefault(); onPassword(); } }}>{translate(s.label)}</a></li>)}</ul>
        </section>
      )}

      <section className="ad-card chart-card"><OrdersTrend /></section>

      <div className="ad-grid">
        <section className="ad-card">
          <h2>{translate("This month")}</h2>
          <dl className="month-facts">
            <div><dt>{translate("Orders")}</dt><dd>{o.month.orders}</dd></div>
            <div><dt>{translate("Washed")}</dt><dd>{kg(o.month.kg)}</dd></div>
            <div><dt>{place.kind==='RETAIL'?translate("Customers served"):translate("People served")}</dt><dd>{o.month.students}<small>{" "}{translate("of")}{" "}{o.totals.students}</small></dd></div>
            <div><dt>{translate("Paid on these orders")}</dt><dd>{rupees(o.month.revenue)}</dd></div>
          </dl>
          {place.kind !== 'RETAIL' && o.hostels.length > 0 && (
            <table className="hostel-bars">
              <caption>{translate("By hostel")}</caption>
              <tbody>
                {o.hostels.map(h => {
                  const max = Math.max(...o.hostels.map(x => x.orders));
                  return <tr key={h.name}><th scope="row">{h.name}</th><td><span className="hbar" style={{ width: `${(h.orders / max) * 100}%` }} /></td><td className="num">{h.orders} {h.orders === 1 ? translate("order") : translate("orders")}</td><td className="num muted">{kg(h.kg)}</td></tr>;
                })}
              </tbody>
            </table>
          )}
        </section>
        <section className="ad-card">
          <h2>{translate("Recent activity")}</h2>
          <ul className="recent">
            {o.recent.map((r, i) => <li key={i}><span><b>{r.actor_name ?? translate("System")}</b> {actionText(r.action)} {r.entity_id ?? ''}</span><small>{ago(r.created_at)}</small></li>)}
          </ul>
          <a className="more-link" href={officeLink(place,'activity')}>{translate("Full activity log")}</a>
        </section>
      </div>
    </div>
  );
}

/** Single-series bar chart. One hue; the title names the series; hover or focus a bar for its numbers. */
type By = 'day' | 'week' | 'month';
const BY_TITLE: Record<By, string> = { day: 'Orders per day, last 14 days', week: 'Orders per week, last 12 weeks', month: 'Orders per month, last 12 months' };

/** The orders chart on the overview: daily, weekly or monthly. */
function OrdersTrend() {
  const [by, setBy] = useState<By>('day');
  const t = useLoad(() => api<{ rows: { key: string; orders: number; kg: number }[] }>(`/admin/trend?by=${by}`), [by], { every: 120_000 });
  return (
    <>
      <div className="row-between chart-head">
        <h2>{translate(BY_TITLE[by])}</h2>
        <Segmented label={translate("Show")} value={by} onChange={setBy} options={[{ value: 'day', label: 'Daily' }, { value: 'week', label: 'Weekly' }, { value: 'month', label: 'Monthly' }]} />
      </div>
      {t.data ? <DayBars days={t.data.rows.map(r => ({ day: r.key, orders: r.orders, kg: r.kg }))} by={by} /> : t.error ? <ErrorNote error={t.error} retry={t.reload} /> : <Loading />}
    </>
  );
}

/** Label for a chart bucket: "24 Nov", "w/c 18 Nov", "Nov 26". */
function bucketLabel(key: string, by: By, short = false) {
  if (by === 'month') { const d = new Date(`${key}-01T12:00:00`); return d.toLocaleDateString(uiLocale(), { month: 'short', year: short ? '2-digit' : 'numeric' }); }
  const d = new Date(`${key}T12:00:00`);
  const t = d.toLocaleDateString(uiLocale(), { day: 'numeric', month: 'short' });
  return by === 'week' && !short ? `Week of ${t}` : t;
}

function DayBars({ days, by = 'day', unit = 'order' }: { days: Overview['days']; by?: By; unit?: 'order' | 'complaint' }) {
  const [hover, setHover] = useState<number | null>(null);
  // Draw at the real pixel width so tick text stays readable on phones.
  const box = useRef<HTMLDivElement>(null);
  const [W, setW] = useState(560);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(260, Math.round(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const max = Math.max(4, ...days.map(d => d.orders));
  const nice = Math.ceil(max / 4) * 4;
  const H = 180, pad = { l: 28, r: 8, t: 10, b: 26 };
  const bw = (W - pad.l - pad.r) / days.length;
  const every = bw < 26 ? 3 : bw < 44 ? 2 : 1;
  const y = (v: number) => pad.t + (H - pad.t - pad.b) * (1 - v / nice);
  const label = (d: string) => bucketLabel(d, by, true);
  const wk = (d: string) => (by === 'day' ? new Date(`${d}T12:00:00`).toLocaleDateString(uiLocale(), { weekday: 'short' }) : '');
  const h = hover !== null ? days[hover] : null;
  return (
    <div className="daybars" ref={box}>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={translate("Orders per day. {value1}", { value1: days.map(d => `${label(d.day)}: ${d.orders}`).join(', ') })}>
        {[0, nice / 2, nice].map(t => <g key={t}><line x1={pad.l} x2={W - pad.r} y1={y(t)} y2={y(t)} className="grid" /><text x={pad.l - 6} y={y(t) + 4} className="tick" textAnchor="end">{t}</text></g>)}
        {days.map((d, i) => {
          const x = pad.l + i * bw + 2;
          const top = y(d.orders);
          const hgt = H - pad.b - top;
          const r = Math.min(4, hgt / 2, (bw - 4) / 2);
          return (
            <g key={d.day} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)} onFocus={() => setHover(i)} onBlur={() => setHover(null)} tabIndex={0} className="bar-hit">
              <rect x={pad.l + i * bw} y={pad.t} width={bw} height={H - pad.t - pad.b} fill="transparent" />
              {d.orders > 0 && <path className={`bar${hover === i ? ' on' : ''}`} d={`M${x},${H - pad.b} V${top + r} Q${x},${top} ${x + r},${top} H${x + bw - 4 - r} Q${x + bw - 4},${top} ${x + bw - 4},${top + r} V${H - pad.b} Z`} />}
              {(days.length - 1 - i) % every === 0 && <text x={pad.l + i * bw + bw / 2} y={H - 8} className="tick" textAnchor="middle">{i === days.length - 1 ? (by === 'day' ? translate("Today") : by === 'week' ? translate("This week") : translate("This month")) : label(d.day)}</text>}
            </g>
          );
        })}
        <line x1={pad.l} x2={W - pad.r} y1={H - pad.b} y2={H - pad.b} className="base" />
      </svg>
      <p className="daybars-tip" aria-live="polite">{h ? <><b>{by === 'day' ? `${wk(h.day)} ${label(h.day)}` : bucketLabel(h.day, by)}</b>: {plural(h.orders, unit)}{unit === 'order' ? `, ${kg(h.kg)}` : ''}</> : <>{translate("Total")}{" "}{plural(days.reduce((a, d) => a + d.orders, 0), unit)}{unit === 'order' ? `, ${kg(days.reduce((a, d) => a + d.kg, 0))}` : ''}{translate(". Tap or hover a bar for details.")}</>}</p>
    </div>
  );
}

/** Register column: did the student confirm the drop-off (in) and the collection (out)? */
function AckMarks({ o }: { o: Order }) {
  const mark = (label: string, ack?: string | null, show = true) => {
    if (!show) return null;
    const tone = ack && ['CODE', 'COUNTER', 'SIGNATURE', 'PHONE'].includes(ack) ? 'ok' : ack === 'DISPUTED' ? 'bad' : ack === 'OVERRIDE' ? 'warn' : 'wait';
    const title = `${label}: ${ack === 'CODE' ? 'student gave the code' : ack === 'COUNTER' ? 'walk-in, at the counter' : ack === 'SIGNATURE' ? 'signed at the counter' : ack === 'PHONE' ? 'confirmed on phone' : ack === 'DISPUTED' ? 'disputed' : ack === 'OVERRIDE' ? 'admin override' : 'not confirmed'}`;
    return <span className={`ack-mark ${tone}`} title={title} aria-label={title}>{label} {tone === 'ok' ? '✓' : tone === 'wait' ? '–' : '!'}</span>;
  };
  if (o.status === 'CANCELLED') return <span className="muted">–</span>;
  return <span className="ack-marks">{mark('In', o.dropoff_ack)}{mark('Out', o.pickup_ack, o.status === 'DELIVERED')}</span>;
}

export function actionText(a: string) {
  return ({
    STUDENT_INVITE_SENT: 'emailed a registration invitation to',
    SHIFT_CLOSE_SUBMITTED: 'submitted shift', SHIFT_CLOSE_ACCEPTED: 'accepted shift', SHIFT_CLOSE_RETURNED: 'returned shift',
    ORDER_CREATED: 'took order', ORDER_STATUS: 'updated', ORDER_DELIVERED: 'handed over', ORDER_CANCELLED: 'cancelled', ORDER_CORRECTED: 'corrected',
    DROPOFF_SIGNED: 'drop-off confirmed by student:', DROPOFF_DISPUTED: 'student disputes drop-off of', PICKUP_SIGNED: 'collection confirmed by student:',
    PICKUP_DISPUTED: 'student disputes collection of', PICKUP_OVERRIDE: 'handed over without the student’s confirmation:', DROPOFF_OVERRIDE: 'counted as received without the student’s code:',
    PAYMENT_RECORDED: 'recorded payment for', PAYMENT_WAIVED: 'waived payment for', STUDENT_SIGNUP: 'registered as', STUDENT_APPROVED: 'approved', STUDENT_REJECTED: 'rejected',
    STUDENT_EDITED: 'edited student', STUDENT_SUSPENDED: 'put on hold', STUDENT_REACTIVATED: 'reactivated', STUDENT_RESUBMITTED: 'resubmitted details for', PROFILE_UPDATED: 'updated profile',
    PASSWORD_RESET: 'reset password for', PASSWORD_CHANGED: 'changed password', SETTINGS_CHANGED: 'changed rules', HOSTEL_ADDED: 'added hostel', HOSTEL_UPDATED: 'updated hostel',
    LAUNDRY_OFFICE_CREATED: 'added laundry office', LAUNDRY_OFFICE_UPDATED: 'updated laundry office',
    STAFF_CREATED: 'created staff', STAFF_DEACTIVATED: 'switched off', STAFF_REACTIVATED: 'switched on', STAFF_UPDATED: 'updated staff', ANNOUNCEMENT_POSTED: 'posted notice',
    ANNOUNCEMENT_REMOVED: 'removed notice', COMPLAINT_RAISED: 'raised complaint', COMPLAINT_UPDATED: 'replied to complaint', EXPORTED: 'exported register', BACKUP_DOWNLOADED: 'downloaded backup', DEMO_SEEDED: 'loaded demo data',
    ROOM_CHANGE_REQUESTED: 'asked to change room:', ROOM_CHANGE_APPROVED: 'approved room change for', ROOM_CHANGE_REJECTED: 'turned down room change for', WALKIN_ADDED: 'served walk-in',
    PHOTO_ADDED: 'added own photo:', PHOTO_SET: 'took photo of', PHOTO_REMOVED: 'removed photo of', EMAIL_ADDED: 'added email:', ORDER_CARD: 'changed basket card of',
    STUDENT_LEFT: 'removed (left hostel):', STUDENT_RESTORED: 'put back on the list:', STUDENT_DELETED: 'permanently deleted student profile', SERVICE_DELETED: 'deleted service:', AUTO_STATUS: 'moved orders automatically:', PASSWORD_RESET_BY_EMAIL: 'reset password by email code:',
    SERVICE_ADDED: 'added service', SERVICE_UPDATED: 'changed service', PLAN_DATES_SET: 'set hostel plan dates', STUDENTS_IMPORTED: 'imported students', STAFF_IMPORTED: 'imported staff', STUDENT_CLAIMED: 'set up imported account',
  } as Record<string, string>)[a] ?? a.toLowerCase().replace(/_/g, ' ');
}

/* --------------------------------------------------------------- register */

const officeDate = (place: Place) => new Intl.DateTimeFormat('en-CA', { timeZone: place.timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());

function Register({ open, retail, version, place }: { open: Openers; retail:boolean; version:number; place: Place }) {
  const defaults = { q: '', customerType: '', from: officeDate(place).slice(0, 7) + '-01', to: '', status: '', hostel: '', payment: '' };
  const [f, setF] = useState(() => officeFilters(defaults));
  const [expanded, setExpanded] = useState(false);
  const update = (next: typeof f) => { setF(next); replaceOfficeFilters(next); };
  const active = Object.entries(f).filter(([key, value]) => key !== 'q' && value).length;
  const hostels = useLoad(() => api<{ hostels: Hostel[] }>('/public/info'), []);
  const filters = new URLSearchParams(Object.entries(f).filter(([, v]) => v)).toString();
  const grid = useGrid('register', [filters]);
  const qs = `${filters}${filters ? '&' : ''}limit=${grid.size}&offset=${grid.offset}`;
  const list = useLoad(() => api<{ rows: Order[]; total: number }>(`/ops/orders?${qs}`), [qs,version], { every: 60_000 });
  const { busy, run } = useAction();
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => update({ ...f, [k]: e.target.value });
  const exportXlsx = () => run(() => download(`/admin/export?${filters}`, 'everjoy-register.xlsx'), translate("Excel file downloaded"));
  return (
    <div className="stack office-orders">
      <div className="filters order-search">
        <input className="grow" type="search" maxLength={200} value={f.q} onChange={set('q')} placeholder={retail ? translate("Search order, name or mobile") : translate("Search order, student, ID, room or mobile")} aria-label={translate("Search orders")} />
        <Button onClick={() => setExpanded(v => !v)} aria-expanded={expanded} icon="sliders">{translate("Filters")}{active ? ` (${active})` : ''}</Button>
        <Button icon="download" busy={busy} onClick={exportXlsx}>{translate("Excel")}</Button>
      </div>
      {(f.status || f.payment) && <div className="order-queue">
        <b>{({ AGED_READY: 'Ready over 3 days', AGED_UNSIGNED: 'Unconfirmed over 12 hours', LATE: 'Past promised time', DISPUTED: 'Disputed drop-off', UNCONFIRMED: 'Awaiting confirmation', OPEN: 'In progress' } as Record<string, string>)[f.status] || f.status.toLowerCase().replaceAll('_', ' ')}{f.payment && `${f.status ? ' · ' : ''}${f.payment === 'DUE' ? 'Payment due' : f.payment.toLowerCase()}`}</b>
        <button className="link-btn" onClick={() => update({ ...f, status: '', payment: '' })}>{translate("Clear queue")}</button>
      </div>}
      {expanded && <div className="filters order-filter-panel">
        <label>{translate("From")}{" "}<input type="date" value={f.from} onChange={set('from')} /></label>
        <label>{translate("To")}{" "}<input type="date" value={f.to} onChange={set('to')} /></label>
        <select value={f.status} onChange={set('status')} aria-label={translate("Status")}>
          <option value="">{translate("Any status")}</option><option value="OPEN">{translate("In progress")}</option><option value="LATE">{translate("Late")}</option>
          <option value="UNCONFIRMED">{translate("Awaiting confirmation")}</option><option value="AGED_UNSIGNED">{translate("Unconfirmed over 12 hours")}</option><option value="DISPUTED">{translate("Disputed drop-off")}</option><option value="AGED_READY">{translate("Ready over 3 days")}</option>
          <option value="RECEIVED">{translate("Received")}</option><option value="WASHING">{translate("Washing")}</option><option value="READY">{translate("Ready")}</option><option value="DELIVERED">{translate("Handed over")}</option><option value="CANCELLED">{translate("Cancelled")}</option>
        </select>
        {!retail && <select value={f.hostel} onChange={set('hostel')} aria-label={translate("Hostel")}>
          <option value="">{translate("All hostels")}</option>{hostels.data?.hostels.map(h => <option key={h.id}>{h.name}</option>)}
        </select>}
        {!retail && <select value={f.customerType} onChange={set('customerType')} aria-label={translate("Customer type")}>
          <option value="">{translate("Any customer type")}</option><option value="STUDENT">{translate("Student")}</option><option value="NON_STUDENT">{translate("Non-student")}</option>
        </select>}
        <select value={f.payment} onChange={set('payment')} aria-label={translate("Payment")}>
          <option value="">{translate("Any payment")}</option><option value="DUE">{translate("Due")}</option><option value="PAID">{translate("Paid")}</option><option value="WAIVED">{translate("Waived")}</option><option value="NONE">{translate("No charge")}</option>
        </select>
        <Button onClick={() => update({ ...defaults, from: '' })}>{translate("Clear filters")}</Button>
      </div>}
      {list.error ? <ErrorNote error={list.error} retry={list.reload} /> : !list.data ? <Loading /> : !list.data.rows.length ? <Empty icon="list" title={translate("No orders match")} action={<Button onClick={() => update({ ...defaults, from: '' })}>{translate("Clear filters")}</Button>} /> : (
        <>
          <p className="muted small">{list.data.total} {list.data.total === 1 ? translate("order") : translate("orders")}{f.from ? translate(" from {value1}", { value1: when(`${f.from}T12:00:00`, 'date') }) : ''}{f.to ? translate(" to {value1}", { value1: when(`${f.to}T12:00:00`, 'date') }) : ''}</p>
          <GridFrame grid={grid} total={list.data.total} shown={list.data.rows.length}>
            <table className="ledger order-ledger">
              <thead><tr><th>{translate("Order")}</th><th>{translate("Card")}</th><th>{translate("Promised by")}</th><th>{retail?translate("Customer"):translate("Student")}</th>{!retail && <th>{translate("Room")}</th>}<th>{translate("Service")}</th><th className="num">{translate("Clothes")}</th><th className="num">{translate("Kg")}</th><th>{translate("Status")}</th><th>{translate("Payment")}</th><th>{translate("Handed over")}</th>{!retail && <th>{translate("Cooldown")}</th>}<th>{translate("Confirmation")}</th></tr></thead>
              <tbody>
                {list.data.rows.map(o => (
                  <tr key={o.id} onClick={() => open.order(o.id)} tabIndex={0} onKeyDown={e => e.key === 'Enter' && open.order(o.id)}>
                    <td className="ord">{o.order_no}</td>
                    <td>{o.tag_no ? <span className="card-no">{o.basket_cards || o.tag_no}</span> : <span className="muted">–</span>}</td>
                    <td>{when(o.expected_at)}</td>
                    <td><b>{o.student_name}</b><small>{retail?o.mobile:o.id_card_no}</small></td>
                    {!retail && <td>{o.room_no}<small>{o.hostel_name}</small></td>}
                    <td>{o.service_name || translate("Wash & fold")}{o.charge_note ? <small>{o.charge_note}</small> : null}</td>
                    <td className="num">{o.clothes_count}{o.returned_count != null && o.returned_count !== o.clothes_count && <small className="bad">{o.returned_count}{" "}{translate("back")}</small>}</td>
                    <td className="num">{Number(o.weight_kg).toFixed(1)}</td>
                    <td><StatusPill status={o.status} late={o.late} awaiting={isAwaiting(o)} /></td>
                    <td>{o.amount > 0 ? <PayPill o={o} /> : <span className="muted">–</span>}{o.intake_mode && <small>{o.intake_mode}</small>}</td>
                    <td>{o.delivered_at ? <>{when(o.delivered_at)}<small>{o.delivered_by_name}</small></> : <span className="muted">–</span>}</td>
                    {!retail && <td>{o.cooldown_override_until ? <span className="pill acc-suspended">{translate("Taken during cooldown")}</span> : <span className="muted">–</span>}</td>}
                    <td><AckMarks o={o} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </GridFrame>
        </>
      )}
    </div>
  );
}

/* ------------------------------------------------------------- complaints */

const COMPLAINT_STATUS: Record<string, { label: string; cls: string }> = {
  OPEN: { label: 'New', cls: 'cs-open' }, IN_PROGRESS: { label: 'Checking', cls: 'cs-in_progress' }, RESOLVED: { label: 'Resolved', cls: 'cs-resolved' },
};

/** Every complaint as a register: search, filters, and the same table tools as the Register. */
function Complaints({ onOpenOrder }: { onOpenOrder: (id: number) => void }) {
  const [f, setF] = useState({ q: '', status: 'OPEN', category: '' });
  const [openId, setOpenId] = useState<number | null>(null);
  const filters = new URLSearchParams(Object.entries(f).filter(([, v]) => v)).toString();
  const grid = useGrid('complaints', [filters], { wrap: true });   // complaints are sentences: wrapped by default
  const qs = `${filters}${filters ? '&' : ''}limit=${grid.size}&offset=${grid.offset}`;
  const list = useLoad(() => api<{ rows: Complaint[]; total: number; categories: string[] }>(`/ops/complaints?${qs}`), [qs], { every: 60_000 });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  return (
    <div className="stack">
      <div className="filters">
        <input className="grow" value={f.q} onChange={set('q')} placeholder={translate("Search name, ID card, room, order no. or complaint")} aria-label={translate("Search complaints")} />
        <select value={f.status} onChange={set('status')} aria-label={translate("Status")}>
          <option value="OPEN">{translate("Open (new and checking)")}</option><option value="NEW">{translate("New")}</option><option value="IN_PROGRESS">{translate("Checking")}</option><option value="RESOLVED">{translate("Resolved")}</option><option value="">{translate("All")}</option>
        </select>
        <select value={f.category} onChange={set('category')} aria-label={translate("Type")}>
          <option value="">{translate("Any type")}</option>{list.data?.categories.map(c => <option key={c} value={c}>{translate(c)}</option>)}
        </select>
      </div>
      {!list.data ? (list.error ? <ErrorNote error={list.error} retry={list.reload} /> : <Loading />) : !list.data.rows.length ? (
        <Empty icon="check" title={f.status === 'OPEN' && !f.q && !f.category ? translate("No open complaints") : translate("No complaints match")}>{f.status === 'OPEN' ? translate("When a student reports a problem it shows up here.") : translate("Try other filters.")}</Empty>
      ) : (
        <GridFrame grid={grid} total={list.data.total} shown={list.data.rows.length}>
          <table className="ledger fit">
            <thead><tr><th>{translate("Raised")}</th><th>{translate("Student")}</th><th>{translate("Hostel, room")}</th><th>{translate("Order")}</th><th>{translate("Type")}</th><th>{translate("Complaint")}</th><th>{translate("Status")}</th><th>{translate("Last reply")}</th><th>{translate("Updated")}</th></tr></thead>
            <tbody>
              {list.data.rows.map(c => (
                <tr key={c.id} tabIndex={0} onClick={() => setOpenId(c.id)} onKeyDown={e => e.key === 'Enter' && setOpenId(c.id)}>
                  <td className="nowrap">{when(c.created_at)}</td>
                  <td><b>{c.student_name}</b><small>{c.id_card_no}</small></td>
                  <td>{c.hostel_name}<small>{translate("Room")}{" "}{c.room_no}</small></td>
                  <td className="ord">{c.order_no ?? <span className="muted">–</span>}</td>
                  <td>{translate(c.category)}</td>
                  <td className="detail">{c.description}{c.photo ? <small>{translate("Photo attached")}</small> : null}</td>
                  <td><span className={`pill ${COMPLAINT_STATUS[c.status]?.cls ?? ''}`}>{translate(COMPLAINT_STATUS[c.status]?.label ?? c.status)}</span></td>
                  <td className="detail">{c.last_message ?? <span className="muted">{translate("No reply yet")}</span>}</td>
                  <td>{ago(c.updated_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </GridFrame>
      )}
      {openId && <ComplaintSheet id={openId} close={() => setOpenId(null)} onChanged={() => void list.reload()} onOpenOrder={id => { setOpenId(null); onOpenOrder(id); }} />}
    </div>
  );
}

/* --------------------------------------------------------------- students */

const STUDENT_COLUMNS = [
  { key: 'name', label: 'Name' },
  { key: 'card', label: 'ID card no.' },
  { key: 'mobile', label: 'Mobile phone' },
  { key: 'joined', label: 'Joined date' },
  { key: 'room', label: 'Room no.' },
  { key: 'hostel', label: 'Hostel' },
  { key: 'account-created', label: 'Account created date' },
  { key: 'plan', label: 'Hostel plan' },
  { key: 'month', label: 'This month', numeric: true },
  { key: 'open', label: 'In progress', numeric: true },
  { key: 'status', label: 'Status' },
  { key: 'actions', label: 'Actions' },
];
const STUDENT_COLUMN_KEYS = ['select', ...STUDENT_COLUMNS.map(column => column.key)];

function Students({ open, version }: { open: Openers; version: number }) {
  const [f, setF] = useState(() => officeFilters({ q: '', status: '', hostelId: '', plan: '' }));
  const [sheet, setSheet] = useState<'import' | 'plan' | 'add' | null>(null);
  const [codes, setCodes] = useState<ClaimCode[] | null>(null);
  const [sel, setSel] = useState<Set<number>>(new Set());
  const [temp, setTemp] = useState<{ name: string; pass: string } | null>(null);
  const hostels = useLoad(() => api<{ hostels: Hostel[] }>('/public/info'), []);
  const filters = new URLSearchParams(Object.entries(f).filter(([, v]) => v)).toString();
  const grid = useGrid('students', [filters], {}, STUDENT_COLUMN_KEYS);
  const qs = `${filters}${filters ? '&' : ''}limit=${grid.size}&offset=${grid.offset}`;
  const list = useLoad(() => api<{ rows: Student[]; total: number }>(`/ops/students?${qs}`), [qs,version]);
  const { busy, run } = useAction();
  useEffect(() => setSel(new Set()), [qs]);
  const today = todayKey();
  const leftView = f.status === 'LEFT';
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const label: Record<string, string> = { ACTIVE: 'Approved', PENDING: 'Waiting', REJECTED: 'Rejected', SUSPENDED: 'On hold' };
  const rows = list.data?.rows ?? [];
  const allOn = rows.length > 0 && rows.every(r => sel.has(r.id));
  const toggle = (id: number, on: boolean) => { const n = new Set(sel); if (on) n.add(id); else n.delete(id); setSel(n); };

  const markLeft = async () => {
    const n = sel.size;
    if (!window.confirm(translate("Remove {value1} from the hostel list (left the hostel)? Their accounts are switched off; their orders and payments stay in the register. You can restore them later from “Left hostel”.", { value1: plural(n, 'student') }))) return;
    const r = await run(() => api<{ changed: number; blocked: string[] }>('/admin/students/leave', { body: { ids: [...sel] } }));
    if (!r) return;
    toast(translate("{value1} removed from the list{value2}", { value1: plural(r.changed, 'student'), value2: r.blocked.length ? `. Not removed (laundry at the counter or money due): ${r.blocked.join(', ')}` : '' }), r.blocked.length ? 'bad' : 'ok');
    setSel(new Set());
    void list.reload();
  };
  async function reissue(student?: Student) {
    if (!window.confirm(student ? translate("Replace the claim code for {value1}?", { value1: student.name }) : translate("Replace every outstanding claim code? Students will need the new codes to register."))) return;
    const r = await run(() => api<{ codes: ClaimCode[] }>('/admin/students/reissue', { body: student ? { studentId: student.id } : { all: true } }));
    if (r) setCodes(r.codes);
  }
  const restore = async (s: Student) => {
    if (await run(() => api(`/admin/students/${s.id}/restore`, { method: 'POST' }), translate("{value1} is back on the list", { value1: s.name })) !== undefined) void list.reload();
  };
  const deleteStudent = async (s: Student) => {
    if (!window.confirm(translate("Permanently delete {value1}’s profile and sign-in details? This cannot be undone. Past orders and payments will remain under “Deleted student”.", { value1: s.name }))) return;
    if (await run(() => api(`/admin/students/${s.id}`, { method: 'DELETE' }), translate("Student profile permanently deleted"))) void list.reload();
  };
  const reset = async (s: Student) => {
    if (!window.confirm(translate("Give {value1} a new temporary password? Their old password stops working and they are signed out everywhere.", { value1: s.name }))) return;
    const r = await run(() => api<{ tempPassword: string }>(`/ops/students/${s.id}/reset-password`, { method: 'POST' }));
    if (r) setTemp({ name: s.name, pass: r.tempPassword });
  };

  return (
    <div className="stack">
      <div className="filters">
        <input className="grow" value={f.q} onChange={set('q')} placeholder={translate("Search name, ID card, mobile or room")} aria-label={translate("Search students")} />
        <select value={f.status} onChange={set('status')} aria-label={translate("Account status")}><option value="">{translate("Everyone on the list")}</option><option value="UNCLAIMED">{translate("Unclaimed")}</option><option value="PENDING">{translate("Waiting for approval")}</option><option value="ROOM_CHANGES">{translate("Room changes")}</option><option value="ACTIVE">{translate("Approved")}</option><option value="REJECTED">{translate("Rejected")}</option><option value="SUSPENDED">{translate("On hold")}</option><option value="LEFT">{translate("Left hostel (removed)")}</option></select>
        <select value={f.hostelId} onChange={set('hostelId')} aria-label={translate("Hostel")}><option value="">{translate("All hostels")}</option>{hostels.data?.hostels.map(h => <option key={h.id} value={h.id}>{h.name}</option>)}</select>
        <select value={f.plan} onChange={set('plan')} aria-label={translate("Hostel plan")}><option value="">{translate("Any plan")}</option><option value="VALID">{translate("Plan valid")}</option><option value="UPCOMING">{translate("Plan not started")}</option><option value="EXPIRED">{translate("Plan ended")}</option><option value="WALKIN">{translate("Walk-ins")}</option></select>
        <Button icon="clock" onClick={() => setSheet('plan')}>{translate("Plan dates")}</Button>
        <Button onClick={() => setSheet('add')}>{translate("Add student")}</Button>
        <Button busy={busy} onClick={() => reissue()}>{translate("Reissue for all unclaimed")}</Button>
        <Button tone="primary" icon="plus" onClick={() => setSheet('import')}>{translate("Add from Excel")}</Button>
      </div>
      {sheet === 'add' && <OfficeStudentForm hostels={hostels.data?.hostels ?? []} close={() => setSheet(null)} done={entries => { setSheet(null); setCodes(entries); void list.reload(); }} />}
      {codes && <Sheet title={translate("Claim codes")} onClose={() => setCodes(null)}><CodeList codes={codes} /></Sheet>}
      {sheet === 'import' && <ImportSheet type="students" close={() => setSheet(null)} onDone={() => void list.reload()} />}
      {sheet === 'plan' && <PlanDates hostels={hostels.data?.hostels ?? []} close={() => setSheet(null)} onDone={() => { setSheet(null); void list.reload(); }} />}
      {temp && <div className="temp-pass" role="status"><span>{translate("Temporary password for")}{" "}{temp.name}</span><b>{temp.pass}</b><small>{translate("Tell them in person. It works for 7 days; they choose a new one at sign-in.")}</small></div>}
      {!list.data ? <Loading /> : !rows.length ? <Empty icon="users" title={leftView ? translate("Nobody has been removed") : translate("No students found")}>{leftView ? translate("Students you remove because they left the hostel appear here.") : translate("Students appear here after they register or are added from Excel.")}</Empty> : (
        <>
          <div className="row-between">
            <p className="muted small">{plural(list.data.total, 'student')}{leftView ? translate(" removed from the hostel list") : ''}</p>
            {!leftView && <label className="select-all"><input type="checkbox" checked={allOn} onChange={e => setSel(e.target.checked ? new Set(rows.map(r => r.id)) : new Set())} />{translate("Select all shown")}</label>}
          </div>
          <GridFrame grid={grid} total={list.data.total} shown={rows.length}>
            <table className="ledger fit">
              <thead><tr>
                {!leftView && <th className="check-col" data-column="select" />}
                {STUDENT_COLUMNS.map(column => <th key={column.key} scope="col" data-column={column.key} className={column.numeric ? 'num' : undefined}>{translate(column.label)}</th>)}
              </tr></thead>
              <tbody>
                {rows.map(s => (
                  <tr key={s.id} className={sel.has(s.id) ? 'sel' : ''} onClick={() => open.student(s.id)} tabIndex={0} onKeyDown={e => e.key === 'Enter' && open.student(s.id)}>
                    {!leftView && <td className="check-col" onClick={e => e.stopPropagation()}><input type="checkbox" checked={sel.has(s.id)} onChange={e => toggle(s.id, e.target.checked)} aria-label={translate("Select {value1}", { value1: s.name })} /></td>}
                    <td><span className="who-cell"><Avatar name={s.name} photo={s.photo} size={32} /><b>{s.name}</b></span></td>
                    <td><span className="ord">{s.id_card_no}</span></td>
                    <td>{s.mobile || <span className="muted">–</span>}</td>
                    <td>{when(s.created_at, 'date')}</td>
                    <td>{s.room_no || <span className="muted">–</span>}
                      {s.pending_room_no && s.pending_room_no !== s.room_no && <small className="bad">{translate("Moving to")}{" "}{s.pending_room_no}</small>}</td>
                    <td>{s.hostel_name || <span className="muted">–</span>}
                      {s.pending_hostel_id && s.pending_hostel_id !== s.hostel_id ? <small className="bad">{translate("Moving to")}{" "}{s.pending_hostel_name}</small> : null}</td>
                    <td>{s.claimable && !s.claimed_at ? <span className="muted">–</span> : when(s.claimed_at ?? s.created_at, 'date')}</td>
                    <td>{s.kind === 'WALKIN' ? <span className="muted">–</span> : s.valid_until || s.valid_from
                      ? <span className={(s.valid_until && s.valid_until < today) || (s.valid_from && s.valid_from > today) ? 'bad' : ''}>{planPeriod(s.valid_from, s.valid_until)}</span>
                      : <span className="muted">{translate("No dates")}</span>}</td>
                    <td className="num">{s.month_orders}<small>{kg(s.month_kg)}</small></td>
                    <td className="num">{s.open_orders || <span className="muted">–</span>}</td>
                    <td>{s.left_at ? <span className="pill acc-suspended">{translate("Left hostel")}</span> : <span className={`pill acc-${s.status.toLowerCase()}`}>{translate(label[s.status])}</span>}
                      {s.left_at && <small>{translate("Left {value1}", { value1: when(s.left_at, 'date') })}</small>}
                      {!!s.claimable && <small>{translate("Not claimed")}</small>}</td>
                    <td className="row-actions" onClick={e => e.stopPropagation()} onKeyDown={e => e.stopPropagation()}>
                      {!!s.claimable && !s.left_at && <Button size="sm" busy={busy} onClick={() => reissue(s)}>{translate("Reissue code")}</Button>}
                      {s.left_at ? <><Button size="sm" busy={busy} onClick={() => restore(s)}>{translate("Restore")}</Button>
                        <Button tone="danger" size="sm" busy={busy} onClick={() => deleteStudent(s)}>{translate("Delete permanently")}</Button></>
                        : s.kind !== 'WALKIN' && <Button size="sm" icon="lock" busy={busy} onClick={() => reset(s)} title={translate("Reset {value1}'s password", { value1: s.name })} aria-label={translate("Reset {value1}'s password", { value1: s.name })}>{translate("Reset")}</Button>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </GridFrame>
        </>
      )}
      {sel.size > 0 && (
        <div className="bulk-bar ad-bulk" role="region" aria-label={translate("Selected students")}>
          <span>{sel.size}{" "}{translate("selected")}</span>
          <Button tone="danger" icon="x" busy={busy} onClick={markLeft}>{translate("Remove (left hostel)")}</Button>
          <Button tone="plain" onClick={() => setSel(new Set())}>{translate("Clear")}</Button>
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ staff */

type StaffRow = { id: number; name: string; login_id: string; mobile: string | null; role: 'STAFF' | 'ADMIN'; active: number; created_at: string; month_received: number; month_delivered: number; month_collected: number; last_active: string | null };

const STAFF_COLUMNS = [
  { key: 'name', label: 'Name' },
  { key: 'username', label: 'Username' },
  { key: 'mobile', label: 'Mobile phone' },
  { key: 'role', label: 'Role' },
  { key: 'workspaces', label: 'Workspaces' },
  { key: 'account-created', label: 'Account created date' },
  { key: 'taken', label: 'Taken this month', numeric: true },
  { key: 'handed-over', label: 'Handed over', numeric: true },
  { key: 'collected', label: 'Collected', numeric: true },
  { key: 'last-active', label: 'Last active' },
  { key: 'status', label: 'Status' },
  { key: 'actions', label: 'Actions' },
];
const STAFF_COLUMN_KEYS = STAFF_COLUMNS.map(column => column.key);

function Staff({ me, readOnly, places }: { me: User; readOnly:boolean; places:Place[] }) {
  const list = useLoad(() => api<{ rows: StaffRow[] }>('/admin/staff'), []);
  const access = useLoad(()=>api<{rows:{user_id:number;workspace_id:number}[]}>('/admin/staff/access'),[]);
  const [editingAccess,setEditingAccess] = useState<StaffRow|null>(null);
  const assigned=(id:number)=>access.data?.rows.filter(a=>a.user_id===id).map(a=>a.workspace_id) || [];
  const workspacesFor = (s: StaffRow) => {
    if (s.role === 'ADMIN') return translate("All workspaces");
    if (!access.data) return '–';
    const ids = assigned(s.id);
    return places.filter(w => ids.includes(w.id)).map(w => w.name).join(', ') || translate("No access yet");
  };
  const grid = useGrid('staff', [], {}, STAFF_COLUMN_KEYS);
  const staffRows = list.data?.rows.slice(grid.offset, grid.offset + grid.size) ?? [];
  const [adding, setAdding] = useState(false);
  const [importing, setImporting] = useState(false);
  const [work, setWork] = useState<StaffRow | null>(null);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [temp, setTemp] = useState<{ id: number; pass: string } | null>(null);
  const selected = list.data?.rows.find(s => s.id === selectedId);
  const { busy, run } = useAction();
  const closeStaff = () => { setSelectedId(null); setTemp(null); };
  const toggle = async (s: StaffRow) => {
    if (s.active && !window.confirm(translate("Switch off {value1}? They will be signed out and cannot sign in again until switched back on. Their past records stay.", { value1: s.name }))) return;
    if (await run(() => api(`/admin/staff/${s.id}`, { method: 'PATCH', body: { active: !s.active } }), s.active ? translate("{value1} switched off", { value1: s.name }) : translate("{value1} switched on", { value1: s.name })) !== undefined) void list.reload();
  };
  const reset = async (s: StaffRow) => {
    if (!window.confirm(translate("Reset {value1}'s password?", { value1: s.name }))) return;
    const r = await run(() => api<{ tempPassword: string }>(`/admin/staff/${s.id}/reset-password`, { method: 'POST' }));
    if (r) setTemp({ id: s.id, pass: r.tempPassword });
  };
  return (
    <div className="stack">
      <div className="row-between"><p className="muted">{translate("People who can sign in to the counter or this office. Switch someone off when they leave; their history stays.")}</p>{!readOnly && <div className="btn-pair"><Button icon="download" onClick={() => setImporting(true)}>{translate("Add from Excel")}</Button><Button tone="primary" icon="plus" onClick={() => setAdding(true)}>{translate("Add staff")}</Button></div>}</div>
      {!list.data ? <Loading /> : (
        <GridFrame grid={grid} total={list.data.rows.length} shown={staffRows.length}>
          <table className="ledger fit staff-directory">
            <thead><tr>
              {STAFF_COLUMNS.map(column => <th key={column.key} scope="col" data-column={column.key} className={column.numeric ? 'num' : undefined}>{translate(column.label)}</th>)}
            </tr></thead>
            <tbody>
              {staffRows.map(s => (
                <tr key={s.id} className={s.active ? '' : 'off'} onClick={() => setSelectedId(s.id)}>
                  <td><b>{s.name}</b>{s.id === me.id && <small>{translate("You")}</small>}</td>
                  <td className="ord">{s.login_id}</td>
                  <td>{s.mobile || <span className="muted">–</span>}</td>
                  <td>{s.role === 'ADMIN' ? translate("Admin") : translate("Counter staff")}</td>
                  <td>{workspacesFor(s)}</td>
                  <td>{when(s.created_at, 'date')}</td>
                  <td className="num">{s.month_received}</td>
                  <td className="num">{s.month_delivered}</td>
                  <td className="num">{rupees(s.month_collected)}</td>
                  <td>{s.last_active ? ago(s.last_active) : <span className="muted">{translate("Never")}</span>}</td>
                  <td><StaffStatus person={s} /></td>
                  <td className="row-actions">
                    <Button size="sm" icon="next" aria-label={translate("Open {value1}", { value1: s.name })} onClick={event => { event.stopPropagation(); setSelectedId(s.id); }}>{translate("Open")}</Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </GridFrame>
      )}
      {selected && !editingAccess && !work && <Sheet title={selected.name} onClose={closeStaff} size="sm">
        <div className="stack staff-detail">
          <dl className="facts">
            <div><dt>{translate("Username")}</dt><dd>{selected.login_id}</dd></div>
            <div><dt>{translate("Mobile phone")}</dt><dd>{selected.mobile || '–'}</dd></div>
            <div><dt>{translate("Role")}</dt><dd>{selected.role === 'ADMIN' ? translate("Admin") : translate("Counter staff")}</dd></div>
            <div><dt>{translate("Workspaces")}</dt><dd>{workspacesFor(selected)}</dd></div>
            <div><dt>{translate("Account created date")}</dt><dd>{when(selected.created_at, 'date')}</dd></div>
            <div><dt>{translate("Status")}</dt><dd><StaffStatus person={selected} /></dd></div>
          </dl>
          {temp?.id === selected.id && <div className="temp-pass" role="status">
            <span>{translate("Temporary password for")}{" "}{selected.name}</span>
            <b>{temp.pass}</b><small>{translate("They will choose a new one after signing in.")}</small>
          </div>}
          <div className="staff-detail-actions">
            <Button icon="chart" onClick={() => setWork(selected)}>{translate("Work")}</Button>
            {selected.role === 'STAFF' && access.data && <Button icon="edit" onClick={() => setEditingAccess(selected)}>{translate("Edit access")}</Button>}
            {!readOnly && <Button icon="lock" busy={busy} onClick={() => reset(selected)}>{translate("Reset password")}</Button>}
            {!readOnly && selected.id !== me.id && <Button busy={busy} tone={selected.active ? 'danger' : 'quiet'} onClick={() => toggle(selected)}>{selected.active ? translate("Switch off") : translate("Switch on")}</Button>}
          </div>
        </div>
      </Sheet>}
      {editingAccess && <AccessForm person={editingAccess} places={places} initial={assigned(editingAccess.id)} close={()=>setEditingAccess(null)} done={()=>{setEditingAccess(null);void access.reload();void list.reload();}}/>}
      {adding && <AddStaff places={places} close={() => setAdding(false)} onDone={() => { setAdding(false); void list.reload(); void access.reload(); }} />}
      {importing && <ImportSheet type="staff" close={() => setImporting(false)} onDone={() => void list.reload()} />}
      {work && <StaffWork id={work.id} name={work.name} close={() => setWork(null)} />}
    </div>
  );
}

function StaffStatus({ person }: { person: StaffRow }) {
  return <span className={`pill ${person.active ? 'acc-active' : 'acc-suspended'}`}>{person.active ? translate("Active") : translate("Switched off")}</span>;
}

function WorkspaceChecks({places, ids, set}: {places:Place[]; ids:number[]; set:(ids:number[])=>void}) {
  return <fieldset className="workspace-checks"><legend>{translate("Where can they work?")}</legend>{places.map(w=><label key={w.id}>
    <input type="checkbox" checked={ids.includes(w.id)} onChange={e=>set(e.target.checked?[...ids,w.id]:ids.filter(id=>id!==w.id))}/>{w.name}
  </label>)}</fieldset>;
}
function AccessForm({person,places,initial,close,done}:{person:StaffRow; places:Place[]; initial:number[]; close:()=>void; done:()=>void}) {
  const [ids,setIds]=useState(initial); const {busy,error,submit}=useFormAction();
  return <Sheet title={'Access for '+person.name} onClose={close}><form className="stack" onSubmit={async e=>{
    e.preventDefault(); if(await submit(()=>api('/admin/staff/'+person.id+'/access',{method:'PUT',body:{workspaces:ids}}),translate("Access saved"))) done();
  }}><WorkspaceChecks places={places} ids={ids} set={setIds}/>{error && <ErrorNote error={error}/>}<Button type="submit" tone="primary" busy={busy} disabled={!ids.length}>{translate("Save access")}</Button></form></Sheet>;
}

function AddStaff({ close, onDone, places }: { places:Place[]; close: () => void; onDone: () => void }) {
  const [ids,setIds]=useState([Number(selectedWorkspace()) || places[0].id]);
  const [f, setF] = useState({ name: '', loginId: '', mobile: '', password: '', role: 'STAFF' as 'STAFF' | 'ADMIN' });
  const { busy, error, submit } = useFormAction();
  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (await submit(() => api('/admin/staff', { body: {...f,...(f.role==='STAFF'?{workspaces:ids}:{})} }), translate("Account created for {value1}", { value1: f.name }))) onDone();
  };
  return (
    <Sheet title={translate("Add staff")} onClose={close} size="sm">
      <form className="stack" onSubmit={save}>
        <Field label={translate("Full name")}><input value={f.name} onChange={e => setF({ ...f, name: e.target.value })} required /></Field>
        <Field label={translate("Username")} hint={translate("They sign in with this, e.g. RAMESH")}><input value={f.loginId} onChange={e => setF({ ...f, loginId: e.target.value })} autoCapitalize="characters" required /></Field>
        <Field label={translate("Mobile (optional)")}><input value={f.mobile} onChange={e => setF({ ...f, mobile: e.target.value })} inputMode="tel" /></Field>
        <Field label={translate("First password")} hint={translate("At least 8 characters. They must change it on first sign-in.")}><input value={f.password} onChange={e => setF({ ...f, password: e.target.value })} required /></Field>
        <Segmented label={translate("Role")} value={f.role} onChange={role => setF({ ...f, role })} options={[{ value: 'STAFF', label: 'Counter staff' }, { value: 'ADMIN', label: 'Admin' }]} />
        {f.role==='STAFF' && <WorkspaceChecks places={places} ids={ids} set={setIds}/>}
        {error && <ErrorNote error={error} />}
        <Button tone="primary" block busy={busy}>{translate("Create account")}</Button>
      </form>
    </Sheet>
  );
}

/* ---------------------------------------------------------------- notices */

function Notices({ retail }: { retail:boolean }) {
  const list = useLoad(() => api<{ rows: Announcement[] }>('/admin/announcements'), []);
  const hostels = useLoad(() => api<{ hostels: Hostel[] }>('/public/info'), []);
  const [f, setF] = useState({ title: '', body: '', hostelId: '', expiresOn: '', notify: true });
  const { busy, error, submit } = useFormAction();
  const del = useAction();
  const post = async (e: FormEvent) => {
    e.preventDefault();
    if (await submit(() => api('/admin/announcements', { body: f }), f.notify ? translate("Notice posted and notification queued") : translate("Notice posted"))) { setF({ title: '', body: '', hostelId: '', expiresOn: '', notify: true }); void list.reload(); }
  };
  const remove = async (a: Announcement) => {
    if (!window.confirm(translate("Remove “{value1}”? The selected audience will no longer see it.", { value1: a.title }))) return;
    if (await del.run(() => api(`/admin/announcements/${a.id}`, { method: 'DELETE' }), translate("Notice removed")) !== undefined) void list.reload();
  };
  return (
    <div className="ad-two">
      <form className="ad-card stack" onSubmit={post}>
        <h2>{translate("Post a notice")}</h2>
        <Field label={translate("Title")}><input value={f.title} onChange={e => setF({ ...f, title: e.target.value })} placeholder={translate("e.g. Counter closed on Sunday")} maxLength={80} /></Field>
        <Field label={translate("Message")}><textarea rows={4} value={f.body} onChange={e => setF({ ...f, body: e.target.value })} maxLength={600} placeholder={translate("Message for this workspace")} /></Field>
        <div className="field-row">
          {!retail && <Field label={translate("Who sees it")}><select value={f.hostelId} onChange={e => setF({ ...f, hostelId: e.target.value })}><option value="">{translate("All students")}</option>{hostels.data?.hostels.map(h => <option key={h.id} value={h.id}>{h.name}{" "}{translate("only")}</option>)}</select></Field>}
          <Field label={translate("Hide after (optional)")}><input type="date" value={f.expiresOn} min={todayKey()} onChange={e => setF({ ...f, expiresOn: e.target.value })} /></Field>
        </div>
        <Switch checked={f.notify} onChange={notify => setF({ ...f, notify })} label={translate("Also send as a notification")} hint={translate("Shows on the bell icon for people in this workspace")} />
        <div className="ad-card notice-preview">
          <b>{translate("Audience")}</b>
          <p>{retail ? translate("All customers in this workspace") : f.hostelId ? hostels.data?.hostels.find(h => String(h.id) === f.hostelId)?.name ?? translate("Selected hostel") : translate("All students in this workspace")}</p>
          <small>{f.notify ? translate("Notice and in-app notification") : translate("Notice only")} · {f.expiresOn ? translate("Hides after {value1}", { value1: f.expiresOn }) : translate("No expiry")}</small>
        </div>
        {error && <ErrorNote error={error} />}
        <Button tone="primary" busy={busy} icon="megaphone" disabled={f.title.trim().length < 3 || f.body.trim().length < 3}>{translate("Post notice")}</Button>
      </form>
      <section className="stack">
        <h2 className="sub">{translate("Showing to")}{" "}{retail?translate("customers"):translate("students")}</h2>
        {list.error ? <ErrorNote error={list.error} retry={list.reload} /> : !list.data ? <Loading /> : !list.data.rows.length ? <Empty icon="megaphone" title={translate("No notices")}>{translate("Post holidays, closures or timing changes here.")}</Empty> : list.data.rows.map(a => (
          <article key={a.id} className={`ad-card notice-item${a.expired ? ' expired' : ''}`}>
            <div className="row-between"><b>{a.title}</b><Button size="sm" tone="plain" icon="x" onClick={() => remove(a)} aria-label={translate("Remove {value1}", { value1: a.title })} /></div>
            <p>{a.body}</p>
            <small className="muted">{a.hostel_name ? translate("{value1} only", { value1: a.hostel_name }) : retail?translate("All customers"):translate("All students")}{translate(". Posted")}{" "}{ago(a.created_at)}{" "}{translate("by")}{" "}{a.created_by_name}.{a.expires_on ? ` ${a.expired ? 'Expired' : 'Hides after'} ${when(`${a.expires_on}T12:00:00`, 'date')}.` : ''}</small>
          </article>
        ))}
      </section>
    </div>
  );
}

/* ---------------------------------------------------------------- reports */

type Report = {
  receipts: { cash: number; upi: number; retained: number; undated: number; unknownMethod: number };
  totals: { orders: number; kg: number; clothes: number; delivered: number; cancelled: number; students: number; mismatches: number; extra_kg: number; express: number };
  money: { billed:number; due_recent:number; due_mid:number; due_old:number; retained:number; average_order:number|null; per_kg:number|null; collected: number; cash: number; upi: number; due: number; waived: number };
  byHostel: { name: string; orders: number; kg: number; clothes: number }[];
  byService?: { name: string; orders: number; kg: number; clothes: number; collected: number }[];
  byStaff: { name: string; received: number; delivered: number }[];
  topStudents: { id:number; name: string; id_card_no: string; orders: number; kg: number }[];
};

function Reports({ retail, place }: { retail:boolean; place: Place }) {
  const today = officeDate(place);
  const presets = [
    { key: 'today', label: 'Today', from: today, to: today },
    { key: 'week', label: 'Last 7 days', from: shiftDay(today, -6), to: today },
    { key: 'month', label: 'This month', from: `${today.slice(0, 7)}-01`, to: today },
    { key: 'last', label: 'Last month', from: (() => { const d = new Date(`${today.slice(0, 7)}-01T12:00:00`); d.setMonth(d.getMonth() - 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`; })(), to: shiftDay(`${today.slice(0, 7)}-01`, -1) },
  ];
  const [r, setPeriod] = useState(() => officeFilters({ from: presets[2].from, to: presets[2].to }));
  const [section, setSection] = useState<'laundry' | 'money'>(() => officeQuery().get('section') === 'money' ? 'money' : 'laundry');
  const setR = (next: typeof r) => { setPeriod(next); replaceOfficeFilters({ ...next, section }); };
  const rep = useLoad(() => api<Report>(`/admin/report?from=${r.from}&to=${r.to}`), [r.from, r.to]);
  const { busy, run } = useAction();
  const t = rep.data;
  return (
    <div className="stack admin-report-layout">
      <div className="filters">
        <Segmented label={translate("Period")} value={presets.find(p => p.from === r.from && p.to === r.to)?.key ?? ''} onChange={k => { const p = presets.find(x => x.key === k)!; setR({ from: p.from, to: p.to }); }} options={presets.map(p => ({ value: p.key, label: p.label }))} />
        <label>{translate("From")}{" "}<input type="date" value={r.from} onChange={e => setR({ ...r, from: e.target.value })} /></label>
        <label>{translate("To")}{" "}<input type="date" value={r.to} onChange={e => setR({ ...r, to: e.target.value })} /></label>
        <Button tone="primary" icon="download" busy={busy} disabled={!r.from || !r.to || r.from > r.to} onClick={() => run(() => download(`/admin/export?${new URLSearchParams({ ...r, ...(section === 'money' ? { summary: 'money' } : {}) })}`, 'everjoy-register.xlsx'), translate("Excel file downloaded"))}>{section === 'money' ? translate("Download money report (Excel)") : translate("Download register (Excel)")}</Button>
      </div>
      <Segmented label={translate("Report section")} value={section} onChange={next => { setSection(next); replaceOfficeFilters({ ...r, section: next }); }}
        options={[{ value: 'laundry', label: 'Laundry' }, { value: 'money', label: 'Money' }]} />
      <p className="muted small">{place.name} · {r.from || translate("Choose a start date")}{" "}{translate("to")}{" "}{r.to || translate("Choose an end date")}</p>
      {rep.error ? <ErrorNote error={rep.error} retry={rep.reload} /> : !t || rep.loading ? <Loading /> : (
        <>
          <div className="ad-grid">
            {section === 'laundry' && <ReportBlock title={translate("Laundry")}>
              <Row k="Orders" v={t.totals.orders} /><Row k="Clothes" v={t.totals.clothes} /><Row k="Weight" v={kg(t.totals.kg)} />
              <Row k="Handed over" v={t.totals.delivered} /><Row k="Cancelled" v={t.totals.cancelled} /><Row k={retail?"Customers":"People served"} v={t.totals.students} />
              <Row k="Count mismatches at pickup" v={t.totals.mismatches} warn={t.totals.mismatches > 0} />
            </ReportBlock>}
            {section === 'money' && <ReportBlock title={translate("Payments on orders received in period")}>
              <Row k="Billed" v={rupees(t.money.billed)} />
              <Row k="Paid on these orders" v={rupees(t.money.collected)} /><Row k="Cash" v={rupees(t.money.cash)} /><Row k="UPI" v={rupees(t.money.upi)} />
              <Row k="Still due" v={rupees(t.money.due)} warn={t.money.due > 0} /><Row k="Waived" v={rupees(t.money.waived)} />
              <Row k="Due for 0–7 days" v={rupees(t.money.due_recent)} />
              <Row k="Due for 8–30 days" v={rupees(t.money.due_mid)} />
              <Row k="Due for over 30 days" v={rupees(t.money.due_old)} />
              <Row k="Average order value" v={t.money.average_order===null?'—':rupees(t.money.average_order)} />
              <Row k="Billed per kg" v={t.money.per_kg===null?'—':rupees(t.money.per_kg)} />
              {t.money.retained>0 && <Row k="Payments retained on cancellations" v={rupees(t.money.retained)}/>}
              <p className="muted small">{translate("Orders received in this period. Outstanding balances are aged from drop-off to today.")}</p>
            </ReportBlock>}
            {section === 'money' && <ReportBlock title={translate("Receipts recorded in period")}>
              <Row k="Cash" v={rupees(t.receipts.cash)} /><Row k="UPI" v={rupees(t.receipts.upi)} />
              <Row k="Other or unknown method" v={rupees(t.receipts.unknownMethod)} />
              <Row k="Included from cancelled orders" v={rupees(t.receipts.retained)} />
              <p className="muted small">{translate("Grouped by when payment was recorded in each workspace’s local time.")}</p>
              {t.receipts.undated > 0 && <p className="muted small">{rupees(t.receipts.undated)}{" "}{translate("in older receipts have no recorded payment date and are outside the dated totals.")}</p>}
            </ReportBlock>}
            {section === 'laundry' && <ReportBlock title={translate("Staff")}>
              {t.byStaff.length ? t.byStaff.map(s => <Row key={s.name} k={s.name} v={`${s.received} taken, ${s.delivered} handed over`} />) : <p className="muted">{translate("No activity.")}</p>}
            </ReportBlock>}
          </div>
          {section === 'laundry' && !!t.byService?.length && (
            <ReportBlock title={translate("By service")}>
              <table className="mini-table"><thead><tr><th>{translate("Service")}</th><th className="num">{translate("Orders")}</th><th className="num">{translate("Clothes")}</th><th className="num">{translate("Kg")}</th><th className="num">{translate("Paid service value")}</th></tr></thead>
                <tbody>{t.byService.map(x => <tr key={x.name}><td>{x.name}</td><td className="num">{x.orders}</td><td className="num">{x.clothes}</td><td className="num">{x.kg}</td><td className="num">{rupees(x.collected)}</td></tr>)}</tbody></table>
            </ReportBlock>
          )}
          {section === 'laundry' &&          <div className="ad-grid">
            {!retail && <ReportBlock title={translate("By hostel")}>
              {t.byHostel.length ? <table className="mini-table"><thead><tr><th>{translate("Hostel")}</th><th className="num">{translate("Orders")}</th><th className="num">{translate("Clothes")}</th><th className="num">{translate("Kg")}</th></tr></thead><tbody>{t.byHostel.map(h => <tr key={h.name}><td>{h.name}</td><td className="num">{h.orders}</td><td className="num">{h.clothes}</td><td className="num">{h.kg}</td></tr>)}</tbody></table> : <p className="muted">{translate("No orders.")}</p>}
            </ReportBlock>}
            <ReportBlock title={translate("Heaviest users")}>
              {t.topStudents.length ? <table className="mini-table"><thead><tr><th>{translate("Name")}</th><th className="num">{translate("Orders")}</th><th className="num">{translate("Kg")}</th></tr></thead><tbody>{t.topStudents.map(s => <tr key={s.id}><td>{s.name}{s.id_card_no && <small>{s.id_card_no}</small>}</td><td className="num">{s.orders}</td><td className="num">{s.kg}</td></tr>)}</tbody></table> : <p className="muted">{translate("No orders.")}</p>}
            </ReportBlock>
          </div>}
        </>
      )}
    </div>
  );
}

function DataExports({ place }: { place: Place }) {
  const backup = useAction();
  return <div className="stack">
    <ReportBlock title={translate("Selected scope")}>
      <p>{translate("Download records for")}{" "}<b>{place.name}</b>{" "}{translate("as JSON.")}</p>
      <Button icon="download" busy={backup.busy} onClick={() => backup.run(() => download('/admin/backup?scope=selected', 'workspace-backup.json'), translate("Scope export downloaded"))}>{translate("Download")}{" "}{place.name}</Button>
    </ReportBlock>
    <ReportBlock title={translate("Whole-business backup")}>
      <p>{translate("Includes data for every workspace. The server supplies the backup format.")}</p>
      <Button icon="database" busy={backup.busy} onClick={() => backup.run(() => download('/admin/backup', 'everjoy-backup.json'), translate("Backup downloaded"))}>{translate("Download whole-business backup")}</Button>
    </ReportBlock>
  </div>;
}
const ReportBlock = ({ title, children }: { title: string; children: ReactNode }) => <section className="ad-card report-block"><h2>{translate(title)}</h2>{children}</section>;
const Row = ({ k, v, warn }: { k: string; v: ReactNode; warn?: boolean }) => <div className={`kv${warn ? ' warn' : ''}`}><span>{translate(k)}</span><b>{v}</b></div>;

/* --------------------------------------------------------------- settings */

type Settings = {
  gst_rate:number;
  student_cooldown: { duration: number; unit: 'HOURS' | 'DAYS' };
  max_kg_per_order: number; max_active_orders: number; monthly_order_limit: number; monthly_kg_limit: number; allow_paid_extra: boolean;
  extra_rate_per_kg: number; express_enabled: boolean; express_fee: number; regular_turnaround_hours: number; express_turnaround_hours: number;
  pay_before_pickup: boolean; upi_id: string; upi_name: string; upi_qr_file?: string; semester_start: string; semester_end: string; counter_hours: string;
  student_email_otp: boolean; student_email_domain: string; card_required: boolean; card_series: Series[]; order_no_format: OrderNoFormat;
  dropoff_from: string; dropoff_to: string; pickup_from: string; pickup_to: string; ready_after_days: number; express_ready_after_days: number;
  auto_status: boolean; auto_washing_hours: number; sign_dropoff: boolean; sign_pickup: boolean;
};

const SETTING_TABS = [
  { key: 'orders', label: 'Orders & limits' },
  { key: 'timings', label: 'Timings' },
  { key: 'services', label: 'Prices & services' },
  { key: 'payments', label: 'Payments' },
  { key: 'students', label: 'Students & sign-in' },
  { key: 'laundry', label: 'Laundry offices' },
  { key: 'orderno', label: 'Order numbers' },
  { key: 'cards', label: 'Basket cards' },
] as const;
type SettingTab = typeof SETTING_TABS[number]['key'];

/** "19:00" → "7:00 PM" */
const time12 = (hhmm: string) => { const [h, m] = hhmm.split(':').map(Number); return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; };

function Settings({ retail, dirtyRef }: { retail:boolean; dirtyRef: React.RefObject<boolean> }) {
  const s = useLoad(() => api<Settings>('/admin/settings'), []);
  const [draft, setDraft] = useState<Settings | null>(null);
  const availableTabs = SETTING_TABS.filter(t => !retail || (t.key !== 'students' && t.key !== 'laundry'));
  const [tab, setTab] = useState<SettingTab>(() => { try { const stored=sessionStorage.getItem('ej-settings-tab') as SettingTab; const requested = officeQuery().get('section') || stored; return availableTabs.find(t => t.key === requested)?.key || 'orders'; } catch { return 'orders'; } });
  const { busy, error, setError, submit } = useFormAction();
  useEffect(() => {
    if (s.data) setDraft(d => d && dirtyRef.current ? { ...d, upi_qr_file: s.data!.upi_qr_file } : s.data!);
  }, [s.data, dirtyRef]);
  const dirty = !!draft && JSON.stringify(draft) !== JSON.stringify(s.data);
  useEffect(() => {
    dirtyRef.current = dirty;
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); };
    window.addEventListener('beforeunload', warn);
    return () => { dirtyRef.current = false; window.removeEventListener('beforeunload', warn); };
  }, [dirty, dirtyRef]);
  useEffect(() => { try { sessionStorage.setItem('ej-settings-tab', tab); } catch { /* ignore */ } }, [tab]);
  // Phones: the tab strip scrolls sideways; keep the chosen tab in view.
  useEffect(() => { document.querySelector('.tabs button.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }, [tab, !!draft]);
  if (!draft) return s.error ? <ErrorNote error={s.error} retry={s.reload}/> : <Loading />;
  const num = (k: keyof Settings) => (e: { target: { value: string } }) => setDraft({ ...draft, [k]: e.target.value as unknown as number });
  const text = (k: keyof Settings) => (e: { target: { value: string } }) => setDraft({ ...draft, [k]: e.target.value });
  const save = async (e: FormEvent) => {
    e.preventDefault();
    const r = await submit(() => api<Settings>('/admin/settings', { method: 'PUT', body: draft }), translate("Rules saved. They apply to new orders from now."));
    if (r) { setDraft(r); s.set(r); }
  };
  const example = (() => {
    const d = new Date();
    const fmt = (x: Date) => x.toLocaleDateString(uiLocale(), { weekday: 'short', day: 'numeric', month: 'short' });
    const ready = new Date(d.getTime() + Number(draft.ready_after_days) * 86400_000);
    return `Given on ${fmt(d)} → ready on ${fmt(ready)} from ${time12(draft.pickup_from)}`;
  })();

  return (
    <div className="settings-page">
      <nav className="tabs" role="tablist" aria-label={translate("Rules and pricing")}>
        {availableTabs.map(t => <button key={t.key} role="tab" aria-selected={tab === t.key} className={tab === t.key ? 'on' : ''} onClick={() => setTab(t.key)}>{translate(t.label)}</button>)}
      </nav>

      <form onSubmit={save} className="settings-form">
        {tab === 'orders' && (
          <div className="settings-cards">
            {!retail && <><section className="ad-card settings-group">
              <h2>{translate("Each order")}</h2>
              <div className="field-grid">
                <Field label={translate("Free kg per order")} hint={translate("For hostelers with a valid plan")}><input type="number" step="0.5" min="0.5" value={draft.max_kg_per_order} onChange={num('max_kg_per_order')} /></Field>
                <Field label={translate("Orders in progress per student")} hint={translate("0 = no limit")}><input type="number" min="0" value={draft.max_active_orders} onChange={num('max_active_orders')} /></Field>
              </div>
            </section>
            <section className="ad-card settings-group">
              <h2>{translate("Free washing each month")}</h2>
              <div className="field-grid">
                <Field label={translate("Free kg per month")} hint={translate("0 = no monthly limit")}><input type="number" step="0.5" min="0" value={draft.monthly_kg_limit} onChange={num('monthly_kg_limit')} /></Field>
                <Field label={translate("Free orders per month")} hint={translate("0 = no limit")}><input type="number" min="0" value={draft.monthly_order_limit} onChange={num('monthly_order_limit')} /></Field>
              </div>
            </section>
            <section className="ad-card settings-group">
              <h2>{translate("Over the free limit")}</h2>
              <Switch checked={draft.allow_paid_extra} onChange={v => setDraft({ ...draft, allow_paid_extra: v })} label={translate("Let students pay for extra kg")} hint={translate("The counter offers two choices: take clothes back, or charge for the extra kg. Off = only take clothes back.")} />
              {draft.allow_paid_extra && <Field label={translate("Price per extra kg (₹)")}><input type="number" min="0" value={draft.extra_rate_per_kg} onChange={num('extra_rate_per_kg')} /></Field>}
            </section>
            </>}<section className="ad-card settings-group">
              <h2>{retail?translate("Customer confirmation"):translate("Student confirmation (two-sided register)")}</h2>
              <p className="muted small">{translate("The app shows a six-digit code that staff type at the counter. Each confirmation records the statement, time and staff member.")}</p>
              <Switch checked={draft.sign_dropoff} onChange={v => setDraft({ ...draft, sign_dropoff: v })} label={retail?translate("Registered customer confirms drop-off with a code"):translate("Student confirms every drop-off with a code")}
                hint={translate("The account holder reads the code from their phone. They can report a problem on the same screen.")}  />
              <Switch checked={draft.sign_pickup} onChange={v => setDraft({ ...draft, sign_pickup: v })} label={retail?translate("Ask registered customers for a pickup code"):translate("No hand-over without the student’s code")}
                hint={retail ? translate("Staff confirm pickup for unregistered customers at the counter.") : translate("Staff enter the code after counting the clothes back.")} />
            </section>
            {retail && <section className="ad-card settings-group">
              <h2>{translate("Customer sign-in")}</h2>
              <MailStatus />
              <Switch checked={draft.student_email_otp} onChange={v=>setDraft({...draft,student_email_otp:v})}
                label={translate("Email codes for new accounts and devices")}/>
            </section>}
            <section className="ad-card settings-group">
              <h2>{translate("Express")}</h2>
              <Switch checked={draft.express_enabled} onChange={v => setDraft({ ...draft, express_enabled: v })} label={translate("Offer express service")} hint={translate("Ready sooner for a fixed fee")} />
              {draft.express_enabled && (
                <div className="field-grid">
                  <Field label={translate("Express fee per order (₹)")}><input type="number" min="0" value={draft.express_fee} onChange={num('express_fee')} /></Field>
                  <Field label={translate("Express ready after (days)")} hint={translate("0 = same day")}><input type="number" min="0" max="14" value={draft.express_ready_after_days} onChange={num('express_ready_after_days')} /></Field>
                </div>
              )}
            </section>
          </div>
        )}

        {tab === 'timings' && (
          <div className="settings-cards">
            <section className="ad-card settings-group">
              <h2>{translate("Counter hours")}</h2>
              <p className="muted small">{translate("Shown to students on their phones. Times are campus time.")}</p>
              <div className="field-grid">
                <Field label={translate("Give laundry from")}><input type="time" value={draft.dropoff_from} onChange={text('dropoff_from')} /></Field>
                <Field label={translate("Give laundry till")}><input type="time" value={draft.dropoff_to} onChange={text('dropoff_to')} /></Field>
                <Field label={translate("Collect from")}><input type="time" value={draft.pickup_from} onChange={text('pickup_from')} /></Field>
                <Field label={translate("Collect till")}><input type="time" value={draft.pickup_to} onChange={text('pickup_to')} /></Field>
              </div>
              <Field label={translate("Days the counter is open (text)")} hint={translate("Shown on the sign-in page and in student Help")}><input value={draft.counter_hours} onChange={text('counter_hours')} placeholder={translate("e.g. Mon–Sat")} /></Field>
            </section>
            <section className="ad-card settings-group">
              <h2>{translate("When laundry is ready")}</h2>
              <Field label={translate("Ready after (days)")} hint={translate("Counted from the day it is given in; ready at the start of collection hours.")}>
                <input type="number" min="0" max="14" value={draft.ready_after_days} onChange={num('ready_after_days')} />
              </Field>
              <p className="example-line"><Icon name="clock" size={16} />{example}</p>
            </section>
            <section className="ad-card settings-group">
              <h2>{translate("Automatic status")}</h2>
              <Switch checked={draft.auto_status} onChange={v => setDraft({ ...draft, auto_status: v })} label={translate("Move orders along automatically")}
                hint={translate("Received → Washing after the hours below, and Washing → Ready at the ready time. Students are told when it is ready. Staff can still change a status by hand.")} />
              {draft.auto_status && <Field label={translate("Show “Washing” after (hours)")}><input type="number" min="1" max="168" value={draft.auto_washing_hours} onChange={num('auto_washing_hours')} /></Field>}
            </section>
          </div>
        )}

        {tab === 'payments' && (
          <div className="settings-cards">
            <section className="ad-card settings-group">
              <h2>{translate("Payments")}</h2>
              <Field label={translate("Invoice GST rate (%)")} hint={translate("Applied to new invoices in this workspace. Set 0 to add no GST.")}><input type="number" min="0" max="100" step="0.01" value={draft.gst_rate ?? 0} onChange={num('gst_rate')} /></Field>
              <Switch checked={draft.pay_before_pickup} onChange={v => setDraft({ ...draft, pay_before_pickup: v })} label={translate("Payment needed before pickup")} hint={translate("Staff cannot hand over clothes while money is due")} />
              <div className="field-grid">
                <Field label="UPI ID" hint={translate("Used for the “Open UPI app” button, and for a QR if no image is uploaded")}><input value={draft.upi_id} onChange={text('upi_id')} placeholder={translate("e.g. everjoylaundry@okaxis")} /></Field>
                <Field label={translate("Name shown in UPI apps")}><input value={draft.upi_name} onChange={text('upi_name')} /></Field>
              </div>
            </section>
            <section className="ad-card settings-group"><UpiQrSetting onChanged={() => void s.reload()} /></section>
          </div>
        )}

        {tab === 'students' && (
          <div className="settings-cards">
            <section className="ad-card settings-group">
              <h2>{translate("Drop-off cooldown after pickup")}</h2>
              <p className="muted small">{translate("Starts when a student collects laundry. Staff can accept an exception for one order, and the register records it.")}</p>
              <div className="field-grid">
                <Field label={translate("Cooldown duration")} hint={translate("Enter 0 to turn cooldown off.")}>
                  <input type="number" min="0" step="1" value={draft.student_cooldown.duration}
                    onChange={e => setDraft({ ...draft, student_cooldown: { ...draft.student_cooldown, duration: Number(e.target.value) } })} />
                </Field>
                <Field label={translate("Cooldown unit")}>
                  <select value={draft.student_cooldown.unit} onChange={e => setDraft({ ...draft,
                    student_cooldown: { ...draft.student_cooldown, unit: e.target.value === 'DAYS' ? 'DAYS' : 'HOURS' },
                  })}><option value="HOURS">{translate("Hours")}</option><option value="DAYS">{translate("Days")}</option></select>
                </Field>
              </div>
            </section>
            <section className="ad-card settings-group">
              <h2>{translate("Hostel plan (current semester)")}</h2>
              <p className="muted small">{translate("Given to students approved from now on. Outside their dates they pay normal prices.")}</p>
              <SemesterChips from={draft.semester_start} until={draft.semester_end} onPick={(from, until) => setDraft({ ...draft, semester_start: from, semester_end: until })} />
              <div className="field-grid">
                <Field label={translate("Semester starts")}><input type="date" value={draft.semester_start} onChange={text('semester_start')} /></Field>
                <Field label={translate("Semester ends")}><input type="date" value={draft.semester_end} onChange={text('semester_end')} /></Field>
              </div>
            </section>
            <section className="ad-card settings-group">
              <h2>{translate("Student sign-in")}</h2>
              <MailStatus />
              <Switch checked={draft.student_email_otp} onChange={v => setDraft({ ...draft, student_email_otp: v })} label={translate("Email code on a new phone or browser")}
                hint={translate("Students type a 6-digit code sent to their university email the first time they sign in on a device.")} />
              <Field label={translate("University email domain")} hint={translate("Only addresses ending with this are accepted, e.g. university.edu.in. Recommended.")}>
                <input value={draft.student_email_domain} onChange={text('student_email_domain')} placeholder={translate("university.edu.in")} autoCapitalize="none" />
              </Field>
            </section>
          </div>
        )}

        {tab === 'orderno' && (
          <OrderNoStyle f={draft.order_no_format} saved={s.data!.order_no_format} onChange={order_no_format => setDraft({ ...draft, order_no_format })} />
        )}

        {tab === 'cards' && (
          <CardSeries series={draft.card_series} orderFormat={draft.order_no_format} onChange={card_series => setDraft({ ...draft, card_series })}
            required={draft.card_required} onRequired={v => setDraft({ ...draft, card_required: v })} />
        )}

        {tab !== 'services' && tab !== 'laundry' && (
          <div className={`save-bar${dirty ? ' dirty' : ''}`}>
            {error && <ErrorNote error={error} />}
            <span>{dirty ? translate("You have unsaved changes.") : translate("All changes saved.")}</span>
            <Button type="button" tone="plain" disabled={!dirty} onClick={() => { setDraft(s.data!); setError(''); }}>{translate("Undo")}</Button>
            <Button tone="primary" busy={busy} disabled={!dirty}>{translate("Save rules")}</Button>
          </div>
        )}
      </form>

      {tab === 'services' && <Services retail={retail} />}
      {tab === 'laundry' && <LaundryOffices />}
      {tab === 'students' && <Hostels />}
    </div>
  );
}

function Hostels() {
  const list = useLoad(() => api<{ rows: Hostel[] }>('/admin/hostels'), []);
  const [name, setName] = useState('');
  const { busy, run } = useAction();
  const add = async (e: FormEvent) => {
    e.preventDefault();
    if (await run(() => api('/admin/hostels', { body: { name } }), translate("{value1} added", { value1: name })) !== undefined) { setName(''); void list.reload(); }
  };
  const toggle = async (h: Hostel) => { if (await run(() => api(`/admin/hostels/${h.id}`, { method: 'PATCH', body: { active: !h.active } })) !== undefined) void list.reload(); };
  const rename = async (h: Hostel) => {
    const n = window.prompt('New name for this hostel', h.name)?.trim();
    if (n && n !== h.name && await run(() => api(`/admin/hostels/${h.id}`, { method: 'PATCH', body: { name: n } }), translate("Hostel renamed")) !== undefined) void list.reload();
  };
  return (
    <section className="ad-card settings-group hostels">
      <h2>{translate("Hostels")}</h2>
      <p className="muted small">{translate("Students choose from this list when they register. Hide a hostel instead of deleting it; old orders keep its name.")}</p>
      {list.data?.rows.map(h => (
        <div key={h.id} className={`hostel-row${h.active ? '' : ' off'}`}>
          <span><b>{h.name}</b><small>{plural(h.students ?? 0, 'student')}</small></span>
          <Button size="sm" tone="plain" icon="edit" onClick={() => rename(h)} aria-label={translate("Rename {value1}", { value1: h.name })} />
          <Button size="sm" onClick={() => toggle(h)}>{h.active ? translate("Hide") : translate("Show")}</Button>
        </div>
      ))}
      <form className="find-row" onSubmit={add}>
        <input value={name} onChange={e => setName(e.target.value)} placeholder={translate("New hostel name, e.g. Boys Hostel 3")} aria-label={translate("New hostel name")} />
        <Button tone="primary" busy={busy} icon="plus" disabled={!name.trim()}>{translate("Add")}</Button>
      </form>
    </section>
  );
}

/* --------------------------------------------------------------- activity */

type ActivityRow = { id: number; action: string; entity: string | null; entity_id: string | null; detail: string | null; created_at: string; actor_name: string | null; actor_role: string | null };

/** Every recorded action, newest first, 100 per page. The first page refreshes itself, so new entries appear on top. */
function Activity() {
  const [q, setQ] = useState('');
  const grid = useGrid('activity', [q]);
  const page = grid.page;
  const list = useLoad(() => api<{ rows: ActivityRow[]; total: number }>(`/admin/activity?limit=${grid.size}&offset=${grid.offset}${q ? `&q=${encodeURIComponent(q)}` : ''}`), [q, grid.page, grid.size], { every: page === 0 ? 15_000 : undefined });
  const total = list.data?.total ?? 0;
  const first = grid.offset + 1;
  return (
    <div className="stack">
      <div className="filters">
        <input className="grow" value={q} onChange={e => setQ(e.target.value)} placeholder={translate("Search by order no., ID card, person or action")} aria-label={translate("Search activity")} />
        {page === 0 && <span className="live-dot" title={translate("New entries appear automatically")}>{translate("Live")}</span>}
      </div>
      <p className="muted small">{translate("Every important action is recorded here, with who did it and when. Records cannot be edited.")}</p>
      {!list.data ? (list.error ? <ErrorNote error={list.error} retry={list.reload} /> : <Loading />) : (
        <GridFrame grid={grid} total={total} shown={list.data.rows.length}>
          <table className="ledger fit activity-table">
            <thead><tr><th className="num">#</th><th>{translate("When")}</th><th>{translate("Who")}</th><th>{translate("What")}</th><th>{translate("Details")}</th></tr></thead>
            <tbody>
              {list.data.rows.map((a, i) => (
                <tr key={a.id}>
                  <td className="num muted">{first + i}</td>
                  <td className="nowrap">{when(a.created_at)}<small>{ago(a.created_at)}</small></td>
                  <td>{a.actor_name ?? translate("System")}<small>{a.actor_role === 'STUDENT' ? translate("Student") : a.actor_role === 'ADMIN' ? translate("Admin") : a.actor_role ? translate("Staff") : translate("Automatic")}</small></td>
                  <td><b>{actionText(a.action)}</b> {a.entity_id && <span className="ord">{a.entity_id}</span>}</td>
                  <td className="detail">{a.detail}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </GridFrame>
      )}
    </div>
  );
}

/* ------------------------------------------------------- services & prices */

function Services({ retail }: { retail:boolean }) {
  const list = useLoad(() => api<{ rows: Service[] }>('/admin/services'), []);
  const [edit, setEdit] = useState<Service | 'new' | null>(null);
  const { busy, run } = useAction();
  const deleteService = async (service: Service) => {
    if (!window.confirm(translate("Delete “{value1}” from this workspace? Existing orders and invoices will keep their service details.", { value1: service.name }))) return;
    if (await run(() => api(`/admin/services/${service.id}`, { method: 'DELETE' }), translate("Service deleted"))) void list.reload();
  };
  return (
    <section className="ad-card settings-group">
      <div className="row-between"><h2>{translate("Services and prices")}</h2><Button size="sm" icon="plus" onClick={() => setEdit('new')}>{translate("Add service")}</Button></div>
      {!retail && <p className="muted small">{translate("“Hosteler price” is for students with a valid hostel plan; everyone else (plan ended, walk-ins) pays the normal price. Services marked “uses the free kg” are free for hostelers up to the kg limits above.")}</p>}
      {list.error ? <ErrorNote error={list.error} retry={list.reload} /> : !list.data ? <Loading /> : !list.data.rows.length ? <p className="muted small">{translate("No services in this workspace.")}</p> : (
        <table className="mini-table services-table">
          <thead><tr><th>{translate("Service")}</th>{!retail && <th className="num">{translate("Hosteler price")}</th>}<th className="num">{translate("Normal price")}</th><th /></tr></thead>
          <tbody>
            {list.data.rows.map(x => (
              <tr key={x.id} className={x.active ? '' : 'off'}>
                <td><b>{x.name}</b><small>{x.uses_allowance ? translate("Uses the free kg") : x.unit === 'KG' ? translate("Per kg") : translate("Per piece")}{x.active ? '' : translate(", hidden")}</small></td>
                {!retail && <td className="num">{x.uses_allowance && !x.hosteler_rate ? translate("Free") : `${rupees(x.hosteler_rate)}/${x.unit === 'KG' ? 'kg' : 'pc'}`}</td>}
                <td className="num">{rupees(x.rate)}/{x.unit === 'KG' ? translate("kg") : translate("pc")}</td>
                <td className="row-actions">
                  <Button size="sm" tone="plain" icon="edit" onClick={() => setEdit(x)} aria-label={translate("Edit {value1}", { value1: x.name })} />
                  <Button size="sm" tone="danger" icon="x" busy={busy} onClick={() => deleteService(x)} aria-label={translate("Delete {value1}", { value1: x.name })} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {edit && <ServiceForm retail={retail} s={edit === 'new' ? null : edit} close={() => setEdit(null)} onDone={() => { setEdit(null); void list.reload(); }} />}
    </section>
  );
}

function ServiceForm({ retail,s, close, onDone }: { retail:boolean; s: Service | null; close: () => void; onDone: () => void }) {
  const [f, setF] = useState({ name: s?.name ?? '', unit: s?.unit ?? 'PIECE' as 'KG' | 'PIECE', rate: String(s?.rate ?? ''), hosteler_rate: String(s?.hosteler_rate ?? ''), uses_allowance: !!s?.uses_allowance, active: s ? !!s.active : true, sort: String(s?.sort ?? 10) });
  const [garments, setGarments] = useState(() => (s?.garment_rates ?? []).map((g, id) => ({ id, name: g.name, rate: String(g.rate) })));
  const nextGarment = useRef(garments.length);
  const focusGarment = useRef<number | null>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const formId = useId();
  const { busy, error, submit } = useFormAction();
  const save = async (e: FormEvent) => {
    e.preventDefault();
    const body = { ...f, uses_allowance:f.unit==='KG' && f.uses_allowance, garment_rates:f.unit==='PIECE' ? garments.map(g=>({ name:g.name.trim(),rate:Number(g.rate) })) : [], rate: Number(f.rate || 0), hosteler_rate: Number(f.hosteler_rate || 0), sort: Number(f.sort || 0) };
    if (await submit(() => s ? api(`/admin/services/${s.id}`, { method: 'PATCH', body }) : api('/admin/services', { body }), s ? translate("Service saved") : translate("{value1} added", { value1: f.name })) !== undefined) onDone();
  };
  const addGarment = () => {
    const id = nextGarment.current++;
    focusGarment.current = id;
    setGarments(rows => [...rows, { id, name: '', rate: '' }]);
  };
  const editGarment = (id: number, field: 'name' | 'rate', value: string) =>
    setGarments(rows => rows.map(row => row.id === id ? { ...row, [field]: value } : row));
  return (
    <Sheet title={s ? translate("Edit {value1}", { value1: s.name }) : translate("Add a service")} onClose={close} className="service-form-sheet"
      footer={<><Button type="button" onClick={close}>{translate("Cancel")}</Button>
        <Button type="submit" form={formId} tone="primary" busy={busy} disabled={f.name.trim().length < 2}>{s ? translate("Save service") : translate("Add service")}</Button></>}>
      <form id={formId} className="stack" onSubmit={save}>
        <Field label={translate("Name")} hint={translate("Shown on the slip, e.g. Dry cleaning, Blanket wash")}><input value={f.name} onChange={e => setF({ ...f, name: e.target.value })} maxLength={40} /></Field>
        <Segmented label={translate("Charged")} value={f.unit} onChange={unit => setF({ ...f, unit })} options={[{ value: 'KG', label: 'Per kg' }, { value: 'PIECE', label: 'Per piece' }]} />
        <div className="field-row">
          {!retail && <Field label={translate("Hosteler price (₹)")}><input type="number" min="0" step="0.5" value={f.hosteler_rate} onChange={e => setF({ ...f, hosteler_rate: e.target.value })} /></Field>}
          <Field label={translate("Normal price (₹)")}><input type="number" min="0" step="0.5" value={f.rate} onChange={e => setF({ ...f, rate: e.target.value })} /></Field>
        </div>
        {f.unit === 'PIECE' && <section className="garment-prices" aria-labelledby={`${formId}-garments`}>
          <div className="garment-prices-head">
            <h3 id={`${formId}-garments`}>{translate("Garment prices")}</h3>
            <p className="muted small">{translate("Set a per-piece price for each garment the counter can select. These prices apply to everyone.")}</p>
          </div>
          {!!garments.length && <>
            <div className="garment-price-row garment-price-labels" aria-hidden="true"><span>{translate("Garment")}</span><span>{translate("Price (₹)")}</span></div>
            <ul className="garment-price-list">
              {garments.map((g, i) => <li key={g.id} className="garment-price-row">
                <input required maxLength={80} value={g.name} placeholder={translate("e.g. Coat")} aria-label={translate("Garment {value1} name", { value1: i + 1 })}
                  onChange={e => editGarment(g.id, 'name', e.target.value)} ref={input => {
                    if (input && focusGarment.current === g.id) { focusGarment.current = null; input.focus(); }
                  }} />
                <input required type="number" inputMode="decimal" min="0" max="100000" step="0.01" value={g.rate} placeholder="0.00"
                  aria-label={translate("Garment {value1} price per piece in rupees", { value1: i + 1 })} onChange={e => editGarment(g.id, 'rate', e.target.value)} />
                <IconButton type="button" icon="x" label={g.name.trim() ? translate("Remove {value1}", { value1: g.name }) : translate("Remove garment")} onClick={() => {
                  setGarments(rows => rows.filter(row => row.id !== g.id));
                  addButton.current?.focus();
                }} />
              </li>)}
            </ul>
          </>}
          <div className="garment-prices-actions">
            <Button ref={addButton} type="button" icon="plus" onClick={addGarment} disabled={garments.length >= 100}>{translate("Add garment")}</Button>
          </div>
        </section>}
        {!retail && f.unit==='KG' && <Switch checked={f.uses_allowance} onChange={v => setF({ ...f, uses_allowance: v })} label={translate("Uses the free kg")} hint={translate("Weight counts toward the per-order and monthly free kg for hostelers")} />}
        <Switch checked={f.active} onChange={v => setF({ ...f, active: v })} label={translate("Offered at the counter")} hint={translate("Switch off to hide the service from new orders.")} />
        <Field label={translate("Order in the list")} hint={translate("Smaller numbers come first")}><input type="number" min="0" max="999" value={f.sort} onChange={e => setF({ ...f, sort: e.target.value })} /></Field>
        {error && <ErrorNote error={error} />}
      </form>
    </Sheet>
  );
}

/* ----------------------------------------------------------------- UPI QR */

function UpiQrSetting({ onChanged }: { onChanged: () => void }) {
  const info = useLoad(() => api<{ upi_id: string; upi_name: string; has_upi_qr: boolean }>('/payment-info'), []);
  const [preview, setPreview] = useState('');
  const { busy, run } = useAction();
  const file = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!info.data?.has_upi_qr) { setPreview(''); return; }
    let url = '';
    let live = true;
    blobUrl('/upi-qr').then(u => { url = u; if (live) setPreview(u); else URL.revokeObjectURL(u); }).catch(() => {});
    return () => { live = false; if (url) URL.revokeObjectURL(url); };
  }, [info.data?.has_upi_qr, info.data]);
  const upload = async (f: File) => {
    const form = new FormData();
    form.append('qr', f);
    if (await run(() => api('/admin/upi-qr', { form }), translate("UPI QR saved. Students and the counter see it now.")) !== undefined) { invalidatePaymentInfo(); await info.reload(); onChanged(); }
  };
  const remove = async () => {
    if (!window.confirm(translate("Remove the UPI QR? The counter will show a QR made from the UPI ID instead (if set)."))) return;
    if (await run(() => api('/admin/upi-qr', { method: 'DELETE' }), translate("UPI QR removed")) !== undefined) { invalidatePaymentInfo(); await info.reload(); onChanged(); }
  };
  return (
    <div className="upi-setting">
      {preview ? <img src={preview} alt="Current UPI QR" className="qr-img" width={140} height={140} /> : <div className="qr-empty"><Icon name="qr" size={34} /></div>}
      <div className="stack">
        <b>{translate("UPI QR code")}</b>
        <p className="muted small">{translate("Upload the QR from your GPay / PhonePe / Paytm business app (a screenshot or photo is fine). Students see it when they choose UPI; staff mark the order paid after checking the payment.")}</p>
        <input ref={file} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void upload(f); }} />
        <div className="btn-pair">
          <Button size="sm" icon="camera" busy={busy} type="button" onClick={() => file.current?.click()}>{preview ? translate("Replace QR") : translate("Upload QR")}</Button>
          {preview && <Button size="sm" tone="plain" type="button" onClick={remove}>{translate("Remove")}</Button>}
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------ Excel import */

type ImportResult = { created: number; updated?: number; newHostels?: string[]; codes?: ClaimCode[]; accounts?: { name: string; username: string; role: string; tempPassword: string }[] };


function CodeList({ codes }: { codes: ClaimCode[] }) {
  const { run } = useAction();
  if (!codes.length) return <p>{translate("No unclaimed accounts.")}</p>;
  const rows = [['ID card no.', 'Name', 'Claim code', 'Expiry'], ...codes.map(c => [c.idCardNo, c.name, c.code, c.expires])];
  const tsv = rows.map(row => row.join('\t')).join('\n');
  const csvCell = (value: string) => '"' + (/^[=+@\-\t\r]/.test(value) ? "'" : '') + value.replaceAll('"', '""') + '"';
  const csv = rows.map(row => row.map(csvCell).join(',')).join('\r\n');
  return <div className="stack">
    <p>{translate("Give each student their own code privately. Save this list before closing.")}</p>
    <div className="ledger-wrap claim-codes"><table className="mini-table"><thead><tr>{rows[0].map(col => <th key={col}>{col}</th>)}</tr></thead>
      <tbody>{codes.map(c => <tr key={c.idCardNo}><td>{c.idCardNo}</td><td>{c.name}</td><td>{c.code}</td><td>{when(c.expires, 'date')}</td></tr>)}</tbody>
    </table></div>
    <div className="btn-pair">
      <Button onClick={() => run(() => navigator.clipboard.writeText(tsv), translate("Copied"))}>{translate("Copy")}</Button>
      {codes.length === 1 && (navigator.share
        ? <Button onClick={() => run(() => navigator.share({ text: tsv }))}>{translate("Share")}</Button>
        : <a href={`mailto:?subject=${encodeURIComponent('Your Everjoy claim code')}&body=${encodeURIComponent(tsv)}`}>{translate("Share by email")}</a>)}
      <Button onClick={() => run(() => saveDownload(new Blob([csv], { type: 'text/csv' }), 'claim-codes.csv'))}>{translate("Download")}</Button>
      <Button onClick={() => window.print()}>{translate("Print")}</Button>
    </div>
  </div>;
}

type InviteState = 'SENT' | 'ALREADY_SENT' | 'NO_EMAIL';
type InviteResult = InviteState | { error: string };

function ImportInvitations({ codes, onBusy }: { codes: ClaimCode[]; onBusy: (busy: boolean) => void }) {
  const mail = useLoad(() => api<{ configured: boolean; local: boolean }>('/admin/mail-status'), []);
  const [workspace] = useState(selectedWorkspace);
  const [results, setResults] = useState<Record<string, InviteResult>>({});
  const [busy, setBusy] = useState(false);
  const eligible = codes.filter(c => c.hasEmail);
  const completed = eligible.filter(c => typeof results[c.idCardNo] === 'string');
  const sent = completed.filter(c => results[c.idCardNo] !== 'NO_EMAIL').length;
  const noEmail = codes.length - eligible.length + completed.length - sent;
  const failed = eligible.flatMap(c => {
    const result = results[c.idCardNo];
    return typeof result === 'object' ? [{ ...c, error: result.error }] : [];
  });
  const send = async () => {
    const pending = eligible.filter(c => typeof results[c.idCardNo] !== 'string');
    setBusy(true);
    onBusy(true);
    try {
      // Limit simultaneous provider requests while processing large imports in one action.
      let cursor = 0;
      await Promise.all(Array.from({ length: Math.min(pending.length, 4) }, async () => {
        while (cursor < pending.length) {
          const { idCardNo, code } = pending[cursor++];
          let result: InviteResult;
          try {
            result = (await api<{ state: InviteState }>('/admin/students/claim-invite', { workspace, body: { idCardNo, code } })).state;
          } catch (error) {
            result = { error: (error as Error).message };
          }
          setResults(current => ({ ...current, [idCardNo]: result }));
        }
      }));
    } finally {
      setBusy(false);
      onBusy(false);
    }
  };
  return <section className="ad-card stack">
    <h2>{translate("Email registration instructions")}</h2>
    <p>{translate("Send each new student a private invitation with their claim code and instructions for the website and app.")}</p>
    {mail.error && <ErrorNote error={mail.error} retry={mail.reload} />}
    {mail.data && !mail.data.configured && <p className="muted">{mail.data.local ? translate("Test mode. Invitations go to the test outbox.") : translate("Email sending is unavailable until a verified sender is configured in Render.")}</p>}
    <p role="status">{sent} {mail.data?.local ? translate("in test outbox") : translate("sent")} · {noEmail}{" "}{translate("without an email ·")}{" "}{failed.length}{" "}{translate("failed")}{busy && translate(" · {value1} of {value2} processed", { value1: Object.keys(results).length, value2: eligible.length })}</p>
    {eligible.length > completed.length && <Button tone="primary" icon="megaphone" busy={busy} disabled={!mail.data?.configured && !mail.data?.local} onClick={() => void send()}>
      {failed.length ? translate("Retry failed invitations") : translate("Email {value1} {value2}", { value1: eligible.length, value2: eligible.length === 1 ? 'student' : 'students' })}
    </Button>}
    {failed.length > 0 && <details><summary>{translate("Invitations to review")}</summary><ul className="import-errors">
      {failed.map(c => <li key={c.idCardNo}><b>{c.name}</b>{c.error}</li>)}
    </ul></details>}
  </section>;
}

function ImportSheet({ type, close, onDone }: { type: 'students' | 'staff'; close: () => void; onDone: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [errors, setErrors] = useState<{ row: number; message: string }[]>([]);
  const [result, setResult] = useState<ImportResult | null>(null);
  const tpl = useAction();
  const [busy, setBusy] = useState(false);
  const [mailing, setMailing] = useState(false);
  const [error, setError] = useState('');
  const send = async (e: FormEvent) => {
    e.preventDefault();
    if (!file) return;
    setErrors([]); setError(''); setBusy(true);
    const form = new FormData();
    form.append('file', file);
    try {
      const r = await api<ImportResult>(`/admin/import/${type}`, { form });
      setResult(r);
      onDone();
    } catch (err) {
      const ae = err as ApiError;
      setError(ae.message);
      setErrors(ae.details?.errors ?? []);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet title={type === 'students' ? translate("Add students from Excel") : translate("Add staff from Excel")} onClose={() => { if (!mailing) close(); }} size="md">
      {result ? (
        <div className="stack">
          <p className="import-done"><Icon name="check" size={20} />
            {type === 'students'
              ? translate("{value1} added{value2}.{value3}", { value1: plural(result.created, 'student'), value2: result.updated ? `, ${result.updated} updated` : '', value3: result.newHostels?.length ? ` New hostels: ${result.newHostels.join(', ')}.` : '' })
              : translate("{value1} created.", { value1: plural(result.created, 'account') })}
          </p>
          {!!result.codes?.length && <>
            <ImportInvitations codes={result.codes} onBusy={setMailing} />
            <CodeList codes={result.codes} />
          </>}
          {result.accounts && result.accounts.length > 0 && (
            <>
              <p className="muted">{translate("Temporary passwords. Share each one privately; it is shown only now. They choose their own at first sign-in.")}</p>
              <table className="mini-table"><thead><tr><th>{translate("Name")}</th><th>{translate("Username")}</th><th>{translate("Role")}</th><th>{translate("Temporary password")}</th></tr></thead>
                <tbody>{result.accounts.map(a => <tr key={a.username}><td>{a.name}</td><td className="ord">{a.username}</td><td>{a.role === 'ADMIN' ? translate("Admin") : translate("Staff")}</td><td className="ord">{a.tempPassword}</td></tr>)}</tbody>
              </table>
            </>
          )}
          <Button tone="primary" block disabled={mailing} onClick={close}>{translate("Done")}</Button>
        </div>
      ) : (
        <form className="stack" onSubmit={send}>
          <ol className="how">
            <li>{translate("Download the template. Keep the header row as it is.")}</li>
            <li>{translate("Fill one")}{" "}{type === 'students' ? translate("student") : translate("person")}{" "}{translate("per row")}{type === 'students' ? translate(" (Valid Until = last day of the hostel plan, e.g. 2027-05-31)") : translate(" (Role = STAFF or ADMIN)")}.</li>
            <li>{translate("Upload it here. If any row has a problem, nothing is added and each problem is listed.")}</li>
          </ol>
          <Button type="button" icon="download" busy={tpl.busy} onClick={() => tpl.run(() => download(`/admin/import/template/${type}`, `everjoy-${type}-import-template.xlsx`), translate("Template downloaded"))}>{translate("Download template")}</Button>
          <Field label={translate("Filled-in file")} hint={translate(".xlsx from Excel or Google Sheets (File → Download → .xlsx)")}>
            <input type="file" accept=".xlsx,.csv" onChange={e => { setFile(e.target.files?.[0] ?? null); setErrors([]); setError(''); }} />
          </Field>
          {error && <ErrorNote error={error} />}
          {errors.length > 0 && (
            <ul className="import-errors">
              {errors.map((x, i) => <li key={i}><b>{translate("Row")}{" "}{x.row}</b>{x.message}</li>)}
            </ul>
          )}
          <Button tone="primary" block busy={busy} disabled={!file}>{translate("Import")}</Button>
        </form>
      )}
    </Sheet>
  );
}

/* --------------------------------------------------------- hostel plan dates */

function PlanDates({ close, onDone, hostels }: { close: () => void; onDone: () => void; hostels: Hostel[] }) {
  const [f, setF] = useState({ scope: 'ALL' as 'ALL' | 'HOSTEL', hostelId: '', validFrom: '', validUntil: '' });
  const { busy, error, submit } = useFormAction();
  const save = async (e: FormEvent) => {
    e.preventDefault();
    const body = { scope: f.scope, validFrom: f.validFrom, validUntil: f.validUntil, ...(f.scope === 'HOSTEL' ? { hostelId: Number(f.hostelId) } : {}) };
    const r = await submit(() => api<{ changed: number }>('/admin/students/validity', { body }));
    if (r) { toast(translate("Plan date set for {value1}", { value1: plural(r.changed, 'student') })); onDone(); }
  };
  return (
    <Sheet title={translate("Set hostel plan dates")} onClose={close} size="sm">
      <form className="stack" onSubmit={save}>
        <p className="muted small">{translate("For a new semester (January–June or July–December). Outside these dates students pay normal prices. To give one student different dates, open the student and edit.")}</p>
        <Segmented label={translate("Who")} value={f.scope} onChange={scope => setF({ ...f, scope })} options={[{ value: 'ALL', label: 'All approved students' }, { value: 'HOSTEL', label: 'One hostel' }]} />
        {f.scope === 'HOSTEL' && <Field label={translate("Hostel")}><select value={f.hostelId} onChange={e => setF({ ...f, hostelId: e.target.value })}><option value="">{translate("Choose")}</option>{hostels.map(h => <option key={h.id} value={h.id}>{h.name}</option>)}</select></Field>}
        <SemesterChips from={f.validFrom} until={f.validUntil} onPick={(validFrom, validUntil) => setF({ ...f, validFrom, validUntil })} />
        <div className="field-row">
          <Field label={translate("From")}><input type="date" value={f.validFrom} onChange={e => setF({ ...f, validFrom: e.target.value })} /></Field>
          <Field label={translate("Till")}><input type="date" value={f.validUntil} onChange={e => setF({ ...f, validUntil: e.target.value })} /></Field>
        </div>
        <p className="muted small">{translate("Leave both empty to remove the dates.")}</p>
        {error && <ErrorNote error={error} />}
        <Button tone="primary" block busy={busy} disabled={f.scope === 'HOSTEL' && !f.hostelId}>{translate("Save plan date")}</Button>
      </form>
    </Sheet>
  );
}

/* ---------------------------------------------------------- staff work */

type StaffReport = {
  person: { id: number; name: string; login_id: string; role: string };
  taken: { orders: number; clothes: number; kg: number };
  delivered: { orders: number; clothes: number; mismatches: number };
  money: { cash: number; upi: number; payments: number };
  approvals: { approved: number; rejected: number; walkins: number; resets: number };
  complaints: { handled: number; resolved: number };
  room_changes: number; last_active: string | null;
  order_page:{rows:{id:number;order_no:string;received_at:string;weight_kg:number;collected:number}[];more:boolean};
  by_day: { day: string; orders: number; kg: number }[];
};

function StaffWork({ id, name, close }: { id: number; name: string; close: () => void }) {
  const today = todayKey();
  const presets = [
    { key: 'today', label: 'Today', from: today, to: today },
    { key: 'week', label: '7 days', from: shiftDay(today, -6), to: today },
    { key: 'month', label: 'This month', from: `${today.slice(0, 7)}-01`, to: today },
  ];
  const [page,setPage] = useState(0);
  const [r, setRange] = useState({ from: presets[2].from, to: presets[2].to });
  const setR = (range:typeof r) => { setPage(0); setRange(range); };
  const d = useLoad(() => api<StaffReport>(`/admin/staff/${id}/report?from=${r.from}&to=${r.to}&page=${page}`), [id, r.from, r.to, page]);
  const t = d.data;
  return (
    <Sheet title={translate("{value1}: work", { value1: name })} onClose={close} size="md">
      <div className="stack">
        <Segmented label={translate("Period")} value={presets.find(p => p.from === r.from && p.to === r.to)?.key ?? ''} onChange={k => { const p = presets.find(x => x.key === k)!; setR({ from: p.from, to: p.to }); }} options={presets.map(p => ({ value: p.key, label: p.label }))} />
        <div className="field-row">
          <label className="mini-date">{translate("From")}{" "}<input type="date" value={r.from} max={r.to} onChange={e => setR({ ...r, from: e.target.value })} /></label>
          <label className="mini-date">{translate("To")}{" "}<input type="date" value={r.to} min={r.from} onChange={e => setR({ ...r, to: e.target.value })} /></label>
        </div>
        {!t ? (d.error ? <ErrorNote error={d.error} retry={d.reload} /> : <Loading />) : (
          <>
            <p className="muted small">{translate("Last active")}{" "}{t.last_active ? `${ago(t.last_active)} (${when(t.last_active)})` : translate("never")}.</p>
            <div className="work-grid">
              <div><span>{translate("Orders taken")}</span><b>{t.taken.orders}</b><small>{t.taken.clothes}{" "}{translate("clothes,")}{" "}{kg(t.taken.kg)}</small></div>
              <div><span>{translate("Handed over")}</span><b>{t.delivered.orders}</b><small>{t.delivered.mismatches ? translate("{value1} with a count mismatch", { value1: t.delivered.mismatches }) : translate("No count mismatches")}</small></div>
              <div><span>{translate("Money collected")}</span><b>{rupees(Number(t.money.cash) + Number(t.money.upi))}</b><small>{translate("Cash")}{" "}{rupees(t.money.cash)}{translate(", UPI")}{" "}{rupees(t.money.upi)}</small></div>
              <div><span>{translate("Complaints handled")}</span><b>{t.complaints.handled}</b><small>{t.complaints.resolved}{" "}{translate("marked resolved")}</small></div>
              <div><span>{translate("Students approved")}</span><b>{t.approvals.approved}</b><small>{t.approvals.rejected}{" "}{translate("rejected,")}{" "}{t.room_changes}{" "}{translate("room changes")}</small></div>
              <div><span>{translate("Walk-ins and resets")}</span><b>{t.approvals.walkins}</b><small>{plural(Number(t.approvals.resets), 'password reset')}</small></div>
            </div>
            {t.order_page.rows.length > 0 && (
              <><table className="mini-table"><caption>{translate("Orders taken")}</caption>
                <thead><tr><th>{translate("Order")}</th><th>{translate("Received")}</th><th>{translate("Kg")}</th><th>{translate("Collected on order")}</th></tr></thead>
                <tbody>{t.order_page.rows.map(o=><tr key={o.id}><td>{o.order_no}</td><td>{when(o.received_at,'short')}</td><td>{kg(o.weight_kg)}</td><td>{rupees(o.collected)}</td></tr>)}</tbody>
              </table><div className="btn-pair"><Button disabled={!page} onClick={()=>setPage(page-1)}>{translate("Previous")}</Button><Button disabled={!t.order_page.more} onClick={()=>setPage(page+1)}>{translate("Next")}</Button></div></>
            )}
          </>
        )}
      </div>
    </Sheet>
  );
}

/** Whether this server can send email (Render: BREVO_API_KEY and MAIL_FROM). */
function MailStatus() {
  const m = useLoad(() => api<{ configured: boolean; from: string | null; local: boolean }>('/admin/mail-status'), []);
  if (!m.data) return null;
  if (m.data.configured) return <p className="mail-ok"><Icon name="check" size={16} />{translate("Email is set up. Codes are sent from")}{" "}{m.data.from}.</p>;
  if (m.data.local) return <p className="muted small">{translate("Test server: codes are printed in the server window instead of emailed.")}</p>;
  return <p className="mail-off"><Icon name="alert" size={16} />{translate("Set up a sender on the server before enabling email codes.")}</p>;
}

type Series = { prefix: string; suffix: string; from: number; to: number; pad: number; blocked?: CardBlock[] };

/** Only letters and digits, like the server: staff can type a card no. without its signs and spaces. */
const looseCard = (v: string) => v.toUpperCase().replace(/[^\p{L}\p{N}]/gu, '');
const formatCard = (x: Series, n: number) => `${x.prefix}${String(n).padStart(x.pad, '0')}${x.suffix}`;
const cardCount = (x: Series) => (x.to - x.from + 1).toLocaleString(uiLocale());

/** Ready-made patterns the admin can start from. */
const CARD_PATTERNS: Series[] = [
  { prefix: 'A', suffix: '', from: 1, to: 3000, pad: 0 },
  { prefix: 'BLUE-', suffix: '', from: 1, to: 500, pad: 3 },
  { prefix: 'H1/', suffix: '', from: 1, to: 200, pad: 0 },
  { prefix: '', suffix: '-B', from: 1, to: 999, pad: 0 },
  { prefix: '#', suffix: '', from: 100, to: 999, pad: 0 },
];

/** Text equal apart from extra digits on the inside (A and A1). Same check as the server. */
const textFits = (x: string, y: string, atEnd: boolean) => {
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  const rest = atEnd ? long.slice(0, long.length - short.length) : long.slice(short.length);
  return (atEnd ? long.endsWith(short) : long.startsWith(short)) && /^\d*$/.test(rest);
};
/** Could a card of this series be read as an order no.? */
const looksLikeOrders = (x: Series, f: OrderNoFormat) => {
  const d = todayKey();
  return textFits(looseCard(x.prefix), looseCard(fillDate(f.prefix.toUpperCase(), d)), false) && textFits(looseCard(x.suffix), looseCard(fillDate(f.suffix.toUpperCase(), d)), true);
};

type CardBlock = { from: number; to: number; reason: 'LOST' | 'DAMAGED' | 'REMOVED' | 'OTHER'; note: string };
const BLOCK_REASONS: { value: CardBlock['reason']; label: string }[] = [
  { value: 'LOST', label: 'Lost' }, { value: 'DAMAGED', label: 'Damaged' }, { value: 'REMOVED', label: 'Taken out of use' }, { value: 'OTHER', label: 'Other' },
];
const blockedCount = (x: Series) => (x.blocked ?? []).reduce((n, b) => n + b.to - b.from + 1, 0);

/** "12, 40-45" → [{12,12}, {40,45}], or the first problem. */
function parseNumbers(text: string, x: Series): { ranges: { from: number; to: number }[]; problem: string | null } {
  const ranges: { from: number; to: number }[] = [];
  for (const part of text.split(/[,\s]+/).filter(Boolean)) {
    const m = /^(\d{1,6})(?:[-–](\d{1,6}))?$/.exec(part);
    if (!m) return { ranges, problem: `“${part}” is not a number or a range like 40-45.` };
    const a = Number(m[1]), b = Number(m[2] ?? m[1]);
    if (a > b) return { ranges, problem: `In ${part} the first number is bigger than the second.` };
    if (a < x.from || b > x.to) return { ranges, problem: `${part} is outside this series (${x.from} to ${x.to}).` };
    ranges.push({ from: a, to: b });
  }
  return { ranges, problem: ranges.length ? null : 'Type card numbers, e.g. 12, 40-45.' };
}

/** Cards of one series that must not be given at the counter: lost, damaged, taken out of use. */
function BlockedCards({ x, onChange }: { x: Series; onChange: (blocked: CardBlock[]) => void }) {
  const [text, setText] = useState('');
  const [reason, setReason] = useState<CardBlock['reason']>('LOST');
  const [note, setNote] = useState('');
  const blocked = x.blocked ?? [];
  const parsed = parseNumbers(text, x);
  const label = (b: CardBlock) => b.from === b.to ? formatCard(x, b.from) : `${formatCard(x, b.from)} – ${formatCard(x, b.to)}`;
  const add = () => {
    if (parsed.problem) return;
    onChange([...blocked, ...parsed.ranges.map(r => ({ ...r, reason, note: note.trim().slice(0, 80) }))]);
    setText(''); setNote('');
  };
  return (
    <div className="blocked-panel">
      <p className="muted small">{translate("Staff can’t give these cards at the counter. Type the numbers only, e.g.")}{" "}<b>12, 40-45</b>.</p>
      {blocked.length > 0 && (
        <ul className="blocked-list">
          {blocked.map((b, i) => (
            <li key={i}>
              <b className="card-no">{label(b)}</b>
              <span>{BLOCK_REASONS.find(r => r.value === b.reason)?.label}{b.note ? `: ${b.note}` : ''}</span>
              <Button size="sm" tone="plain" icon="x" type="button" aria-label={translate("Allow {value1} again", { value1: label(b) })} onClick={() => onChange(blocked.filter((_, j) => j !== i))} />
            </li>
          ))}
        </ul>
      )}
      <div className="blocked-add">
        <Field label={translate("Card numbers")}><input value={text} onChange={e => setText(e.target.value)} placeholder="12, 40-45" inputMode="numeric" /></Field>
        <Field label={translate("Why")}>
          <select value={reason} onChange={e => setReason(e.target.value as CardBlock['reason'])}>{BLOCK_REASONS.map(r => <option key={r.value} value={r.value}>{translate(r.label)}</option>)}</select>
        </Field>
        <Field label={translate("Note (optional)")}><input value={note} onChange={e => setNote(e.target.value)} placeholder={translate("e.g. torn, lost on 20 Nov")} maxLength={80} /></Field>
        <Button type="button" icon="plus" disabled={!!parsed.problem} onClick={add}>{translate("Add")}</Button>
      </div>
      {text && parsed.problem && <p className="bad small">{parsed.problem}</p>}
    </div>
  );
}

type SeriesForm = { prefix: string; suffix: string; from: string; to: string; zeros: boolean };
const BLANK_SERIES: SeriesForm = { prefix: '', suffix: '', from: '1', to: '', zeros: false };
const toForm = (x: Series): SeriesForm => ({ prefix: x.prefix, suffix: x.suffix, from: String(x.from).padStart(x.pad, '0'), to: String(x.to).padStart(x.pad, '0'), zeros: x.pad > 0 });

/** Basket cards tab: the card series the counter uses (anything before and after the number), and a builder with a live preview. */
function CardSeries({ series, orderFormat, onChange, required, onRequired }: { series: Series[]; orderFormat: OrderNoFormat; onChange: (s: Series[]) => void; required: boolean; onRequired: (v: boolean) => void }) {
  const [f, setF] = useState<SeriesForm>(BLANK_SERIES);
  const [editing, setEditing] = useState<number | null>(null);
  const [blocking, setBlocking] = useState<number | null>(null);
  const from = Number(f.from), to = Number(f.to);
  const draft: Series = {
    prefix: f.prefix.toUpperCase().replace(/\s+/g, ' ').trimStart(),
    suffix: f.suffix.toUpperCase().replace(/\s+/g, ' ').trimEnd(),
    from, to, pad: f.zeros ? Math.max(f.from.length, f.to.length) : 0,
  };
  const problem = !f.from || !f.to ? 'Enter the first and the last number.'
    : from > to ? '“From” must not be bigger than “To”.'
    : draft.prefix.length > 12 || draft.suffix.length > 12 ? 'Up to 12 characters before and after the number.'
    : /[<>"`\\]/.test(draft.prefix + draft.suffix) ? 'These signs can’t be used: < > " ` \\'
    : looksLikeOrders(draft, orderFormat) ? `These cards look like your order numbers (${formatOrderNo(orderFormat, orderFormat.start)}). Use other letters or signs.`
    : series.some((x, i) => i !== editing && looseCard(x.prefix) === looseCard(draft.prefix) && looseCard(x.suffix) === looseCard(draft.suffix) && x.from <= to && from <= x.to)
      ? 'These cards overlap a series you already have.'
      : null;
  const sample = problem ? [] : [...new Set([from, from + 1, from + 2].filter(n => n < to))];
  const digits = (v: string) => v.replace(/\D/g, '').slice(0, 6);

  const save = () => {
    if (problem) return;
    const next = [...series];
    // An edited series keeps its not-usable cards that are still inside it.
    if (editing !== null) next[editing] = { ...draft, blocked: (series[editing].blocked ?? []).filter(b => b.from >= from && b.to <= to) }; else next.push({ ...draft, blocked: [] });
    onChange(next);
    setF(BLANK_SERIES);
    setEditing(null);
  };
  const edit = (i: number) => { setF(toForm(series[i])); setEditing(i); };
  const remove = (i: number) => { onChange(series.filter((_, j) => j !== i)); setBlocking(null); if (editing === i) { setEditing(null); setF(BLANK_SERIES); } };

  return (
    <div className="settings-cards cards-tab">
      <section className="ad-card settings-group">
        <h2>{translate("Basket cards")}</h2>
        <p className="muted small">{translate("The numbered card hung on each laundry basket. At the counter staff pick the series and type only the number: 256 becomes A256. A card stays on one basket until it is collected, then it can be used again. Numbers outside a series, cards marked not usable and cards on a basket waiting for pickup are refused.")}</p>
        <Switch checked={required} onChange={onRequired} label={translate("Card no. needed for every order")} hint={translate("Off: staff can leave it empty.")} />
        <div className="series-head"><h3>{translate("Your card series")}</h3>{series.length > 0 && <span className="muted small">{series.length}{" "}{translate("of 20")}</span>}</div>
        {series.length ? (
          <ul className="series-list">
            {series.map((x, i) => (
              <li key={i} className={editing === i ? 'editing' : ''}>
                <span className="series-range"><b className="card-no">{formatCard(x, x.from)}</b><span className="muted">{translate("to")}</span><b className="card-no">{formatCard(x, x.to)}</b></span>
                <small className="muted">{cardCount(x)}{" "}{translate("cards")}{blockedCount(x) ? <>, <span className="bad">{blockedCount(x)}{" "}{translate("not usable")}</span></> : null}</small>
                <span className="series-actions">
                  <Button size="sm" tone="plain" type="button" aria-expanded={blocking === i} onClick={() => setBlocking(blocking === i ? null : i)}>{translate("Not usable")}</Button>
                  <Button size="sm" tone="plain" type="button" onClick={() => edit(i)}>{translate("Edit")}</Button>
                  <Button size="sm" tone="plain" icon="x" type="button" aria-label={translate("Remove series {value1}", { value1: formatCard(x, x.from) })} onClick={() => remove(i)} />
                </span>
                {blocking === i && <BlockedCards x={x} onChange={blocked => onChange(series.map((y, j) => j === i ? { ...y, blocked } : y))} />}
              </li>
            ))}
          </ul>
        ) : (
          <p className="series-empty">{translate("No series yet, so staff can type any card no. Add a series to accept only your own cards.")}</p>
        )}
      </section>

      <section className="ad-card settings-group series-builder">
        <h2>{editing !== null ? translate("Change series") : translate("Add a series")}</h2>
        <p className="muted small">{translate("Put anything before or after the number: letters, a word, signs like - / # or a hostel code.")}</p>
        <div className="series-fields">
          <Field label={translate("Before the number")}><input value={f.prefix} onChange={e => setF({ ...f, prefix: e.target.value.slice(0, 12) })} placeholder={translate("e.g. A, BLUE-, H1/")} autoCapitalize="characters" spellCheck={false} /></Field>
          <Field label={translate("From")}><input inputMode="numeric" value={f.from} onChange={e => { const v = digits(e.target.value); setF({ ...f, from: v, zeros: f.zeros || (v.length > 1 && v.startsWith('0')) }); }} placeholder="1" /></Field>
          <Field label={translate("To")}><input inputMode="numeric" value={f.to} onChange={e => setF({ ...f, to: digits(e.target.value) })} placeholder="3000" /></Field>
          <Field label={translate("After the number")}><input value={f.suffix} onChange={e => setF({ ...f, suffix: e.target.value.slice(0, 12) })} placeholder={translate("e.g. -B, /H2")} autoCapitalize="characters" spellCheck={false} /></Field>
        </div>
        <label className="check-line"><input type="checkbox" checked={f.zeros} onChange={e => setF({ ...f, zeros: e.target.checked })} />{translate("Same number of digits on every card (0001, 0002 … 3000)")}</label>

        <div className={`card-preview${problem ? ' empty' : ''}`} aria-live="polite">
          {problem ? <span>{f.to || f.prefix || f.suffix ? problem : translate("Fill in the boxes to see how the cards will look.")}</span> : (
            <>
              <span className="card-preview-label">{translate("Cards will look like")}</span>
              <span className="card-preview-row">
                {sample.map(n => <b key={n} className="card-no">{formatCard(draft, n)}</b>)}
                {to - from > 3 && <span className="muted">…</span>}
                <b className="card-no">{formatCard(draft, to)}</b>
              </span>
              <small>{cardCount(draft)}{" "}{translate("cards. Staff can type them without signs or spaces:")}{" "}{looseCard(formatCard(draft, to)).toLowerCase()}{" "}{translate("finds")}{" "}{formatCard(draft, to)}.</small>
            </>
          )}
        </div>

        <div className="series-buttons">
          {editing !== null && <Button type="button" tone="plain" onClick={() => { setEditing(null); setF(BLANK_SERIES); }}>{translate("Cancel")}</Button>}
          <Button type="button" tone="primary" icon={editing !== null ? 'check' : 'plus'} disabled={!!problem || series.length >= 20 && editing === null} onClick={save}>{editing !== null ? translate("Update series") : translate("Add series")}</Button>
        </div>

        <div className="series-patterns">
          <span className="muted small">{translate("Start from an example:")}</span>
          {CARD_PATTERNS.map(x => (
            <button key={formatCard(x, x.from)} type="button" onClick={() => { setF(toForm(x)); }}>{formatCard(x, x.from)} – {formatCard(x, x.to)}</button>
          ))}
        </div>
        <p className="muted small">{translate("Then press “Save rules” below. Two series that could give the same card no. are not allowed.")}</p>
      </section>
    </div>
  );
}

/* ---------------------------------------------------------- order numbers */

type OrderNoFormat = { prefix: string; suffix: string; pad: number; start: number; reset: 'NEVER' | 'YEARLY' | 'FY' | 'MONTHLY' };
const ORDER_DATE_PARTS = ['{YYYY}', '{YY}', '{MM}', '{FY}'];

/** Indian financial year: 2026-11-25 → "26-27" (April to March). */
const financialYear = (day: string) => {
  const y = Number(day.slice(0, 4)), m = Number(day.slice(5, 7));
  const a = m >= 4 ? y : y - 1;
  return `${String(a % 100).padStart(2, '0')}-${String((a + 1) % 100).padStart(2, '0')}`;
};
const fillDate = (t: string, day: string) =>
  t.replace(/\{YYYY\}/g, day.slice(0, 4)).replace(/\{YY\}/g, day.slice(2, 4)).replace(/\{MM\}/g, day.slice(5, 7)).replace(/\{FY\}/g, financialYear(day));
const formatOrderNo = (f: OrderNoFormat, n: number, day = todayKey()) =>
  `${fillDate(f.prefix.toUpperCase(), day)}${String(n).padStart(f.pad, '0')}${fillDate(f.suffix.toUpperCase(), day)}`;

/** Same rules as the server, so the admin sees the problem while typing. */
function orderNoProblem(f: OrderNoFormat) {
  const all = (f.prefix + f.suffix).toUpperCase();
  if (!f.start || f.start < 1) return 'Enter the first number (1 or more).';
  if (f.prefix.length > 20 || f.suffix.length > 20) return 'Up to 20 characters before and after the number.';
  if (/[<>"`\\:]/.test(all)) return 'These signs can’t be used: < > " ` \\ :';
  const unknown = (all.match(/\{[^}]*\}?/g) ?? []).filter(t => !ORDER_DATE_PARTS.includes(t));
  if (unknown.length) return `${unknown[0]} is not a date part. Use the date buttons below.`;
  const has = (...t: string[]) => t.some(p => all.includes(p));
  if (f.reset === 'YEARLY' && !has('{YYYY}', '{YY}')) return 'Numbers start again every year, so add the year to the order no. Otherwise numbers would repeat.';
  if (f.reset === 'FY' && !has('{FY}')) return 'Numbers start again every financial year, so add the financial year to the order no. Otherwise numbers would repeat.';
  if (f.reset === 'MONTHLY' && !(has('{MM}') && has('{YYYY}', '{YY}', '{FY}'))) return 'Numbers start again every month, so add the month and the year to the order no. Otherwise numbers would repeat.';
  return null;
}

const ORDER_PATTERNS: { label: string; f: OrderNoFormat }[] = [
  { label: 'EJ-1001', f: { prefix: 'EJ-', suffix: '', pad: 0, start: 1001, reset: 'NEVER' } },
  { label: 'INV/26-27/0001', f: { prefix: 'INV/{FY}/', suffix: '', pad: 4, start: 1, reset: 'FY' } },
  { label: 'LDY2611-001', f: { prefix: 'LDY{YY}{MM}-', suffix: '', pad: 3, start: 1, reset: 'MONTHLY' } },
  { label: '2026/00001/EVJ', f: { prefix: '{YYYY}/', suffix: '/EVJ', pad: 5, start: 1, reset: 'YEARLY' } },
  { label: 'EVERJOY#5001', f: { prefix: 'EVERJOY#', suffix: '', pad: 0, start: 5001, reset: 'NEVER' } },
];
const DATE_BUTTONS = [
  { part: '{YYYY}', label: 'Year', example: (d: string) => d.slice(0, 4) },
  { part: '{YY}', label: 'Year (short)', example: (d: string) => d.slice(2, 4) },
  { part: '{MM}', label: 'Month', example: (d: string) => d.slice(5, 7) },
  { part: '{FY}', label: 'Financial year', example: financialYear },
];
const RESET_LABEL: Record<OrderNoFormat['reset'], string> = {
  NEVER: 'Never: keep counting up',
  FY: 'Every financial year (1 April)',
  YEARLY: 'Every year (1 January)',
  MONTHLY: 'Every month',
};

/** Order numbers tab: the admin's own style of order no. (like an invoice no.), with a live preview. */
function OrderNoStyle({ f, saved, onChange }: { f: OrderNoFormat; saved: OrderNoFormat; onChange: (f: OrderNoFormat) => void }) {
  const info = useLoad(() => api<{ last: { order_no: string; received_at: string } | null; next: string; next_n: number; total: number }>('/admin/order-no'), [JSON.stringify(saved)]);
  const [focus, setFocus] = useState<'prefix' | 'suffix'>('prefix');
  const today = todayKey();
  const problem = orderNoProblem(f);
  const set = (patch: Partial<OrderNoFormat>) => onChange({ ...f, ...patch });
  const addPart = (part: string) => set(focus === 'prefix' ? { prefix: f.prefix + part } : { suffix: f.suffix + part });
  const changed = JSON.stringify(f) !== JSON.stringify(saved);
  // Same style as saved: numbering carries on from the counter. A new style starts at "Start at".
  const sameCounter = f.prefix.toUpperCase() === saved.prefix && f.suffix.toUpperCase() === saved.suffix && f.reset === saved.reset;
  const base = sameCounter && info.data ? Math.max(f.start, info.data.next_n) : f.start;

  return (
    <div className="settings-cards cards-tab">
      <section className="ad-card settings-group">
        <h2>{translate("Order numbers")}</h2>
        <p className="muted small">{translate("Every order gets its own no., like an invoice no. It is printed on the student’s slip, in the register and in reports.")}</p>
        <dl className="order-no-facts">
          <div><dt>{translate("Last order no. given")}</dt><dd>{info.data?.last ? <><b className="order-no-chip">{info.data.last.order_no}</b><small className="muted">{when(info.data.last.received_at, 'date')}</small></> : <span className="muted">{translate("No orders yet")}</span>}</dd></div>
          <div><dt>{translate("Next order no.")}</dt><dd>{info.data ? <b className="order-no-chip next">{info.data.next}</b> : <span className="muted">…</span>}{changed && <small className="muted">{translate("Changes after you save")}</small>}</dd></div>
          <div><dt>{translate("Orders so far")}</dt><dd>{info.data ? info.data.total.toLocaleString(uiLocale()) : '…'}</dd></div>
        </dl>
        <ul className="rule-list">
          <li><Icon name="check" size={16} />{translate("An order no. is never given twice. If your style would repeat a no. that was used before, that no. is skipped.")}</li>
          <li><Icon name="check" size={16} />{translate("A new style applies to new orders only. Old orders keep their numbers.")}</li>
          <li><Icon name="check" size={16} />{translate("Staff can find an order by typing it without signs or spaces, e.g.")}{" "}{codeLike(formatOrderNo(f, f.start || 1, today))}.</li>
        </ul>
      </section>

      <section className="ad-card settings-group series-builder">
        <h2>{translate("Order no. style")}</h2>
        <p className="muted small">{translate("Put anything before or after the number: letters, a word, signs like - / # and the date.")}</p>
        <div className="series-fields order-fields">
          <Field label={translate("Before the number")}><input value={f.prefix} onFocus={() => setFocus('prefix')} onChange={e => set({ prefix: e.target.value.slice(0, 20) })} placeholder={translate("e.g. EJ-, INV/")} autoCapitalize="characters" spellCheck={false} /></Field>
          <Field label={translate("Start at")}><input inputMode="numeric" value={f.start || ''} onChange={e => set({ start: Number(e.target.value.replace(/\D/g, '').slice(0, 8)) })} placeholder="1001" /></Field>
          <Field label={translate("Digits")}>
            <select value={f.pad} onChange={e => set({ pad: Number(e.target.value) })}>
              <option value={0}>1, 2, 3 …</option>
              {[3, 4, 5, 6].map(d => <option key={d} value={d}>{'1'.padStart(d, '0')}</option>)}
            </select>
          </Field>
          <Field label={translate("After the number")}><input value={f.suffix} onFocus={() => setFocus('suffix')} onChange={e => set({ suffix: e.target.value.slice(0, 20) })} placeholder={translate("e.g. /H1")} autoCapitalize="characters" spellCheck={false} /></Field>
        </div>
        <div className="date-parts">
          <span className="muted small">{translate("Add the date")}{" "}{focus === 'prefix' ? translate("before") : translate("after")}{" "}{translate("the number:")}</span>
          {DATE_BUTTONS.map(b => <button key={b.part} type="button" onClick={() => addPart(b.part)}>{translate(b.label)} <b>{b.example(today)}</b></button>)}
        </div>
        <Field label={translate("Start numbering again")}>
          <select value={f.reset} onChange={e => set({ reset: e.target.value as OrderNoFormat['reset'] })}>
            {(Object.keys(RESET_LABEL) as OrderNoFormat['reset'][]).map(k => <option key={k} value={k}>{translate(RESET_LABEL[k])}</option>)}
          </select>
        </Field>

        <div className={`card-preview${problem ? ' empty' : ''}`} aria-live="polite">
          {problem ? <span>{problem}</span> : (
            <>
              <span className="card-preview-label">{translate("New orders will look like")}</span>
              <span className="card-preview-row">
                {[0, 1, 2].map(i => <b key={i} className="order-no-chip">{formatOrderNo(f, base + i, today)}</b>)}
                <span className="muted">…</span>
              </span>
              {sameCounter && base > f.start && <small>{translate("Numbering carries on after the last order in this style (")}{base - 1}).</small>}
              {f.reset !== 'NEVER' && <small>{translate("On")}{" "}{f.reset === 'MONTHLY' ? translate("the 1st of next month") : f.reset === 'FY' ? translate("1 April") : translate("1 January")}{" "}{translate("the date part changes and numbering starts again at")}{" "}{f.start}.</small>}
            </>
          )}
        </div>

        <div className="series-patterns">
          <span className="muted small">{translate("Start from an example:")}</span>
          {ORDER_PATTERNS.map(x => <button key={x.label} type="button" onClick={() => onChange(x.f)}>{formatOrderNo(x.f, x.f.start, today)}</button>)}
        </div>
        <p className="muted small">{translate("Then press “Save rules” below.")}</p>
      </section>
    </div>
  );
}
const codeLike = (no: string) => no.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/* ------------------------------------------------------------------ stats */

type TAT = { orders: number; ready: number; collected: number; to_ready_h: number | null; wait_h: number | null; total_h: number | null; on_time: number | null };
type StatsData = {
  from: string; to: string; by: By;
  overall: TAT;
  byService: (TAT & { name: string })[];
  byStaff: { name: string; taken: number; marked_ready: number; to_ready_h: number | null; handed_over: number; wait_h: number | null }[];
  complaints: {
    total: number; open: number; per_100_orders: number | null; students: number; share_of_customers: number | null; resolve_h: number | null;
    series: { key: string; count: number }[]; byCategory: { name: string; count: number }[];
    repeat: { name: string; id_card_no: string; complaints: number }[];
  };
};

/** 30 h → "30 h", 54 h → "2.3 days" */
const fmtH = (h: number | null) => (h === null ? '–' : h < 48 ? `${h} h` : `${Math.round((h / 24) * 10) / 10} days`);

/** How fast the laundry works (per service and per person) and how often students complain. */
function Stats({ place }: { place: Place }) {
  const today = officeDate(place);
  const presets = [
    { key: '7', label: '7 days', from: shiftDay(today, -6), to: today, by: 'day' as By },
    { key: '14', label: '14 days', from: shiftDay(today, -13), to: today, by: 'day' as By },
    { key: '30', label: '30 days', from: shiftDay(today, -29), to: today, by: 'day' as By },
    { key: 'week12', label: '12 weeks', from: shiftDay(today, -83), to: today, by: 'week' as By },
    { key: 'year', label: '12 months', from: shiftDay(today, -364), to: today, by: 'month' as By },
  ];
  const [p, setP] = useState(presets[2]);
  const [view, setView] = useState<'operations' | 'people' | 'business'>('operations');
  const d = useLoad(() => api<StatsData>(`/admin/stats?from=${p.from}&to=${p.to}&by=${p.by}`), [p.key]);
  const t = d.data;
  const maxReady = Math.max(1, ...(t?.byService.map(x => x.to_ready_h ?? 0) ?? [1]));
  return (
    <div className="stack admin-report-layout">
      <div className="filters">
        <Segmented label={translate("Period")} value={p.key} onChange={k => setP(presets.find(x => x.key === k)!)} options={presets.map(x => ({ value: x.key, label: x.label }))} />
        <span className="muted small">{when(`${p.from}T12:00:00`, 'date')} – {when(`${p.to}T12:00:00`, 'date')}</span>
      </div>
      <Segmented label={translate("Analytics section")} value={view} onChange={setView}
        options={[{ value: 'operations', label: 'Operations' }, { value: 'people', label: 'People' }, { value: 'business', label: place.id < 0 ? 'Workspaces' : place.kind === 'RETAIL' ? 'Retail' : 'Campus' }]} />
      {!t ? (d.error ? <ErrorNote error={d.error} retry={d.reload} /> : <Loading />) : (
        <>
          <div className="kpis" hidden={view !== 'operations'}>
            <Kpi label={translate("Drop-off → ready")} value={fmtH(t.overall.to_ready_h)} note="average turnaround" />
            <Kpi label={translate("Ready → collected")} value={fmtH(t.overall.wait_h)} note="how long baskets wait" />
            <Kpi label={translate("Drop-off → collected")} value={fmtH(t.overall.total_h)} note={`${t.overall.collected} of ${t.overall.orders} orders collected`} />
            <Kpi label={translate("Ready on time")} value={t.overall.on_time === null ? '–' : `${t.overall.on_time}%`} note="by the promised time" warn={t.overall.on_time !== null && t.overall.on_time < 80} />
            <Kpi label={translate("Complaints")} value={String(t.complaints.total)} note={t.complaints.per_100_orders === null ? 'no orders' : `${t.complaints.per_100_orders} per 100 orders`} warn={(t.complaints.per_100_orders ?? 0) > 5} />
          </div>

          <ManagerStats key={p.key} from={p.from} to={p.to} view={view}/>
          <section className="ad-card" hidden={view !== 'operations'}>
            <h2>{translate("Turnaround by service")}</h2>
            {!t.byService.length ? <p className="muted">{translate("No orders in this period.")}</p> : (
              <div className="ledger-wrap flat">
                <table className="ledger fit">
                  <thead><tr><th>{translate("Service")}</th><th className="num">{translate("Orders")}</th><th>{translate("Drop-off → ready")}</th><th className="num">{translate("Ready → collected")}</th><th className="num">{translate("Total")}</th><th className="num">{translate("On time")}</th></tr></thead>
                  <tbody>{t.byService.map(x => (
                    <tr key={x.name}>
                      <td><b>{x.name}</b><small>{x.ready}{" "}{translate("ready,")}{" "}{x.collected}{" "}{translate("collected")}</small></td>
                      <td className="num">{x.orders}</td>
                      <td><span className="meter-row"><span className="hbar" style={{ width: `${((x.to_ready_h ?? 0) / maxReady) * 100}%` }} /><b>{fmtH(x.to_ready_h)}</b></span></td>
                      <td className="num">{fmtH(x.wait_h)}</td>
                      <td className="num">{fmtH(x.total_h)}</td>
                      <td className="num">{x.on_time === null ? '–' : <span className={x.on_time < 80 ? 'bad' : ''}>{x.on_time}%</span>}</td>
                    </tr>
                  ))}</tbody>
                </table>
              </div>
            )}
          </section>

          <section className="ad-card" hidden={view !== 'people'}>
            <h2>{translate("Staff")}</h2>
            <p className="muted small">{translate("Who took orders, who marked them ready (and how long after drop-off), and who handed them over. “Automatic” is the automatic status step.")}</p>
            {!t.byStaff.length ? <p className="muted">{translate("No activity in this period.")}</p> : (
              <div className="ledger-wrap flat">
                <table className="ledger fit">
                  <thead><tr><th>{translate("Person")}</th><th className="num">{translate("Orders taken")}</th><th className="num">{translate("Marked ready")}</th><th className="num">{translate("Avg time to ready")}</th><th className="num">{translate("Handed over")}</th><th className="num">{translate("Avg wait before pickup")}</th></tr></thead>
                  <tbody>{t.byStaff.map(x => (
                    <tr key={x.name}><td><b>{x.name}</b></td><td className="num">{x.taken}</td><td className="num">{x.marked_ready}</td><td className="num">{fmtH(x.to_ready_h)}</td><td className="num">{x.handed_over}</td><td className="num">{fmtH(x.wait_h)}</td></tr>
                  ))}</tbody>
                </table>
              </div>
            )}
          </section>

          <div className="ad-grid">
            <section className="ad-card chart-card">
              <h2>{translate("Complaints per")}{" "}{p.by === 'day' ? translate("day") : p.by === 'week' ? translate("week") : translate("month")}</h2>
              <DayBars days={t.complaints.series.map(x => ({ day: x.key, orders: x.count, kg: 0 }))} by={p.by} unit="complaint" />
            </section>
            <section className="ad-card report-block">
              <h2>{translate("Complaint frequency")}</h2>
              <Row k="Complaints" v={t.complaints.total} />
              <Row k="Still open" v={t.complaints.open} warn={t.complaints.open > 0} />
              <Row k="Per 100 orders" v={t.complaints.per_100_orders ?? '–'} />
              <Row k="People who complained" v={`${t.complaints.students}${t.complaints.share_of_customers !== null ? ` (${t.complaints.share_of_customers}% of customers)` : ''}`} />
              <Row k="Average time to resolve" v={fmtH(t.complaints.resolve_h)} />
            </section>
          </div>
          <div className="ad-grid">
            <ReportBlock title={translate("Complaints by type")}>
              {t.complaints.byCategory.length ? <table className="mini-table"><tbody>{t.complaints.byCategory.map(c => <tr key={c.name}><td>{c.name}</td><td className="num">{c.count}</td></tr>)}</tbody></table> : <p className="muted">{translate("No complaints.")}</p>}
            </ReportBlock>
            <ReportBlock title={translate("Complain often (2 or more)")}>
              {t.complaints.repeat.length ? <table className="mini-table"><tbody>{t.complaints.repeat.map(c => <tr key={c.id_card_no}><td>{c.name}<small>{c.id_card_no}</small></td><td className="num">{c.complaints}</td></tr>)}</tbody></table> : <p className="muted">{translate("Nobody complained more than once.")}</p>}
            </ReportBlock>
          </div>
        </>
      )}
    </div>
  );
}

const Kpi = ({ label, value, note, warn }: { label: string; value: string; note?: string; warn?: boolean }) => (
  <div className={`kpi${warn ? ' warn' : ''}`}><span>{translate(label)}</span><b>{value}</b>{note && <small>{translate(note)}</small>}</div>
);
