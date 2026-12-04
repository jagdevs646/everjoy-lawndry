import { translate } from './i18n';
/* Building blocks shared by the staff counter and the admin office. */
import { FormEvent, useEffect, useRef, useState } from 'react';
import { api, Complaint, Hostel, Order, Plan, Service, Student, Usage } from './api';
import { InvoiceQuote, InvoiceSummary } from './invoice';
import { eventLabel } from './student';
import { CodeEntry, isConfirmed, SignoffRecord, useSignRules } from './signoff';
import { ago, kg, planPeriod, plural, rupees, semesterOptions, shrinkPhoto, toast, useAction, useFormAction, useLoad, when } from './lib';
import { Avatar, Button, Empty, ErrorNote, Field, Icon, Loading, PayPill, Photo, Segmented, Sheet, isAwaiting, StatusPill, Stepper, UpiQr } from './ui';

export type OpsSettings = { max_kg_per_order: number; express_enabled: boolean; express_fee: number; pay_before_pickup: boolean; monthly_kg_limit: number; monthly_order_limit: number; max_active_orders: number;
  allow_paid_extra: boolean; extra_rate_per_kg: number; upi_id: string; upi_name: string; has_upi_qr: boolean;
  card_required?: boolean; card_series?: { prefix: string; suffix?: string; from: number; to: number; pad?: number }[]; semester_start?: string; semester_end?: string;
  sign_dropoff?: boolean; sign_pickup?: boolean };
export type CounterStudent = Student & { usage: Usage; open: Order[]; orders?: Order[]; plan: Plan; cooldown?: { until: string; timezone: string } | null };
export type { Service };

/** “Wash & fold”, “Ironing only (6 pcs)”: what was done, in a few words. */
export const serviceLine = (o: Pick<Order, 'service_name' | 'service'>) => `${o.service_name || 'Wash & fold'}${o.service === 'EXPRESS' ? ', express' : ''}`;

const isOpen = (o: Order) => ['RECEIVED', 'WASHING', 'READY'].includes(o.status);

/* ------------------------------------------------------------ order sheet */

