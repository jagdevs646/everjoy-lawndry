import { FormEvent, useState } from 'react';
import { api, Hostel, LaundryOffice } from './api';
import { translate } from './i18n';
import { useFormAction, useLoad } from './lib';
import { Button, ErrorNote, Field, Icon, Loading, Sheet } from './ui';

type OfficeHostel = Hostel & { laundry_office_id: number | null };
type Directory = { rows: LaundryOffice[]; hostels: OfficeHostel[] };

export function LaundryOffices() {
  const directory = useLoad(() => api<Directory>('/admin/laundry-offices'), []);
  const [editing, setEditing] = useState<LaundryOffice | 'new'>();
  const data = directory.data;
  if (!data) return directory.error ? <ErrorNote error={directory.error} retry={directory.reload} /> : <Loading />;
  const unassigned = data.hostels.filter(hostel => hostel.active && !hostel.laundry_office_id);
  return (
    <section className="ad-card settings-group laundry-directory">
      <div className="row-between">
        <div>
          <h2>{translate("Laundry offices")}</h2>
          <p className="muted">{translate("Assign each hostel to the office where its students drop off laundry.")}</p>
        </div>
        <Button tone="primary" icon="plus" disabled={!data.hostels.length} onClick={() => setEditing('new')}>{translate("Add laundry office")}</Button>
      </div>
      {!data.hostels.length && <p className="muted">{translate("Add hostels under Students & sign-in first.")}</p>}
      {!!data.hostels.length && !data.rows.length && <p className="muted">{translate("Once the first office is added, only assigned hostels can drop off laundry.")}</p>}
      {!!data.rows.length && !!unassigned.length && <div className="laundry-unassigned">
        <Icon name="alert" size={20} />
        <div><b>{translate("Hostels without an office")}</b><p>{unassigned.map(hostel => hostel.name).join(', ')}</p></div>
      </div>}
      {!!data.rows.length && <ul className="laundry-office-list">
        {data.rows.map(office => {
          const hostels = data.hostels.filter(hostel => hostel.laundry_office_id === office.id);
          return <li key={office.id}>
            <div className="row-between">
              <div><h3>{office.name}</h3><p className="muted">{office.location}</p></div>
              <Button icon="edit" aria-label={translate("Edit {value1}", { value1: office.name })} onClick={() => setEditing(office)}>{translate("Edit")}</Button>
            </div>
            <ul className="laundry-hostel-tags" aria-label={translate("Hostels served")}>
              {hostels.map(hostel => <li key={hostel.id} className="pill">{hostel.name}</li>)}
            </ul>
            {!hostels.length && <p className="muted small">{translate("No hostels assigned")}</p>}
          </li>;
        })}
      </ul>}
      {editing && <LaundryOfficeForm office={editing === 'new' ? undefined : editing} data={data} close={() => setEditing(undefined)}
        onSaved={() => { setEditing(undefined); void directory.reload(); }} />}
    </section>
  );
}

function LaundryOfficeForm({ office, data, close, onSaved }: { office?: LaundryOffice; data: Directory; close: () => void; onSaved: () => void }) {
  const [name, setName] = useState(office?.name ?? '');
  const [location, setLocation] = useState(office?.location ?? '');
  const [selected, setSelected] = useState(() => data.hostels.filter(hostel => hostel.laundry_office_id === office?.id).map(hostel => hostel.id));
  const [confirmMoves, setConfirmMoves] = useState(false);
  const { busy, error, submit } = useFormAction();
  const moving = data.hostels.filter(hostel => selected.includes(hostel.id) && hostel.laundry_office_id && hostel.laundry_office_id !== office?.id);
  const canSave = name.trim() && location.trim() && (office || selected.length) && (!moving.length || confirmMoves);
  async function save(event: FormEvent) {
    event.preventDefault();
    if (!canSave) return;
    const path = `/admin/laundry-offices${office ? '/' + office.id : ''}`;
    const result = await submit(() => api(path, {
      method: office ? 'PUT' : 'POST', body: { name, location, hostelIds: selected, moveHostelIds: moving.map(hostel => hostel.id) },
    }), translate("Laundry office saved"));
    if (result) onSaved();
  }
  return <Sheet title={office ? translate("Edit laundry office") : translate("Add laundry office")} onClose={close} size="md">
    <form className="stack" onSubmit={save}>
      <Field label={translate("Office name")}><input required maxLength={80} value={name} onChange={event => setName(event.target.value)} /></Field>
      <Field label={translate("Office location")} hint={translate("Give students a building, floor, or nearby landmark.")}>
        <textarea required rows={2} maxLength={240} value={location} onChange={event => setLocation(event.target.value)} />
      </Field>
      <fieldset className="laundry-hostel-options">
        <legend>{translate("Hostels served")}</legend>
        {data.hostels.map(hostel => {
          const assigned = data.rows.find(row => row.id === hostel.laundry_office_id && row.id !== office?.id);
          return <label key={hostel.id}>
            <input type="checkbox" checked={selected.includes(hostel.id)} onChange={event => {
              setConfirmMoves(false);
              setSelected(ids => event.target.checked ? [...ids, hostel.id] : ids.filter(id => id !== hostel.id));
            }} />
            <span>{hostel.name}{assigned && <small>{translate("Assigned to {value1}", { value1: assigned.name })}</small>}</span>
          </label>;
        })}
      </fieldset>
      {!!moving.length && <label className="select-all"><input type="checkbox" checked={confirmMoves} onChange={event => setConfirmMoves(event.target.checked)} />{translate("Move the selected hostels to this office")}</label>}
      {error && <ErrorNote error={error} />}
      <div className="row-between">
        <Button type="button" tone="plain" onClick={close}>{translate("Cancel")}</Button>
        <Button tone="primary" busy={busy} disabled={!canSave}>{translate("Save laundry office")}</Button>
      </div>
    </form>
  </Sheet>;
}
