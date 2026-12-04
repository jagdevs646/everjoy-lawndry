import { translate } from './i18n';
import { CustomerClaimButton } from './customer-claim';
import { FormEvent, useEffect, useRef, useState } from 'react';
import { api, ApiError, Order, Service } from './api';
import { blankLine, InvoiceItems, InvoiceLine, InvoiceQuote, InvoiceSummary } from './invoice';
import { plural, requestId, rupees, useFormAction, useLoad, when } from './lib';
import { DefaultBasketCard, OpsSettings } from './ops';
import { Button, Empty, ErrorNote, Field, Loading, Segmented, Sheet, StatusPill, Switch, UpiQr } from './ui';

type Contact = { name:string; mobile:string; address:string };
type Customer = Contact & { user_id:number; orders:number; account_type:'GUEST'|'CUSTOMER' };
const emptyContact = (mobile=''):Contact => ({ name:'', mobile, address:'' });
const validContact = (c:Contact) => c.name.trim().length >= 2 && /^\d{10}$/.test(c.mobile) && c.address.trim().length >= 2;

function mobileDigits(value: string) {
  const digits = value.replace(/\D/g, '');
  return /^91\d{10}$/.test(digits) ? digits.slice(2) : digits.slice(0, 10);
}

function ContactFields({contact,change,locked=false,lockMobile=false}:{
  contact:Contact; change:(c:Contact)=>void; locked?:boolean; lockMobile?:boolean;
}) {
  return <div className="stack">
    <Field label={translate("Mobile")}><input type="tel" inputMode="numeric" pattern="[0-9]{10}" autoComplete="off" required readOnly={lockMobile} value={contact.mobile}
      onChange={e=>change({...contact,mobile:mobileDigits(e.target.value)})}/></Field>
    <Field label={translate("Name")}><input required minLength={2} maxLength={80} autoCapitalize="words" readOnly={locked} value={contact.name}
      onChange={e=>change({...contact,name:e.target.value})}/></Field>
    <Field label={translate("Address")}><textarea required minLength={2} maxLength={300} readOnly={locked} value={contact.address}
      onChange={e=>change({...contact,address:e.target.value})}/></Field>
  </div>;
}

/** Changing the search mounts a fresh result list so old network replies cannot repopulate it. */
function Matches({query,account,onPick}:{query:string;account?:Customer['account_type'];onPick:(c:Customer)=>void}) {
  const d=useLoad(()=>api<{rows:Customer[]}>('/ops/customers?q='+encodeURIComponent(query)),[]);
  if(!d.data) return d.error?<ErrorNote error={d.error} retry={d.reload}/>:<Loading/>;
  const rows=d.data.rows.filter(c=>!account || c.account_type===account);
  return rows.length ? <ul className="suggest retail-matches">{rows.map(c=><li key={c.user_id}>
    <button type="button" onClick={()=>onPick(c)}><b>{c.name}</b><span>{c.mobile} · {plural(c.orders,'order')}</span>
      {c.address && <small>{c.address}</small>}</button></li>)}</ul>
    : <p className="muted">{query?translate("No matching customers."):translate("No customers yet.")}</p>;
}

function FindCustomer({account,onPick,onNew}:{account?:Customer['account_type'];onPick:(c:Customer)=>void;onNew?:(mobile:string)=>void}) {
  const [query,setQuery]=useState('');
  const [search,setSearch]=useState('');
  useEffect(()=>{const timer=setTimeout(()=>setSearch(query.trim()),180);return ()=>clearTimeout(timer);},[query]);
  return <div className="stack">
    <Field label={translate("Search by name or mobile")}><input type="search" value={query} autoComplete="off" onChange={e=>setQuery(e.target.value)}/></Field>
    {onNew && <Button type="button" icon="plus" onClick={()=>onNew(/^\d{10}$/.test(query.trim())?query.trim():'')}>{translate("New customer")}</Button>}
    {search===query.trim() && <Matches key={search} query={search} account={account} onPick={onPick}/>}
  </div>;
}