export function OrderSheet({ id, close, onChanged, isAdmin, payFirst }: { id: number; close: () => void; onChanged?: () => void; isAdmin: boolean; payFirst: boolean }) {
  const d = useLoad(() => api<Order & Partial<InvoiceQuote>>(`/ops/orders/${id}`), [id]);
  const [mode, setMode] = useState<'view' | 'handover' | 'fix' | 'cancel' | 'pay' | 'waive' | 'card' | 'sign' | 'dropoff-override'>('view');
  const { busy, run } = useAction();
  const changed = (o: Order) => { d.set(o); setMode('view'); onChanged?.(); };
  const setStatus = async (status: string) => {
    if (await run(() => api('/ops/orders/status', { body: { ids: [id], status } }), translate("Marked {value1}", { value1: status === 'READY' ? 'ready' : status.toLowerCase() }))) { await d.reload(); onChanged?.(); }
  };
  const o = d.data;
  const person = o?.customer_type === 'NON_STUDENT' ? 'customer' : 'student';
  return (
    <Sheet title={o ? o.order_no : translate("Order")} onClose={close} size="md" className="order-sheet">
      {!o ? (d.error ? <ErrorNote error={d.error} retry={d.reload} /> : <Loading />) : mode === 'handover' ? (
        <HandOver o={o} payFirst={payFirst} isAdmin={isAdmin} onDone={changed} onCancel={() => setMode('view')} />
      ) : mode === 'sign' ? (
        <div className="stack">
          <CodeEntry o={o} kind="DROPOFF" autoStart onDone={r => { d.set(r); setMode('view'); onChanged?.(); }} onBack={() => { setMode('view'); void d.reload(); }} />
        </div>
      ) : mode === 'card' ? (
        <ChangeCard o={o} onDone={changed} onCancel={() => setMode('view')} />
      ) : mode === 'fix' ? (
        <FixOrder o={o} onDone={changed} onCancel={() => setMode('view')} />
      ) : mode === 'cancel' || mode === 'waive' || mode === 'dropoff-override' ? (
        <ReasonForm o={o} kind={mode} onDone={changed} onCancel={() => setMode('view')} />
      ) : mode === 'pay' ? (
        <PayForm o={o} onDone={changed} onCancel={() => setMode('view')} />
      ) : (
        <div className="stack">
          <div className="os-head">
            <StatusPill status={o.status} late={o.late} awaiting={isAwaiting(o)} />
            <PayPill o={o} />
            {o.service === 'EXPRESS' && <span className="pill express">{translate("Express")}</span>}
            {o.cooldown_override_until && <span className="pill acc-suspended">{translate("Taken during cooldown")}</span>}
          </div>
          <StudentLine o={o} />
          {o.payment_status === 'DUE' && <p className="order-balance">{translate("Balance due")}{" "}<b>{rupees(o.amount)}</b></p>}
          {!!o.items?.length && <InvoiceSummary quote={{items:o.items, amount:o.amount, subtotal:o.subtotal ?? o.amount,
            express_fee:o.express_fee ?? 0, gst_rate:o.gst_rate ?? 0, gst_amount:o.gst_amount ?? 0}}/>}
          <dl className="facts">
            <div><dt>{o.basket_cards ? translate("Basket cards") : translate("Basket card")}</dt><dd className="big">{o.tag_no ? <span className="card-no">{o.basket_cards || o.tag_no}</span> : <span className="muted">{translate("None")}</span>}</dd></div>
            {o.laundry_office_name && <div><dt>{translate("Laundry office")}</dt><dd>{o.laundry_office_name}<small>{o.laundry_office_location}</small></dd></div>}
            <div><dt>{translate("Clothes")}</dt><dd className="big">{o.clothes_count}{o.returned_count != null ? <small> / {o.returned_count}{" "}{translate("returned")}</small> : null}</dd></div>
            <div><dt>{translate("Weight")}</dt><dd className="big">{kg(o.weight_kg)}</dd></div>
            <div><dt>{translate("Received")}</dt><dd>{when(o.received_at, 'short')}<small>{o.received_by_name}</small></dd></div>
            <div><dt>{o.ready_at ? translate("Ready") : translate("Expected")}</dt><dd>{when(o.ready_at || o.expected_at, 'short')}</dd></div>
            {o.delivered_at && <div><dt>{translate("Handed over")}</dt><dd>{when(o.delivered_at, 'short')}<small>{o.delivered_by_name}</small></dd></div>}
            <div><dt>{translate("Service")}</dt><dd>{serviceLine(o)}{o.customer_kind === 'WALKIN' ? <small>{translate("Walk-in customer")}</small> : null}</dd></div>
            {o.amount > 0 && !o.items?.length && <div><dt>{translate("Amount")}</dt><dd>{rupees(o.amount)}<small>{o.charge_note || (o.extra_kg ? translate("{value1} over limit", { value1: kg(o.extra_kg) }) : '')}{o.paid_ref ? translate(" Ref {value1}", { value1: o.paid_ref }) : ''}</small></dd></div>}
            {o.intake_mode && <div><dt>{translate("Payment at intake")}</dt><dd>{o.intake_mode === 'CASH' ? translate("Cash") : 'UPI'}</dd></div>}
          </dl>
          {o.confirm_requests?.some(r => r.kind === 'PICKUP') && isOpen(o) && (
            <button type="button" className="sf-callout" onClick={() => setMode('handover')}><Icon name="lock" />{translate("A hand-over code is waiting on the")}{" "}{person}{translate("’s phone")}<Icon name="next" size={18} /></button>
          )}
          {o.note && <p className="note-line"><Icon name="tag" size={16} />{o.note}</p>}
          {o.cancel_reason && <p className="note-line bad"><Icon name="x" size={16} />{o.cancel_reason}</p>}
          {isOpen(o) && (
            <>
              {isAwaiting(o) && <p className="lane-note"><Icon name="lock" size={18} />{translate("The")}{" "}{person}{" "}{translate("still needs to confirm the drop-off")}{o.dropoff_ack === 'DISPUTED' ? translate(" and has reported a problem") : ''}{translate(". Once confirmed, the order can move on.")}</p>}
              <div className="status-row" role="group" aria-label={translate("Change status")}>
                {(['RECEIVED', 'WASHING', 'READY'] as const).map(s => (
                  <button key={s} className={o.status === s ? 'on' : ''} disabled={busy || o.status === s || isAwaiting(o)} onClick={() => setStatus(s)}>{s === 'READY' ? translate("Ready") : s[0] + s.slice(1).toLowerCase()}</button>
                ))}
              </div>
              {o.payment_status === 'DUE' && payFirst && !isAwaiting(o)
                ? <Button tone="primary" size="lg" block icon="rupee" onClick={() => setMode('pay')}>{translate("Record payment")}</Button>
                : <Button tone="primary" size="lg" block icon="check" onClick={() => setMode('handover')}>{translate("Hand over to")}{" "}{person}</Button>}
              <details className="order-remedies"><summary>{translate("More order actions")}</summary>
              <div className="minor-actions">
                {o.payment_status === 'DUE' && (!payFirst || isAwaiting(o)) && <Button size="sm" icon="rupee" onClick={() => setMode('pay')}>{translate("Record payment")}</Button>}
                {o.payment_status === 'DUE' && payFirst && !isAwaiting(o) && <Button size="sm" icon="check" onClick={() => setMode('handover')}>{translate("Hand over to")}{" "}{person}</Button>}
                <Button size="sm" icon="tag" onClick={() => setMode('card')}>{o.basket_cards ? translate("Change cards") : o.tag_no ? translate("Change card") : translate("Add card")}</Button>
                {!o.items?.length && (isAdmin || o.status === 'RECEIVED') && <Button size="sm" icon="edit" onClick={() => setMode('fix')}>{translate("Correct weight or count")}</Button>}
                {(isAdmin || o.status === 'RECEIVED') && <Button size="sm" tone="danger" icon="x" onClick={() => setMode('cancel')}>{translate("Cancel order")}</Button>}
                {isAdmin && o.payment_status === 'DUE' && <Button size="sm" onClick={() => setMode('waive')}>{translate("Waive payment")}</Button>}
              </div></details>
            </>
          )}
          <h3 className="sub">{person === 'customer' ? translate("Counter and customer confirmations") : translate("Student confirmation")}</h3>
          <SignoffRecord o={o} showEvidence />
          {isOpen(o) && !isConfirmed(o.dropoff_ack) && o.dropoff_ack !== 'OVERRIDE' && o.customer_kind !== 'WALKIN' && (
            <div className="minor-actions">
              <Button size="sm" tone={isAwaiting(o) ? 'primary' : undefined} icon="lock" onClick={() => setMode('sign')}>{translate("Confirm the drop-off with the")}{" "}{person}{translate("’s code")}</Button>
              {isAdmin && isAwaiting(o) && <Button size="sm" onClick={() => setMode('dropoff-override')}>{translate("Count as received without the code")}</Button>}
            </div>
          )}
          <h3 className="sub">{translate("Timeline")}</h3>
          <ol className="timeline">
            {o.events?.map((e, i) => <li key={i}><b>{eventLabel(e.type)}</b>{e.note && <span>{e.note}</span>}<small>{when(e.at, 'short')}{e.by_name ? `, ${e.by_name}` : ''}</small></li>)}
          </ol>
        </div>
      )}
    </Sheet>
  );
}

export function StudentLine({ o, photoSize = 44 }: { o: Pick<Order, 'student_name' | 'id_card_no' | 'hostel_name' | 'room_no' | 'mobile' | 'student_photo' | 'customer_type'>; photoSize?: number }) {
  return (
    <div className="student-line">
      <Avatar name={o.student_name || '?'} photo={o.student_photo} size={photoSize} />
      <span><b>{o.student_name}</b><small>{o.customer_type==='NON_STUDENT'?<>{translate("Non-student ·")}{" "}{o.mobile}</>:<>ID {o.id_card_no}, {o.hostel_name}{translate(", room")}{" "}{o.room_no}</>}</small></span>
      {o.mobile && <a className="icon-btn" href={`tel:${o.mobile}`} aria-label={translate("Call {value1}", { value1: o.student_name })}><Icon name="phone" /></a>}
    </div>
  );
}

/**
 * The handover step: count clothes back and settle any payment, then the student confirms with the code
 * on their phone (staff type it in). Walk-in customers have no app: staff hand over directly. The admin
 * alone may hand over without the code, with a reason.
 */
