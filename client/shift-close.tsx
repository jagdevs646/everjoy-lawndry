import { useState, type FormEvent } from 'react';
import { api } from './api';
import { rupees, useFormAction, useLoad } from './lib';
import { Button, Empty, ErrorNote, Field, Loading, Sheet } from './ui';
import { officeLink, type Place } from './workspaces';

type Close = {
  id: number; workspace_name: string; workspace_code: string; timezone: string;
  from_at: string; to_at: string; revision_of: number | null; superseded: number;
  state: 'SUBMITTED' | 'ACCEPTED' | 'RETURNED'; opening: number; cash_in: number; cash_out: number;
  recorded_cash: number; recorded_upi: number; retained: number; unknown_method: number;
  counted: number; verified_upi: number; note: string; created_at: string; submitter_name: string;
  reviewer_name: string | null; reviewed_at: string | null; review_note: string | null;
};
type Preview = { cash: number; upi: number; retained: number; unknownMethod: number };
const labels = { SUBMITTED: 'Waiting for review', ACCEPTED: 'Accepted', RETURNED: 'Returned' };
const cents = (amount: number) => Math.round(amount * 100) / 100;
const clock = (date: string, zone: string) => new Date(date).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: zone });
const localInput = (date: Date) => new Date(date.valueOf() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
const freshInput = () => {
  const now = new Date();
  const start = new Date(now); start.setHours(0, 0, 0, 0);
  return { from: localInput(start), to: localInput(now) };
};

export function CounterShiftClose({ close }: { close: () => void }) {
  const [editing, setEditing] = useState<Close | 'new' | null>(null);
  const [saved, setSaved] = useState(0);
  return <Sheet title="Close shift" onClose={close}>
    {editing ? <CloseForm close={editing === 'new' ? undefined : editing} cancel={() => setEditing(null)} saved={() => { setEditing(null); setSaved(n => n + 1); }} /> :
      <div className="stack">
        <Button tone="primary" onClick={() => setEditing('new')}>Record a shift close</Button>
        <CloseHistory key={saved} path="/ops/shift-closes" action={row =>
          row.state === 'RETURNED' && !row.superseded ? <Button onClick={() => setEditing(row)}>Revise and resubmit</Button> : null} />
      </div>}
  </Sheet>;
}

function CloseForm({ close, cancel, saved }: { close?: Close; cancel: () => void; saved: () => void }) {
  const [period, setPeriod] = useState(() => close ? { from: localInput(new Date(close.from_at)), to: localInput(new Date(close.to_at)) } : freshInput());
  const [amounts, setAmounts] = useState({
    opening: String(close?.opening ?? 0), cashIn: String(close?.cash_in ?? 0), cashOut: String(close?.cash_out ?? 0),
    counted: close ? String(close.counted) : '', verifiedUpi: close ? String(close.verified_upi) : '',
  });
  const [note, setNote] = useState(close?.note ?? '');
  const [requestId] = useState(() => crypto.randomUUID());
  const [preview, setPreview] = useState<Preview | null>(null);
  const read = useFormAction();
  const submit = useFormAction();
  const timestamps = () => close ? { from: close.from_at, to: close.to_at } : {
    from: new Date(period.from).toISOString(), to: new Date(period.to).toISOString(),
  };
  const refresh = async () => {
    const data = await read.submit(() => api<Preview>('/ops/shift-closes/preview?' + new URLSearchParams(timestamps())));
    if (data) setPreview(data);
  };
  const expected = preview ? cents(Number(amounts.opening) + Number(amounts.cashIn) - Number(amounts.cashOut) + preview.cash) : null;
  const cashVariance = expected !== null && amounts.counted !== '' ? cents(Number(amounts.counted) - expected) : null;
  const upiVariance = preview && amounts.verifiedUpi !== '' ? cents(Number(amounts.verifiedUpi) - preview.upi) : null;
  const reasonRequired = Number(amounts.cashIn) > 0 || Number(amounts.cashOut) > 0 || (cashVariance !== null && cashVariance !== 0) || (upiVariance !== null && upiVariance !== 0) || !!preview?.unknownMethod;
  const save = async (event: FormEvent) => {
    event.preventDefault();
    const data = await submit.submit(() => api<{ id: number }>('/ops/shift-closes', { body: {
      requestId, ...timestamps(), ...Object.fromEntries(Object.entries(amounts).map(([key, value]) => [key, Number(value)])),
      note, revisionOf: close?.id,
    } }), 'Shift sent for review');
    if (data) saved();
  };
  return <form className="stack shift-form" onSubmit={save}>
    <p className="muted">Enter the completed shift’s start and end in {Intl.DateTimeFormat().resolvedOptions().timeZone}. Receipts at the end time belong to the next shift.</p>
    <div className="two">
      {(['from','to'] as const).map(key => <Field key={key} label={key === 'from' ? 'Start' : 'End'}>
        <input type="datetime-local" required disabled={!!close || read.busy || submit.busy} value={period[key]} onChange={e => { setPeriod({ ...period, [key]: e.target.value }); setPreview(null); }} />
      </Field>)}
    </div>
    <Button busy={read.busy} disabled={!period.from || !period.to || submit.busy} onClick={() => void refresh()}>Load recorded receipts</Button>
    {read.error && <ErrorNote error={read.error} />}
    {preview && <>
      <p className="muted">Recorded cash {rupees(preview.cash)} · UPI {rupees(preview.upi)}{preview.retained > 0 && ` · Includes ${rupees(preview.retained)} retained on cancellations`}{preview.unknownMethod > 0 && ` · Uncategorized ${rupees(preview.unknownMethod)}`}</p>
      <div className="two">
        {([['opening','Opening cash'],['cashIn','Other cash in'],['cashOut','Other cash out'],['counted','Counted closing cash'],['verifiedUpi','UPI verified manually']] as const).map(([key,label]) =>
          <Field key={key} label={label + ' (₹)'}><input type="number" inputMode="decimal" required min={0} max={100_000_000} step="0.01" value={amounts[key]} onChange={e => setAmounts({ ...amounts, [key]: e.target.value })} /></Field>
        )}
      </div>
      <p>Expected drawer cash <b>{rupees(expected!)}</b>{cashVariance !== null && ` · Cash difference ${rupees(cashVariance)}`}{upiVariance !== null && ` · UPI difference ${rupees(upiVariance)}`}</p>
      <Field label={reasonRequired ? 'Reason for difference or cash movement' : 'Notes and cash movements'}><textarea maxLength={500} required={reasonRequired} value={note} onChange={e => setNote(e.target.value)} /></Field>
      {submit.error && <ErrorNote error={submit.error} />}
      <Button type="submit" tone="primary" busy={submit.busy}>Submit for review</Button>
    </>}
    <Button onClick={cancel} disabled={submit.busy}>Back to shifts</Button>
  </form>;
}

export function ShiftCloses({ place }: { place: Place }) {
  const [selected, setSelected] = useState<Close | null>(null);
  const [generation, setGeneration] = useState(0);
  return <div className="stack">
    <p className="muted">Compare the counter’s counted cash and manually verified UPI against payments recorded during each shift.</p>
    <CloseHistory key={generation} path="/admin/shift-closes" action={row => {
      if (row.state !== 'SUBMITTED') return null;
      if (place.id < 0) return <a className="btn btn-quiet" href={officeLink({ ...place, code: row.workspace_code }, 'shift-close')}>Open {row.workspace_name}</a>;
      return place.status === 'ACTIVE' && <Button onClick={() => setSelected(row)}>Review shift</Button>;
    }} />
    {selected && <Review row={selected} close={() => setSelected(null)} saved={() => { setSelected(null); setGeneration(n => n + 1); }} />}
  </div>;
}

function CloseHistory({ path, action }: { path: string; action: (row: Close) => React.ReactNode }) {
  const [pages, setPages] = useState<number[]>([]);
  const before = pages.at(-1);
  const load = useLoad(() => api<{ rows: Close[]; next: number | null }>(path + (before ? `?before=${before}` : '')), [path,before]);
  if (load.error) return <ErrorNote error={load.error} retry={load.reload} />;
  if (!load.data || load.loading) return <Loading />;
  return <div className="stack">
    {!load.data.rows.length && <Empty title="No shift closes yet" />}
    {load.data.rows.map(row => {
      const expected = cents(Number(row.opening) + Number(row.cash_in) - Number(row.cash_out) + Number(row.recorded_cash));
      return <article className="ad-card shift-card" key={row.id}>
        <div className="row-between"><h2>{row.workspace_name} · Shift {row.id}</h2><b>{labels[row.state]}{row.superseded ? ' · Revised' : ''}</b></div>
        <p>{clock(row.from_at, row.timezone)} to {clock(row.to_at, row.timezone)} · {row.timezone}</p>
        <dl className="shift-totals">
          <div><dt>Expected cash</dt><dd>{rupees(expected)}</dd></div><div><dt>Counted cash</dt><dd>{rupees(row.counted)}</dd></div>
          <div><dt>Cash difference</dt><dd>{rupees(cents(row.counted - expected))}</dd></div>
          <div><dt>Recorded UPI</dt><dd>{rupees(row.recorded_upi)}</dd></div><div><dt>Verified UPI</dt><dd>{rupees(row.verified_upi)}</dd></div>
          <div><dt>UPI difference</dt><dd>{rupees(cents(row.verified_upi - row.recorded_upi))}</dd></div>
        </dl>
        <details><summary>Drawer details and history</summary>
          <p>Opening {rupees(row.opening)} · Recorded cash {rupees(row.recorded_cash)} · Other in {rupees(row.cash_in)} · Other out {rupees(row.cash_out)}</p>
          {!!row.retained && <p>Includes {rupees(row.retained)} retained on cancelled orders.</p>}
          {!!row.unknown_method && <p>{rupees(row.unknown_method)} in uncategorized receipts.</p>}
          <p>Submitted by {row.submitter_name} · {clock(row.created_at, row.timezone)}{row.revision_of ? ` · Revises shift ${row.revision_of}` : ''}</p>
          {row.note && <p>{row.note}</p>}
          {row.reviewer_name && <p>Reviewed by {row.reviewer_name} · {clock(row.reviewed_at!, row.timezone)}{row.review_note && ` · ${row.review_note}`}</p>}
        </details>
        {action(row)}
      </article>;
    })}
    <div className="row">
      {pages.length > 0 && <Button onClick={() => setPages(p => p.slice(0,-1))}>Newer</Button>}
      {load.data.next && <Button onClick={() => setPages(p => [...p, load.data!.next!])}>Older</Button>}
    </div>
  </div>;
}

function Review({ row, close, saved }: { row: Close; close: () => void; saved: () => void }) {
  const [note, setNote] = useState('');
  const review = useFormAction();
  const decide = async (state: 'ACCEPTED' | 'RETURNED') => {
    const result = await review.submit(async () => {
      await api(`/admin/shift-closes/${row.id}/review`, { body: { state, note } });
      return true;
    }, state === 'ACCEPTED' ? 'Shift accepted' : 'Shift returned');
    if (result) saved();
  };
  return <Sheet title={`Review shift ${row.id}`} onClose={close}>
    <div className="stack">
      <p>{row.workspace_name} · Submitted by {row.submitter_name}</p>
      <Field label="Review note"><textarea value={note} onChange={e => setNote(e.target.value)} maxLength={500} /></Field>
      {review.error && <ErrorNote error={review.error} />}
      <div className="row">
        <Button tone="primary" busy={review.busy} onClick={() => void decide('ACCEPTED')}>Accept</Button>
        <Button busy={review.busy} disabled={!note.trim()} onClick={() => void decide('RETURNED')}>Return with note</Button>
      </div>
    </div>
  </Sheet>;
}