function useMobileLookup(mobile:string,enabled:boolean) {
  const [match,setMatch]=useState<{mobile:string;customer?:Customer;error?:string}>();
  const [attempt,setAttempt]=useState(0);
  useEffect(()=>{
    let active=true;
    if(!enabled || !/^\d{10}$/.test(mobile)) return;
    api<{rows:Customer[]}>('/ops/customers?q='+mobile).then(result=>{
      if(active) setMatch({mobile,customer:result.rows.find(c=>c.mobile===mobile)});
    }).catch((e:Error)=>{if(active) setMatch({mobile,error:e.message});});
    return ()=>{active=false;};
  },[mobile,enabled,attempt]);
  return {
    result: enabled && match?.mobile===mobile ? match : undefined,
    retry:()=>{setMatch(undefined);setAttempt(count=>count+1);},
  };
}

export function CustomersList({openOrder,showHeading=true}:{openOrder:(id:number)=>void;showHeading?:boolean}) {
  const [selected,setSelected]=useState<Customer|null>(null);
  const [adding,setAdding]=useState<string|null>(null);
  const [version,setVersion]=useState(0);
  return <section className="stack retail-directory">
    {showHeading && <h1>{translate("Customers")}</h1>}
    <FindCustomer key={version} onPick={setSelected} onNew={setAdding}/>
    {adding!==null && <NewCustomer mobile={adding} close={()=>setAdding(null)} done={c=>{setAdding(null);setSelected(c);setVersion(v=>v+1);}}/>}
    {selected && <CustomerProfile key={selected.user_id} selected={selected} close={()=>setSelected(null)} openOrder={id=>{setSelected(null);openOrder(id);}}/>}
  </section>;
}

function NewCustomer({mobile,close,done}:{mobile:string;close:()=>void;done:(c:Customer)=>void}) {
  const [contact,setContact]=useState(()=>emptyContact(mobile));
  const {busy,error,submit}=useFormAction();
  const {result:match,retry}=useMobileLookup(contact.mobile,true);
  async function save(e:FormEvent) {
    e.preventDefault();
    if(match?.customer) {done(match.customer);return;}
    if(!validContact(contact) || !match || match.error) return;
    const c=await submit(()=>api<Customer>('/ops/customers',{body:contact}),translate("Customer added"));
    if(c) done(c);
  }
  return <Sheet title={translate("New customer")} onClose={close}><form className="stack" onSubmit={save}>
    {match?.customer ? <><p>{match.customer.name}{" "}{translate("already uses")}{" "}{contact.mobile}.</p><Button tone="primary">{translate("Open customer")}</Button></> : <>
      <ContactFields contact={contact} change={setContact}/>
      {match?.error && <ErrorNote error={match.error} retry={retry}/>}
      {error && <ErrorNote error={error}/>}
      <Button tone="primary" busy={busy} disabled={!validContact(contact) || !match || !!match.error}>{translate("Add customer")}</Button></>}
  </form></Sheet>;
}

