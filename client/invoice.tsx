import { translate } from './i18n';
import { useId, useRef, type ReactNode } from 'react';
import type { Service } from './api';
import { rupees } from './lib';
import { Button, Field, Icon, IconButton } from './ui';
import './styles/invoice.css';

export type InvoiceLine = { serviceId: number; weightKg: number; clothesCount: number; garment?: string; tagNo?: string };
export const blankLine = (serviceId = 0): InvoiceLine => ({ serviceId, weightKg: 0, clothesCount: 0 });
export type InvoiceQuote = {
  items: { service_name: string; garment?: string | null; unit: 'KG' | 'PIECE'; rate: number; weight_kg: number; clothes_count: number; amount: number; tag_no?: string | null }[];
  subtotal: number; express_fee: number; gst_rate: number; gst_amount: number; amount: number;
};

export function InvoiceItems({ services, items, onChange, basket }: { services: Service[]; items: InvoiceLine[]; onChange: (items: InvoiceLine[]) => void; basket: ReactNode }) {
  const title = useId();
  const focusLine = useRef<number | null>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const edit = (index: number, line: InvoiceLine) => onChange(items.map((old, i) => i === index ? line : old));
  return <section className="invoice-items" aria-labelledby={title}>
    <h2 id={title}>{translate("Services & baskets")}</h2>
    {basket}
    {items.map((line, index) => {
      const service = services.find(s => s.id === line.serviceId);
      const garments = service?.garment_rates ?? [];
      const hasDetail = !!garments.length || service?.unit === 'KG';
      return <fieldset key={index} className={`invoice-line${items.length > 1 ? ' removable' : ''}`}>
        <legend className="sr-only">{translate("Service")}{" "}{index + 1}</legend>
        <div className="invoice-line-service">
          <Field label={translate("Laundry service")}><select required value={line.serviceId || ''} onChange={e => edit(index, { ...blankLine(Number(e.target.value)), tagNo: line.tagNo })} ref={input => {
            if (input && focusLine.current === index) { focusLine.current = null; input.focus(); }
          }}>
            <option value="" disabled>{translate("Choose a service")}</option>
            {services.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select></Field>
        </div>
        {service && <div className={`invoice-line-quantities${hasDetail ? ' has-detail' : ''}`}>
          {garments.length > 0 && <Field label={translate("Garment")}><select required value={line.garment || ''} onChange={e => edit(index, { ...line, garment: e.target.value })}>
            <option value="" disabled>{translate("Choose a garment")}</option>
            {garments.map(g => <option key={g.name} value={g.name}>{g.name} · {rupees(g.rate)}</option>)}
          </select></Field>}
          {service.unit === 'KG' && <Field label={translate("Weight (kg)")}><input required type="number" inputMode="decimal" min="0.01" max="50" step="0.01" value={line.weightKg || ''} onChange={e => edit(index,{ ...line, weightKg: Number(e.target.value) })}/></Field>}
          <Field label={service.unit === 'PIECE' ? translate("Pieces") : translate("Number of clothes")}><input required type="number" inputMode="numeric" min="1" max="300" step="1" value={line.clothesCount || ''} onChange={e => edit(index,{ ...line, clothesCount: Number(e.target.value) })}/></Field>
        </div>}
        {items.length > 1 && <IconButton className="invoice-line-remove" type="button" icon="x" label={translate("Remove service {value1}", { value1: index + 1 })} onClick={() => {
          onChange(items.filter((_, i) => i !== index));
          addButton.current?.focus();
        }} />}
        {service && (items.length > 1 || line.tagNo !== undefined) && <div className="invoice-line-card">
          {line.tagNo === undefined ? (
            <button type="button" className="link-btn" onClick={() => edit(index, { ...line, tagNo: '' })}>
              <Icon name="tag" size={16} />{translate("Use a separate card")}</button>
          ) : (
            <>
              <Field label={translate("Basket card for this service")}>
                <input value={line.tagNo} onChange={e => edit(index, { ...line, tagNo:e.target.value.toUpperCase() })}
                  placeholder={translate("Card number")} maxLength={60} autoComplete="off" spellCheck={false} />
              </Field>
              <button type="button" className="link-btn" onClick={() => edit(index, { ...line, tagNo: undefined })}>{translate("Use default")}</button>
            </>
          )}
        </div>}
      </fieldset>;
    })}
    <div className="invoice-items-actions">
      <Button ref={addButton} type="button" icon="plus" disabled={items.length >= 30} onClick={() => {
        focusLine.current = items.length;
        onChange([...items, blankLine()]);
      }}>{translate("Add another service")}</Button>
    </div>
  </section>;
}

export function InvoiceSummary({ quote }: { quote: InvoiceQuote | null }) {
  return <section className="counter-invoice" aria-label={translate("Invoice")} aria-live="polite">
    <h2>{translate("Invoice")}</h2>
    {!quote ? <p>{translate("Enter service quantities to see the bill.")}</p> : <>
      <ul>{quote.items.map((line, i) => <li key={i}><span>{line.service_name}{line.garment && ' · ' + line.garment}
        <small>{line.unit === 'KG' ? line.weight_kg + ' kg' : line.clothes_count + ' pcs'} × {rupees(line.rate)}{line.tag_no ? translate(" · Card {value1}", { value1: line.tag_no }) : ''}</small></span><b>{rupees(line.amount)}</b></li>)}</ul>
      <dl><div><dt>{translate("Service subtotal")}</dt><dd>{rupees(quote.items.reduce((sum, line) => sum + Number(line.amount), 0))}</dd></div>
        {!!quote.express_fee && <div><dt>{translate("Express")}</dt><dd>{rupees(quote.express_fee)}</dd></div>}
        <div><dt>{translate("GST (")}{quote.gst_rate}%)</dt><dd>{rupees(quote.gst_amount)}</dd></div>
        <div className="invoice-total"><dt>{translate("Total bill")}</dt><dd>{rupees(quote.amount)}</dd></div>
      </dl>
    </>}
  </section>;
}