export function HandOver({ o, payFirst, onDone, onCancel, isAdmin }: { o: Order & Partial<InvoiceQuote>; payFirst: boolean; onDone: (o: Order) => void; onCancel?: () => void; isAdmin?: boolean }) {
  const rules = useSignRules();
  const [count, setCount] = useState(String(o.clothes_count));
  const [note, setNote] = useState('');
  const [method, setMethod] = useState<'CASH' | 'UPI'>(o.intake_mode || 'CASH');
  const [ref, setRef] = useState('');
  const [override, setOverride] = useState(false);
  const [why, setWhy] = useState('');
  const waiting = o.confirm_requests?.some(r => r.kind === 'PICKUP');
  const [askCode, setAskCode] = useState(!!waiting);
  const { busy, error, submit } = useFormAction();
  const walkIn = o.customer_kind === 'WALKIN';
  const person = o.customer_type === 'NON_STUDENT' ? 'customer' : 'student';
  const mismatch = Number(count) !== o.clothes_count;
  const needsPay = o.payment_status === 'DUE';
  const codeNeeded = rules.sign_pickup && !walkIn && !override;
  const start = { returnedCount: Number(count), note: mismatch ? note : '', ...(needsPay ? { payMethod: method, payRef: ref } : {}) };

  const go = async (e: FormEvent) => {
    e.preventDefault();
    if (codeNeeded) { setAskCode(true); return; }
    const r = await submit(() => api<Order>(`/ops/orders/${o.id}/deliver`, { body: { ...start, ...(override ? { override: why.trim() } : {}) } }), translate("{value1} handed over", { value1: o.order_no }));
    if (r) onDone(r);
  };

  if (askCode) return <CodeEntry o={o} kind="PICKUP" start={waiting ? undefined : start} autoStart={!waiting} onDone={onDone} onBack={() => setAskCode(false)} />;

  return (
    <form className="handover stack" onSubmit={go}>
      {o.laundry_office_name && <p className="note-line"><Icon name="building" size={18} /><span><b>{o.laundry_office_name}</b>{' · '}{o.laundry_office_location}</span></p>}
      {o.status !== 'READY' && <p className="warn-line"><Icon name="alert" size={18} />{translate("This order is still marked “")}{o.status.toLowerCase()}{translate("”. Only hand over if the clothes are really done.")}</p>}
      {o.basket_cards && o.items?.length && <section className="handover-baskets">
        <h3>{translate("Gather all baskets for this order")}</h3>
        <ul>{o.items.map((line, i) => <li key={i}>
          <span>{line.service_name}{line.garment ? ` · ${line.garment}` : ''} <small>({plural(line.clothes_count, 'piece')})</small></span>
          <b>{line.tag_no ? translate("Card {value1}", { value1: line.tag_no }) : translate("No card")}</b>
        </li>)}</ul>
      </section>}
      <div className="count-check">
        <span>{translate("Given at drop-off")}</span>
        <b>{o.clothes_count}</b>
        <span>{translate("Count now")}</span>
        <Stepper value={count} onChange={setCount} min={0} max={300} label={translate("clothes returned")} />
      </div>
      {mismatch && (
        <Field label={translate("Why is the count different?")} error={!note.trim() ? translate("Required when the count does not match") : null}>
          <input value={note} onChange={e => setNote(e.target.value)} placeholder={translate("e.g. 1 shirt still drying, {value1} informed", { value1: person })} />
        </Field>
      )}
      {needsPay && (
        <div className="pay-box">
          <b>{translate("Collect")}{" "}{rupees(o.amount)}{payFirst ? translate(" before handing over") : ''}</b>
          <Segmented label={translate("Payment method")} value={method} onChange={setMethod} options={[{ value: 'CASH', label: 'Cash' }, { value: 'UPI', label: 'UPI' }]} />
          {method === 'UPI' && <>
            <UpiQr amount={o.amount} note={o.order_no} size={180} hint={translate("Mark paid after you see the payment on the {value1}’s phone or in your UPI app.", { value1: person })} />
            <input value={ref} onChange={e => setRef(e.target.value)} placeholder={translate("UPI ref / last 4 digits (optional)")} aria-label={translate("UPI reference")} />
          </>}
        </div>
      )}
      {rules.sign_pickup && !walkIn && <p className="code-ask"><Icon name="lock" size={18} />{translate("Next, a code appears on")}{" "}{o.student_name}{translate("’s phone. They read it out and you type it in: that confirms they received the clothes.")}</p>}
      {walkIn && <p className="code-ask muted">{translate("Walk-in customer: no app, so you confirm the hand-over here.")}</p>}
      {isAdmin && rules.sign_pickup && !walkIn && (
        <label className="check-line"><input type="checkbox" checked={override} onChange={e => setOverride(e.target.checked)} />{translate("Hand over without the code (admin)")}</label>
      )}
      {override && (
        <Field label={translate("Why can’t the {value1} give the code?", { value1: person })} hint={translate("Saved in the register and the activity log.")}>
          <input value={why} onChange={e => setWhy(e.target.value)} placeholder={person === 'customer' ? translate("e.g. dead phone battery, contact details checked") : translate("e.g. dead phone battery, ID card checked")} maxLength={200} />
        </Field>
      )}
      {error && <ErrorNote error={error} />}
      <Button tone="primary" size="lg" block busy={busy} icon="check" disabled={(mismatch && !note.trim()) || (override && why.trim().length < 5)}>
        {codeNeeded ? <>{translate("Hand over")}{" "}{plural(Number(count) || 0, 'piece')}{translate(": ask for the code")}</> : <>{translate("Hand over")}{" "}{plural(Number(count) || 0, 'piece')}{needsPay ? translate(", {value1} received", { value1: rupees(o.amount) }) : ''}</>}
      </Button>
      {onCancel && <Button tone="plain" block type="button" onClick={onCancel}>{translate("Back")}</Button>}
    </form>
  );
}

function ChangeCard({ o, onDone, onCancel }: { o: Order & Partial<InvoiceQuote>; onDone: (o: Order) => void; onCancel: () => void }) {
  const [tag, setTag] = useState(o.tag_no ?? '');
  const perService = (o.items?.length ?? 0) > 1;
  const [lineCards, setLineCards] = useState(() => {
    const hasAssignments = o.items?.some(line => line.tag_no);
    return o.items?.map(line => (hasAssignments ? line.tag_no : o.tag_no) ?? '') ?? [];
  });
  const { busy, error, submit } = useFormAction();
  const save = async (e: FormEvent) => {
    e.preventDefault();
    const r = await submit(() => api<Order>(`/ops/orders/${o.id}/card`, { method: 'PATCH', body: perService ? { lineCards } : { tagNo: tag } }), translate("Basket cards updated"));
    if (r) onDone(r);
  };
  return (
    <form className="stack" onSubmit={save}>
      {perService ? <div className="stack">
        <p className="muted small">{translate("Use the same number for services packed together.")}</p>
        {o.items!.map((line, i) => <Field key={i} label={translate("Basket card · {value1}{value2}", { value1: line.service_name, value2: line.garment ? ` · ${line.garment}` : '' })}>
          <input value={lineCards[i]} onChange={e => setLineCards(rows => rows.map((value, index) => index === i ? e.target.value.toUpperCase() : value))}
            placeholder={translate("Card number")} maxLength={60} autoComplete="off" spellCheck={false} />
        </Field>)}
      </div> : <div className="card-box">
        <span>{translate("Basket card no.")}</span>
        <CardInput value={tag} onChange={setTag} exceptOrderId={o.id} autoFocus />
      </div>}
      {error && <ErrorNote error={error} />}
      <Button tone="primary" block busy={busy}>{perService ? translate("Save basket cards") : translate("Save card")}</Button>
      <Button tone="plain" block type="button" onClick={onCancel}>{translate("Back")}</Button>
    </form>
  );
}

