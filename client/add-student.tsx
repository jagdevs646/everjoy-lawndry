import { translate } from './i18n';
import type { FormEvent } from 'react';
import { api, type Hostel } from './api';
import { useFormAction } from './lib';
import { Sheet, Field, ErrorNote, Button } from './ui';
export type ClaimCode = { idCardNo: string; name: string; code: string; expires: string; hasEmail?: boolean };

export function OfficeStudentForm({ hostels, close, done, endpoint="/admin/students" }: { hostels: Hostel[]; endpoint?:string; close: () => void; done: (codes: ClaimCode[]) => void }) {
  const { submit, error, busy } = useFormAction();
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const body: Record<string, string> = {};
    new FormData(e.currentTarget).forEach((v, k) => { body[k] = String(v); });
    const result = await submit(() => api<{ codes: ClaimCode[] }>(endpoint, { body }));
    if (result) done(result.codes);
  }
  return <Sheet title={translate("Add student")} onClose={close}><form className="stack" onSubmit={save}>
    <Field label={translate("ID card no.")}><input required name="idCardNo" /></Field>
    <Field label={translate("Name")}><input required name="name" /></Field>
    <Field label={translate("Hostel")}><select required name="hostelId" defaultValue=""><option value="">{translate("Choose hostel")}</option>{hostels.map(h => <option key={h.id} value={h.id}>{h.name}</option>)}</select></Field>
    <Field label={translate("Room")}><input required name="roomNo" /></Field>
    <Field label={translate("Mobile (optional)")}><input name="mobile" type="tel" /></Field>
    <Field label={translate("University email (optional)")}><input name="email" type="email" /></Field>
    <div className="field-row"><Field label={translate("Plan starts")}><input name="validFrom" type="date" /></Field>
    <Field label={translate("Plan ends")}><input name="validUntil" type="date" /></Field></div>
    {error && <ErrorNote error={error} />}
    <Button tone="primary" busy={busy}>{translate("Add and issue claim code")}</Button>
  </form></Sheet>;
}
