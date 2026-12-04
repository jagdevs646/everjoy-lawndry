import { translate } from './i18n';
import { useState } from 'react';
import { api } from './api';
import { useFormAction, when } from './lib';
import { Button, ErrorNote } from './ui';

type CustomerClaim = { code:string; expires_at:string };

export function CustomerClaimButton({id}: {id:number}) {
  const [claim, setClaim] = useState<CustomerClaim | null>(null);
  const {busy, error, submit} = useFormAction();
  async function issue() {
    const result = await submit(() => api<CustomerClaim>(`/ops/customers/${id}/claim-code`, { body:{} }));
    if (result) setClaim(result);
  }
  return <div className="stack">
    {claim ? <div className="temp-pass" role="status">
      <span>{translate("Customer account claim code")}</span><b>{claim.code}</b>
      <small>{translate("Give this code to the customer at the counter. It expires")}{" "}{when(claim.expires_at)}.</small>
    </div> : <Button icon="lock" busy={busy} onClick={issue}>{translate("Issue customer claim code")}</Button>}
    {error && <ErrorNote error={error}/>}
  </div>;
}