function FixOrder({ o, onDone, onCancel }: { o: Order; onDone: (o: Order) => void; onCancel: () => void }) {
  const [w, setW] = useState(String(o.weight_kg));
  const [c, setC] = useState(String(o.clothes_count));
  const [reason, setReason] = useState('');
  const { busy, error, submit } = useFormAction();
  const save = async (e: FormEvent) => {
    e.preventDefault();
    const r = await submit(() => api<Order>(`/ops/orders/${o.id}`, { method: 'PATCH', body: { weightKg: Number(w), clothesCount: Number(c), reason } }), translate("Order corrected. The student was told."));
    if (r) onDone(r);
  };
  return (
    <form className="stack" onSubmit={save}>
      <div className="field-row">
        <Field label={translate("Weight (kg)")}><Stepper value={w} onChange={setW} step={0.1} decimals={1} min={o.unit === 'PIECE' ? 0 : 0.1} max={50} label={translate("weight")} /></Field>
        <Field label={translate("Clothes")}><Stepper value={c} onChange={setC} min={1} max={300} label={translate("clothes")} /></Field>
      </div>
      <Field label={translate("Reason")}><input value={reason} onChange={e => setReason(e.target.value)} placeholder={translate("e.g. Re-weighed, scale was not zeroed")} /></Field>
      {error && <ErrorNote error={error} />}
      <Button tone="primary" block busy={busy} disabled={reason.trim().length < 3}>{translate("Save correction")}</Button>
      <Button tone="plain" block type="button" onClick={onCancel}>{translate("Back")}</Button>
    </form>
  );
}

function ReasonForm({ o, kind, onDone, onCancel }: { o: Order; kind: 'cancel' | 'waive' | 'dropoff-override'; onDone: (o: Order) => void; onCancel: () => void }) {
  const [reason, setReason] = useState('');
  const { busy, error, submit } = useFormAction();
  const save = async (e: FormEvent) => {
    e.preventDefault();
    const r = await submit(() => api<Order>(`/ops/orders/${o.id}/${kind}`, { body: { reason } }), kind === 'cancel' ? translate("{value1} cancelled", { value1: o.order_no }) : kind === 'waive' ? translate("Payment waived") : translate("{value1} counted as received", { value1: o.order_no }));
    if (r) onDone(r);
  };
  return (
    <form className="stack" onSubmit={save}>
      <p>{kind === 'cancel' ? translate("Cancel {value1}? The student is notified and the order no longer counts toward their monthly limit.", { value1: o.order_no }) : kind === 'waive' ? translate("Waive {value1} for {value2}? This is recorded in the activity log.", { value1: rupees(o.amount), value2: o.order_no }) : translate("Count {value1} as received without the student’s code? Use this only when the student cannot give the code (for example a lost phone). The reason is kept with the order and in the activity log.", { value1: o.order_no })}</p>
      <Field label={translate("Reason")}><input value={reason} onChange={e => setReason(e.target.value)} autoFocus /></Field>
      {error && <ErrorNote error={error} />}
      <Button tone={kind === 'cancel' ? 'danger' : 'primary'} block busy={busy} disabled={reason.trim().length < 3}>{kind === 'cancel' ? translate("Cancel order") : kind === 'waive' ? translate("Waive payment") : translate("Count as received")}</Button>
      <Button tone="plain" block type="button" onClick={onCancel}>{translate("Back")}</Button>
    </form>
  );
}

function PayForm({ o, onDone, onCancel }: { o: Order; onDone: (o: Order) => void; onCancel: () => void }) {
  const [method, setMethod] = useState<'CASH' | 'UPI'>(o.intake_mode || 'CASH');
  const [ref, setRef] = useState('');
  const { busy, error, submit } = useFormAction();
  const save = async (e: FormEvent) => {
    e.preventDefault();
    const r = await submit(() => api<Order>(`/ops/orders/${o.id}/pay`, { body: { method, ref } }), translate("{value1} recorded", { value1: rupees(o.amount) }));
    if (r) onDone(r);
  };
  return (
    <form className="stack" onSubmit={save}>
      <p className="big-amount">{rupees(o.amount)}</p>
      <Segmented label={translate("Payment method")} value={method} onChange={setMethod} options={[{ value: 'CASH', label: 'Cash' }, { value: 'UPI', label: 'UPI' }]} />
      {method === 'UPI' && <>
        <UpiQr amount={o.amount} note={o.order_no} size={200} hint={translate("Ask the student to scan this. Mark paid only after you see the payment.")} />
        <Field label={translate("UPI reference (optional)")}><input value={ref} onChange={e => setRef(e.target.value)} /></Field>
      </>}
      {error && <ErrorNote error={error} />}
      <Button tone="primary" block busy={busy}>{translate("Mark as paid")}</Button>
      <Button tone="plain" block type="button" onClick={onCancel}>{translate("Back")}</Button>
    </form>
  );
}

/* ---------------------------------------------------------- student sheet */