function CustomerProfile({selected,close,openOrder}:{selected:Customer;close:()=>void;openOrder:(id:number)=>void}) {
  const [page,setPage]=useState(0);
  const history=useLoad(()=>api<{rows:Order[];total:number}>(`/ops/orders?customerId=${selected.user_id}&limit=20&offset=${20*page}`),[page]);
  return <Sheet title={selected.name} onClose={close}><div className="stack">
    <dl className="facts">
      <div><dt>{translate("Mobile")}</dt><dd><a href={'tel:'+selected.mobile}>{selected.mobile}</a></dd></div>
      <div><dt>{translate("Address")}</dt><dd>{selected.address || translate("No address on file")}</dd></div>
      <div><dt>{translate("Account")}</dt><dd>{selected.account_type==='CUSTOMER'?translate("Registered customer"):translate("Unregistered customer")}</dd></div>
    </dl>
    <h2>{translate("Order history")}</h2>
    {selected.account_type==='GUEST' && <CustomerClaimButton key={selected.user_id} id={selected.user_id}/>}
    {!history.data ? history.error ? <ErrorNote error={history.error} retry={history.reload}/> : <Loading/> :
      history.data.rows.length ? <ul className="suggest">{history.data.rows.map(o=><li key={o.id}><button onClick={()=>openOrder(o.id)}>
        <b>{o.order_no}</b><span>{when(o.received_at,'date')} · {rupees(o.amount)}</span><StatusPill status={o.status}/></button></li>)}</ul>
      : <p>{translate("No orders yet.")}</p>}
    {history.data && history.data.total>20 && <div className="btn-pair">
      <Button disabled={!page} onClick={()=>setPage(p=>p-1)}>{translate("Previous")}</Button>
      <Button disabled={(page+1)*20>=history.data.total} onClick={()=>setPage(p=>p+1)}>{translate("Next")}</Button>
    </div>}
  </div></Sheet>;
}

export function RetailCounter({settings,services,onCreated}:{settings:OpsSettings;services:Service[];onCreated:(o:Order)=>void}) {
  const [account,setAccount]=useState<Customer['account_type']|null>(null);
  const [customer,setCustomer]=useState<Customer|null>(null);
  const chooseAccount = (type:Customer['account_type']) => {
    setCustomer(null);
    setAccount(type);
  };
  return <div className="sf-page">
    <div className="row-between"><h1>{translate("New order")}</h1>{customer && <Button size="sm" onClick={()=>setCustomer(null)}>{translate("Change customer")}</Button>}</div>
    <div className="retail-choices" role="group" aria-label={translate("Customer type")}>
      <Button size="lg" icon="users" tone={account==='CUSTOMER'?'primary':'quiet'} aria-pressed={account==='CUSTOMER'} onClick={()=>chooseAccount('CUSTOMER')}>{translate("Registered customer")}</Button>
      <Button size="lg" icon="plus" tone={account==='GUEST'?'primary':'quiet'} aria-pressed={account==='GUEST'} onClick={()=>chooseAccount('GUEST')}>{translate("Unregistered customer")}</Button>
    </div>
    {account==='CUSTOMER' && !customer && <FindCustomer account="CUSTOMER" onPick={setCustomer}/>}
    {(account==='GUEST' || customer) && <div className="stack">
      {account==='GUEST' && !customer && <details><summary>{translate("Find a returning customer")}</summary><FindCustomer account="GUEST" onPick={setCustomer}/></details>}
      <RetailOrderForm key={customer?.user_id || 'new'} settings={settings} services={services} customer={customer} onCreated={onCreated}/>
    </div>}
  </div>;
}