export function StudentSheet({ id, close, onChanged, isAdmin, onOpenOrder }: { id: number; close: () => void; onChanged?: () => void; isAdmin: boolean; onOpenOrder: (id: number) => void }) {
  const d = useLoad(() => api<CounterStudent>(`/ops/students/${id}`), [id]);
  const [mode, setMode] = useState<'view' | 'edit' | 'reject' | 'suspend' | 'room-reject'>('view');
  const [temp, setTemp] = useState('');
  const { busy, run } = useAction();
  const done = (s?: CounterStudent) => { if (s) d.set({ ...d.data!, ...s }); setMode('view'); onChanged?.(); };
  const approve = async () => done(await run(() => api<CounterStudent>(`/ops/students/${id}/review`, { body: { decision: 'APPROVE' } }), translate("Student approved")));
  const approveRoom = async () => done(await run(() => api<CounterStudent>(`/ops/students/${id}/room-change`, { body: { decision: 'APPROVE' } }), translate("Room change approved")));
  const reactivate = async () => done(await run(() => api<CounterStudent>(`/ops/students/${id}/status`, { body: { status: 'ACTIVE' } }), translate("Account active again")));
  const reset = async () => {
    if (!window.confirm(translate("Give this student a new temporary password? Their old password stops working."))) return;
    const r = await run(() => api<{ tempPassword: string }>(`/ops/students/${id}/reset-password`, { method: 'POST' }));
    if (r) setTemp(r.tempPassword);
  };
  const s = d.data;
  return (
    <Sheet title={s ? s.name : translate("Student")} onClose={close} size="md">
      {!s ? (d.error ? <ErrorNote error={d.error} retry={d.reload} /> : <Loading />) : mode === 'edit' ? (
        <EditStudent s={s} isAdmin={isAdmin} onDone={done} onCancel={() => setMode('view')} />
      ) : mode === 'room-reject' ? (
        <RoomReject s={s} onDone={done} onCancel={() => setMode('view')} />
      ) : mode === 'reject' || mode === 'suspend' ? (
        <StudentReason s={s} kind={mode} onDone={done} onCancel={() => setMode('view')} />
      ) : (
        <div className="stack">
          <StudentPhoto s={s} onChanged={n => done({ ...s, ...n })} />
          <StudentFacts s={s} />
          {s.status === 'PENDING' && (
            <div className="approve-box">
              <p>{translate("Check this ID card no. and name on the university portal, and look at the student’s physical ID card.")}</p>
              <div className="btn-pair">
                <Button tone="good" size="lg" icon="check" busy={busy} onClick={approve}>{translate("Approve")}</Button>
                <Button tone="danger" size="lg" icon="x" onClick={() => setMode('reject')}>{translate("Reject")}</Button>
              </div>
            </div>
          )}
          {s.pending_hostel_id && (
            <div className="approve-box">
              <p><b>{translate("Wants to move")}</b>{" "}{translate("from")}{" "}{s.hostel_name}{translate(", room")}{" "}{s.room_no}{" "}{translate("to")}{" "}<b>{s.pending_hostel_name}{translate(", room")}{" "}{s.pending_room_no}</b>{s.change_requested_at ? translate(" (asked {value1})", { value1: ago(s.change_requested_at) }) : ''}{translate(". Check the hostel allotment list before approving.")}</p>
              <div className="btn-pair">
                <Button tone="good" icon="check" busy={busy} onClick={approveRoom}>{translate("Approve move")}</Button>
                <Button tone="danger" icon="x" onClick={() => setMode('room-reject')}>{translate("Not approved")}</Button>
              </div>
            </div>
          )}
          {s.review_note && s.status !== 'ACTIVE' && <p className="note-line bad"><Icon name="alert" size={16} />{s.review_note}</p>}
          {temp && (
            <div className="temp-pass" role="status">
              <span>{translate("Temporary password")}</span>
              <b>{temp}</b>
              <small>{translate("Tell the student. They will choose a new one after signing in. It is shown only once.")}</small>
            </div>
          )}
          <div className="minor-actions">
            <Button size="sm" icon="edit" onClick={() => setMode('edit')}>{translate("Edit details")}</Button>
            <Button size="sm" icon="lock" busy={busy} onClick={reset}>{translate("Reset password")}</Button>
            {isAdmin && s.status === 'ACTIVE' && <Button size="sm" tone="danger" onClick={() => setMode('suspend')}>{translate("Put on hold")}</Button>}
            {isAdmin && (s.status === 'SUSPENDED' || s.status === 'REJECTED') && <Button size="sm" onClick={reactivate}>{translate("Make active")}</Button>}
          </div>
          <h3 className="sub">{translate("Orders")}</h3>
          {s.orders?.length ? (
            <ul className="mini-orders">
              {s.orders.map(o => (
                <li key={o.id}><button onClick={() => onOpenOrder(o.id)}>
                  <b>{o.order_no}</b><span>{when(o.received_at, 'date')}, {o.clothes_count}{" "}{translate("clothes,")}{" "}{kg(o.weight_kg)}</span><StatusPill status={o.status} late={o.late} awaiting={isAwaiting(o)} />
                </button></li>
              ))}
            </ul>
          ) : <p className="muted">{translate("No orders yet.")}</p>}
        </div>
      )}
    </Sheet>
  );
}

export function StudentFacts({ s }: { s: CounterStudent }) {
  const label: Record<string, string> = { ACTIVE: 'Approved', PENDING: 'Waiting for approval', REJECTED: 'Rejected', SUSPENDED: 'On hold' };
  return (
    <dl className="facts">
      <div><dt>{translate("ID card no.")}</dt><dd className="big">{s.id_card_no}</dd></div>
      <div><dt>{translate("Account")}</dt><dd>{s.left_at ? <span className="pill acc-suspended">{translate("Left hostel")}</span> : <span className={`pill acc-${s.status.toLowerCase()}`}>{translate(label[s.status])}</span>}</dd></div>
      <div><dt>{translate("Hostel")}</dt><dd>{s.kind === 'WALKIN' ? translate("Walk-in customer") : <>{s.hostel_name}{translate(", room")}{" "}{s.room_no}</>}</dd></div>
      <div><dt>{translate("Hostel plan")}</dt><dd>{s.plan.hosteler ? (planPeriod(s.valid_from, s.valid_until) || translate("Valid")) : <span className="pill pay-due">{translate("Normal prices")}</span>}<small>{s.plan.label}</small></dd></div>
      <div><dt>{translate("Mobile")}</dt><dd><a href={`tel:${s.mobile}`}>{s.mobile}</a></dd></div>
      {s.kind !== 'WALKIN' && <div><dt>{translate("University email")}</dt><dd>{s.email ? <>{s.email}<small>{s.email_verified_at ? translate("Confirmed with a code") : translate("Not confirmed yet")}</small></> : <span className="muted">{translate("Not given")}</span>}</dd></div>}
      <div><dt>{translate("This month")}</dt><dd>{plural(s.usage.orders, 'order')}, {kg(s.usage.kg)}{s.usage.kg_limit ? <small>{kg(s.usage.kg_left)}{" "}{translate("left of")}{" "}{kg(s.usage.kg_limit)}</small> : null}</dd></div>
      <div><dt>{translate("Registered")}</dt><dd>{when(s.created_at, 'date')}{s.reviewed_by_name ? <small>{translate("Checked by")}{" "}{s.reviewed_by_name}</small> : null}</dd></div>
    </dl>
  );
}

function EditStudent({ s, isAdmin, onDone, onCancel }: { s: CounterStudent; isAdmin: boolean; onDone: (s: CounterStudent) => void; onCancel: () => void }) {
  const hostels = useLoad(() => api<{ hostels: Hostel[] }>('/public/info'), []);
  void isAdmin;
  const [f, setF] = useState<Record<string, string>>({ name: s.name, idCardNo: s.id_card_no, mobile: s.mobile, hostelId: String(s.hostel_id), roomNo: s.room_no,
    validFrom: s.valid_from ?? '', validUntil: s.valid_until ?? '', email: s.email ?? '' });
  const { busy, error, submit } = useFormAction();
  const save = async (e: FormEvent) => {
    e.preventDefault();
    const r = await submit(() => api<CounterStudent>(`/ops/students/${s.id}`, { method: 'PATCH', body: f }), translate("Details saved"));
    if (r) onDone(r);
  };
  return (
    <form className="stack" onSubmit={save}>
      <Field label={translate("Full name")}><input value={f.name} onChange={e => setF({ ...f, name: e.target.value })} /></Field>
      <Field label={translate("ID card no.")}><input value={f.idCardNo} onChange={e => setF({ ...f, idCardNo: e.target.value })} autoCapitalize="characters" /></Field>
      <Field label={translate("Mobile")}><input value={f.mobile} onChange={e => setF({ ...f, mobile: e.target.value })} inputMode="tel" /></Field>
      <div className="field-row">
        <Field label={translate("Hostel")}>
          <select value={f.hostelId} onChange={e => setF({ ...f, hostelId: e.target.value })}>
            {(hostels.data?.hostels ?? [{ id: s.hostel_id, name: s.hostel_name }]).map(h => <option key={h.id} value={h.id}>{h.name}</option>)}
          </select>
        </Field>
        <Field label={translate("Room no.")}><input value={f.roomNo} onChange={e => setF({ ...f, roomNo: e.target.value })} /></Field>
      </div>
      {s.kind !== 'WALKIN' && <>
        <Field label={translate("University email")} hint={translate("Sign-in codes go here. Changing it signs the student out on all phones.")}><input type="email" value={f.email} onChange={e => setF({ ...f, email: e.target.value })} inputMode="email" autoCapitalize="none" /></Field>
        <fieldset className="plan-fields">
          <legend>{translate("Hostel plan (semester)")}</legend>
          <SemesterChips from={f.validFrom} until={f.validUntil} onPick={(from, until) => setF({ ...f, validFrom: from, validUntil: until })} />
          <div className="field-row">
            <Field label={translate("From")}><input type="date" value={f.validFrom} onChange={e => setF({ ...f, validFrom: e.target.value })} /></Field>
            <Field label={translate("Till")}><input type="date" value={f.validUntil} onChange={e => setF({ ...f, validUntil: e.target.value })} /></Field>
          </div>
          <p className="muted small">{translate("Outside these dates the student pays normal prices. Leave both empty for no dates.")}</p>
        </fieldset>
      </>}
      {error && <ErrorNote error={error} />}
      <Button tone="primary" block busy={busy}>{translate("Save details")}</Button>
      <Button tone="plain" block type="button" onClick={onCancel}>{translate("Back")}</Button>
    </form>
  );
}

function RoomReject({ s, onDone, onCancel }: { s: CounterStudent; onDone: (s: CounterStudent) => void; onCancel: () => void }) {
  const [note, setNote] = useState('');
  const { busy, error, submit } = useFormAction();
  const save = async (e: FormEvent) => {
    e.preventDefault();
    const r = await submit(() => api<CounterStudent>(`/ops/students/${s.id}/room-change`, { body: { decision: 'REJECT', note } }), translate("The student was told"));
    if (r) onDone(r);
  };
  return (
    <form className="stack" onSubmit={save}>
      <p>{s.name}{" "}{translate("stays in")}{" "}{s.hostel_name}{translate(", room")}{" "}{s.room_no}.</p>
      <Field label={translate("Why not?")} hint={translate("The student sees this message")}><input value={note} onChange={e => setNote(e.target.value)} placeholder={translate("e.g. Room 512 is not on the allotment list")} autoFocus /></Field>
      {error && <ErrorNote error={error} />}
      <Button tone="danger" block busy={busy} disabled={note.trim().length < 3}>{translate("Keep the old room")}</Button>
      <Button tone="plain" block type="button" onClick={onCancel}>{translate("Back")}</Button>
    </form>
  );
}

function StudentReason({ s, kind, onDone, onCancel }: { s: CounterStudent; kind: 'reject' | 'suspend'; onDone: (s: CounterStudent) => void; onCancel: () => void }) {
  const [note, setNote] = useState('');
  const { busy, error, submit } = useFormAction();
  const save = async (e: FormEvent) => {
    e.preventDefault();
    const r = await submit(() => kind === 'reject'
      ? api<CounterStudent>(`/ops/students/${s.id}/review`, { body: { decision: 'REJECT', note } })
      : api<CounterStudent>(`/ops/students/${s.id}/status`, { body: { status: 'SUSPENDED', note } }), kind === 'reject' ? translate("Registration rejected. The student can fix and resubmit.") : translate("Account put on hold"));
    if (r) onDone(r);
  };
  return (
    <form className="stack" onSubmit={save}>
      <Field label={kind === 'reject' ? translate("What is wrong?") : translate("Reason for hold")} hint={translate("The student sees this message")}>
        <input value={note} onChange={e => setNote(e.target.value)} placeholder={kind === 'reject' ? translate("e.g. ID no. not found on the portal") : translate("e.g. Unpaid dues")} autoFocus />
      </Field>
      {error && <ErrorNote error={error} />}
      <Button tone="danger" block busy={busy} disabled={!note.trim()}>{kind === 'reject' ? translate("Reject registration") : translate("Put on hold")}</Button>
      <Button tone="plain" block type="button" onClick={onCancel}>{translate("Back")}</Button>
    </form>
  );
}

/* ------------------------------------------------------------- complaints */