function RetailOrderForm({settings,services,customer,onCreated}:{settings:OpsSettings;services:Service[];customer:Customer|null;onCreated:(o:Order)=>void}) {
  const [contact,setContact]=useState<Contact>(customer || emptyContact());
  const {result:lookup,retry}=useMobileLookup(contact.mobile,!customer);
  const matched=customer || lookup?.customer;
  const registered=matched?.account_type==='CUSTOMER';
  const [prefilled,setPrefilled]=useState('');
  useEffect(()=>{
    if(!customer && matched && prefilled!==matched.mobile) {
      setContact({name:matched.name,address:matched.address,mobile:matched.mobile});setPrefilled(matched.mobile);
    }
  },[customer,matched,prefilled]);
  const [items,setItems]=useState<InvoiceLine[]>(()=>[blankLine(services[0]?.id)]);
  const [express,setExpress]=useState(false);
  const [paymentMode,setPaymentMode]=useState<'CASH'|'UPI'>('CASH');
  const [paidNow,setPaidNow]=useState(true);
  const [tag,setTag]=useState('');
  const [note,setNote]=useState('');
  const rid=useRef(requestId());
  const pending=useRef(false);
  const [refreshQuote,setRefreshQuote]=useState(0);
  const {busy,error,submit}=useFormAction();
  const [price,setPrice]=useState<{params:string;quote?:InvoiceQuote;error?:string}>();
  const canQuote=validContact(contact) && (!!customer || (!!lookup && !lookup.error && (!matched || prefilled===matched.mobile))) && items.length>0 && items.every(line=>{
    const svc=services.find(s=>s.id===line.serviceId);
    return svc && line.clothesCount>0 && (svc.unit!=='KG' || line.weightKg>0) && (!svc.garment_rates?.length || !!line.garment);
  });
  const payload=JSON.stringify({...contact,items,express,paymentMode,paidNow,note,tagNo:tag});
  const params=canQuote?payload:'';
  const validPrice=price?.params===params ? price : undefined;
  useEffect(()=>{
    if(!params) return;
    let active=true;
    const timer=setTimeout(()=>api<InvoiceQuote>('/ops/retail/quote',{body:JSON.parse(params)})
      .then(quote=>{if(active)setPrice({params,quote});})
      .catch((e:Error)=>{if(active)setPrice({params,error:e.message});}),200);
    return ()=>{active=false;clearTimeout(timer);};
  },[params,refreshQuote]);
  async function save(e:FormEvent) {
    e.preventDefault();
    if(!validPrice?.quote || pending.current) return;
    pending.current=true;
    try {
      const order=await submit(async()=>{
        try { return await api<Order>('/ops/retail/orders',{body:{...JSON.parse(payload),quotedAmount:validPrice.quote!.amount,requestId:rid.current}}); }
        catch (e) {
          if (e instanceof ApiError && e.details?.code==='PRICE_CHANGED') {
            setPrice(undefined);
            setRefreshQuote(n=>n+1);
          }
          throw e;
        }
      });
      if(order) onCreated(order);
    } finally {pending.current=false;}
  }
  if(!services.length) return <Empty title={translate("No services available")} icon="washer">{translate("Add an active service in Rules & pricing.")}</Empty>;
  return <form className="retail-order" onSubmit={save}>
    <fieldset className="retail-form stack" disabled={busy}>
      <ContactFields contact={contact} change={next=>{
        if(next.mobile!==contact.mobile && prefilled) {
          setContact(emptyContact(next.mobile));
          setPrefilled('');
        } else setContact(next);
      }} locked={registered} lockMobile={!!customer}/>
      {matched && !customer && <p>{registered?translate("Registered customer"):translate("Returning customer")} · {matched.name}</p>}
      {lookup?.error && <ErrorNote error={lookup.error} retry={retry}/>}
      <InvoiceItems services={services} items={items} onChange={setItems}
        basket={<DefaultBasketCard value={tag} onChange={setTag} required={settings.card_required} />}/>
      {settings.express_enabled && <Switch label={'Express · '+rupees(settings.express_fee)} checked={express} onChange={setExpress}/>}
      <Field label={translate("Note (optional)")}><input value={note} maxLength={200} onChange={e=>setNote(e.target.value)}/></Field>
    </fieldset>
    <aside className="retail-bill stack" aria-label={translate("Invoice and payment")}>
      <InvoiceSummary quote={validPrice?.quote ?? null}/>
      {(validPrice?.error || error) && <ErrorNote error={validPrice?.error || error}/>}
      <Segmented label={translate("Payment mode")} value={paymentMode} onChange={setPaymentMode} options={[{value:'CASH',label:'Cash'},{value:'UPI',label:'UPI'}]}/>
      {paymentMode==='UPI' && validPrice?.quote && <UpiQr amount={validPrice.quote.amount} note="Laundry invoice" size={156}/>}
      <Switch label={translate("Payment received now")} checked={paidNow} onChange={setPaidNow}/>
      <Button type="submit" tone="primary" busy={busy} disabled={!validPrice?.quote}>{translate("Take order")}</Button>
    </aside>
  </form>;
}