export function ComplaintsBoard({ onOpenOrder }: { onOpenOrder: (id: number) => void }) {
  const [filter, setFilter] = useState<'OPEN' | 'RESOLVED'>('OPEN');
  const [openId, setOpenId] = useState<number | null>(null);
  const list = useLoad(() => api<{ rows: Complaint[] }>(`/ops/complaints?status=${filter}`), [filter], { every: 60_000 });
  return (
    <div className="stack">
      <Segmented label={translate("Show")} value={filter} onChange={setFilter} options={[{ value: 'OPEN', label: 'Open' }, { value: 'RESOLVED', label: 'Resolved' }]} />
      {!list.data ? (list.error ? <ErrorNote error={list.error} retry={list.reload} /> : <Loading />) : !list.data.rows.length
        ? <Empty icon="check" title={filter === 'OPEN' ? translate("No open complaints") : translate("Nothing resolved yet")}>{filter === 'OPEN' ? translate("When a student reports a problem it shows up here.") : ''}</Empty>
        : (
          <ul className="complaint-list">
            {list.data.rows.map(c => (
              <li key={c.id}><button onClick={() => setOpenId(c.id)}>
                <span className="cl-top"><b>{translate(c.category)}</b><span className={`pill cs-${c.status.toLowerCase()}`}>{c.status === 'IN_PROGRESS' ? translate("Checking") : c.status === 'OPEN' ? translate("New") : translate("Resolved")}</span></span>
                <span className="cl-desc">{c.description}</span>
                <small>{c.student_name}{translate(", room")}{" "}{c.room_no}{c.order_no ? `, ${c.order_no}` : ''}, {ago(c.updated_at)}</small>
              </button></li>
            ))}
          </ul>
        )}
      {openId && <ComplaintSheet id={openId} close={() => setOpenId(null)} onChanged={list.reload} onOpenOrder={onOpenOrder} />}
    </div>
  );
}

export function ComplaintSheet({ id, close, onChanged, onOpenOrder }: { id: number; close: () => void; onChanged: () => void; onOpenOrder: (id: number) => void }) {
  const d = useLoad(() => api<Complaint>(`/ops/complaints/${id}`), [id]);
  const [message, setMessage] = useState('');
  const [status, setStatus] = useState<Complaint['status'] | ''>('');
  const { busy, error, submit } = useFormAction();
  const send = async (e: FormEvent) => {
    e.preventDefault();
    const r = await submit(() => api<Complaint>(`/ops/complaints/${id}/update`, { body: { message, ...(status ? { status } : {}) } }), translate("Reply sent to the student"));
    if (r) { d.set(r); setMessage(''); setStatus(''); onChanged(); }
  };
  const c = d.data;
  return (
    <Sheet title={c ? c.category : translate("Complaint")} onClose={close}>
      {!c ? <Loading /> : (
        <div className="stack">
          <div className="student-line"><span className="avatar" aria-hidden="true">{c.student_name.split(' ').map(x => x[0]).slice(0, 2).join('')}</span>
            <span><b>{c.student_name}</b><small>ID {c.id_card_no}, {c.hostel_name}{translate(", room")}{" "}{c.room_no}</small></span>
            {c.mobile && <a className="icon-btn" href={`tel:${c.mobile}`} aria-label={translate("Call student")}><Icon name="phone" /></a>}
          </div>
          <p className="complaint-text">{c.description}</p>
          {c.order_id && <Button size="sm" icon="tag" onClick={() => onOpenOrder(c.order_id!)}>{translate("Open")}{" "}{c.order_no}</Button>}
          {c.photo && <Photo name={c.photo} alt="Photo from the student" />}
          <ol className="timeline">
            {c.updates?.map((u, i) => <li key={i}><b>{u.by_role === 'STUDENT' ? (u.status === 'OPEN' ? translate("Raised by student") : translate("Student")) : u.by_name}</b>{u.message && <span>{u.message}</span>}{u.status && u.by_role !== 'STUDENT' && <span>{translate("Status:")}{" "}{u.status.replace('_', ' ').toLowerCase()}</span>}<small>{when(u.at, 'short')}</small></li>)}
          </ol>
          <form className="stack reply" onSubmit={send}>
            <Field label={translate("Reply to student")}><textarea rows={3} value={message} onChange={e => setMessage(e.target.value)} placeholder={translate("e.g. We found the shirt. Collect it from the counter.")} /></Field>
            <Segmented label={translate("Status")} value={(status || c.status) as Complaint['status']} onChange={setStatus} options={[{ value: 'OPEN', label: 'New' }, { value: 'IN_PROGRESS', label: 'Checking' }, { value: 'RESOLVED', label: 'Resolved' }]} />
            {error && <ErrorNote error={error} />}
            <Button tone="primary" block busy={busy} disabled={!message.trim() && (!status || status === c.status)}>{translate("Send")}</Button>
          </form>
        </div>
      )}
    </Sheet>
  );
}

export const copyText = async (t: string) => { try { await navigator.clipboard.writeText(t); toast(translate("Copied")); } catch { /* clipboard blocked */ } };

/** Quick buttons for the January–June and July–December semesters. */
export function SemesterChips({ from, until, onPick }: { from: string; until: string; onPick: (from: string, until: string) => void }) {
  return (
    <div className="semester-chips" role="group" aria-label={translate("Semester")}>
      {semesterOptions().map(o => (
        <button type="button" key={o.label} className={o.from === from && o.until === until ? 'on' : ''} onClick={() => onPick(o.from, o.until)}>{o.label}</button>
      ))}
    </div>
  );
}

/**
 * The student's photo at the counter. Staff compare it with the person at drop-off and pickup,
 * and can take a new one (front camera on a phone) or upload one at any time.
 */
function StudentPhoto({ s, onChanged }: { s: CounterStudent; onChanged: (s: CounterStudent) => void }) {
  const { busy, run } = useAction();
  const pick = async (file: File | undefined) => {
    if (!file) return;
    const small = await shrinkPhoto(file, 900);
    const form = new FormData();
    form.append('photo', small, 'photo.jpg');
    const r = await run(() => api<CounterStudent>(`/ops/students/${s.id}/photo`, { form }), translate("Photo saved"));
    if (r) onChanged(r);
  };
  const remove = async () => {
    if (!window.confirm(translate("Remove this photo?"))) return;
    const r = await run(() => api<CounterStudent>(`/ops/students/${s.id}/photo`, { method: 'DELETE' }), translate("Photo removed"));
    if (r) onChanged(r);
  };
  return (
    <div className="photo-row">
      <Avatar name={s.name} photo={s.photo} size={88} />
      <div className="stack">
        {!s.photo && <p className="muted small">{translate("No photo yet. Take one so the counter can recognise")}{" "}{s.name.split(' ')[0]}{" "}{translate("at pickup.")}</p>}
        <label className={`btn btn-quiet btn-sm${busy ? ' is-busy' : ''}`}>
          <Icon name="camera" size={18} /><span>{s.photo ? translate("New photo") : translate("Take photo")}</span>
          <input type="file" accept="image/*" capture="user" hidden onChange={e => { void pick(e.target.files?.[0]); e.target.value = ''; }} />
        </label>
        {s.photo && <Button size="sm" tone="plain" type="button" onClick={remove}>{translate("Remove")}</Button>}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------ basket card box */

type CardSeriesLite = { prefix: string; suffix: string; from: number; to: number; pad: number };
type CardCheck = { card: string | null; ok: boolean; problem?: string; next_free: string | null };
const cardText = (x: CardSeriesLite, n: number) => `${x.prefix}${String(n).padStart(x.pad, '0')}${x.suffix}`;
const looseText = (v: string) => v.toUpperCase().replace(/[^\p{L}\p{N}]/gu, '');

/** A full card no. typed or scanned ("a-256", "BLUE 7"): which series and number it is. */
function splitCard(series: CardSeriesLite[], raw: string) {
  const loose = looseText(raw);
  for (let i = 0; i < series.length; i++) {
    const lp = looseText(series[i].prefix), ls = looseText(series[i].suffix);
    const mid = loose.slice(lp.length, loose.length - ls.length);
    if (loose.length > lp.length + ls.length && loose.startsWith(lp) && loose.endsWith(ls) && /^\d{1,9}$/.test(mid)) return { i, n: String(Number(mid)) };
  }
  return null;
}

/**
 * Basket card no. With card series set, staff pick the series and type only the number: the letters and
 * signs are added for them (256 → A256). The server checks live that the card is in the series, not
 * marked lost or damaged, and not on another basket that hasn't been collected; and offers the next free card.
 */
export function CardInput({ value, onChange, exceptOrderId = 0, autoFocus, onState }: {
  value: string; onChange: (card: string) => void; exceptOrderId?: number; autoFocus?: boolean; onState?: (ok: boolean) => void;
}) {
  const conf = useLoad(() => api<{ required: boolean; series: CardSeriesLite[] }>('/ops/cards/series'), []);
  const series = conf.data?.series ?? [];
  const [idx, setIdx] = useState(0);
  const [text, setText] = useState(() => value);
  const [check, setCheck] = useState<CardCheck | null>(null);
  const x = series[Math.min(idx, series.length - 1)];
  // A card already on the order (change card): show it as series + number.
  useEffect(() => {
    if (!series.length || !value) return;
    const hit = splitCard(series, value);
    if (hit) { setIdx(hit.i); setText(hit.n); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conf.data]);
  const card = x && /^\d+$/.test(text) ? cardText(x, Number(text)) : text.trim().toUpperCase();
  useEffect(() => { if (card !== value) onChange(card); }, [card]);   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!conf.data) return;
    const t = setTimeout(() => {
      const qs = new URLSearchParams({ card, except: String(exceptOrderId), ...(x ? { series: String(series.indexOf(x)) } : {}) });
      api<CardCheck>(`/ops/cards/check?${qs}`).then(r => { setCheck(r); onState?.(r.ok); }).catch(() => setCheck(null));
    }, 250);
    return () => clearTimeout(t);
  }, [card, idx, conf.data]);   // eslint-disable-line react-hooks/exhaustive-deps

  const type = (v: string) => {
    if (!x) { setText(v.toUpperCase().replace(/\s/g, '')); return; }
    if (/[^\d\s]/.test(v)) {
      const hit = splitCard(series, v);   // a full card no. typed or scanned
      if (hit) { setIdx(hit.i); setText(hit.n); return; }
    }
    setText(v.replace(/\D/g, '').slice(0, 9));
  };
  const useNext = () => { if (!check?.next_free || !x) return; const hit = splitCard([x], check.next_free); if (hit) setText(hit.n); };
  const tone = !card ? '' : check?.ok ? ' good' : check?.problem ? ' bad' : '';

  return (
    <div className={`card-entry-wrap${tone}`}>
      {series.length > 1 && (
        <div className="card-series-pick" role="radiogroup" aria-label={translate("Card series")}>
          {series.map((s, i) => (
            <button key={i} type="button" role="radio" aria-checked={i === idx} className={i === idx ? 'on' : ''} onClick={() => setIdx(i)}>
              {cardText(s, s.from)} – {cardText(s, s.to)}
            </button>
          ))}
        </div>
      )}
      {x ? (
        <div className="card-entry">
          {x.prefix && <span className="card-affix">{x.prefix}</span>}
          <input value={text} onChange={e => type(e.target.value)} inputMode="numeric" placeholder={String(x.from).padStart(x.pad, '0')} autoComplete="off" spellCheck={false}
            aria-label={translate("Basket card no., {value1} to {value2}", { value1: cardText(x, x.from), value2: cardText(x, x.to) })} autoFocus={autoFocus} />
          {x.suffix && <span className="card-affix">{x.suffix}</span>}
        </div>
      ) : (
        <div className="card-entry">
          <input value={text} onChange={e => type(e.target.value)} placeholder="A1002" autoCapitalize="characters" autoComplete="off" spellCheck={false} maxLength={40} aria-label={translate("Basket card no.")} autoFocus={autoFocus} />
        </div>
      )}
      <div className="card-status" aria-live="polite">
        {!card ? <span className="muted">{x ? translate("Type the number on the card ({value1} – {value2}).", { value1: cardText(x, x.from), value2: cardText(x, x.to) }) : translate("Type the no. on the card hung on this basket.")}</span>
          : check?.ok ? <span className="ok"><Icon name="check" size={16} />{translate("Card")}{" "}<b>{check.card}</b>{" "}{translate("is free.")}</span>
          : check?.problem ? <span className="bad"><Icon name="alert" size={16} />{check.problem}</span>
          : <span className="muted">{translate("Checking")}{" "}{card}…</span>}
        {x && check?.next_free && check.next_free !== check.card && (
          <button type="button" className="next-free" onClick={useNext}>{translate("Next free card:")}{" "}<b>{check.next_free}</b></button>
        )}
        {x && check && !check.next_free && <span className="bad">{translate("Every card in this series is in use or marked not usable.")}</span>}
      </div>
    </div>
  );
}

export function DefaultBasketCard({ value, onChange, required }: { value: string; onChange: (card: string) => void; required?: boolean }) {
  return <div className="invoice-default-card">
    <div><b>{translate("Default basket card")}</b><small>{required ? translate("Every service needs a card.") : translate("Applies to services without a separate card.")}</small></div>
    <CardInput value={value} onChange={onChange} />
  </div>;
}
