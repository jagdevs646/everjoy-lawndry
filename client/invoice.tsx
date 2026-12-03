import type { Service } from './api';
import { rupees } from './lib';
import { Button, Field } from './ui';
import './styles/invoice.css';

export type InvoiceLine = { serviceId: number; weightKg: number; clothesCount: number; garment?: string };
export const blankLine = (serviceId = 0): InvoiceLine => ({ serviceId, weightKg: 0, clothesCount: 0 });
export type InvoiceQuote = {
  items: { service_name: string; garment?: string | null; unit: 'KG' | 'PIECE'; rate: number; weight_kg: number; clothes_count: number; amount: number }[];
  subtotal: number; express_fee: number; gst_rate: number; gst_amount: number; amount: number;
};

export function InvoiceItems({ services, items, onChange }: { services: Service[]; items: InvoiceLine[]; onChange: (items: InvoiceLine[]) => void }) {
  const edit = (index: number, line: InvoiceLine) => onChange(items.map((old, i) => i === index ? line : old));
  return <div className="invoice-items">
    {items.map((line, index) => {
      const service = services.find(s => s.id === line.serviceId);
      const garments = service?.garment_rates ?? [];
      return <fieldset key={index} className="invoice-line"><legend>Service {index + 1}</legend>
        <Field label="Laundry service"><select required value={line.serviceId || ''} onChange={e => edit(index, blankLine(Number(e.target.value)))}>
          <option value="" disabled>Choose a service</option>
          {services.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select></Field>
        {garments.length > 0 && <Field label="Garment"><select required value={line.garment || ''} onChange={e => edit(index, { ...line, garment: e.target.value })}>
          <option value="" disabled>Choose a garment</option>
          {garments.map(g => <option key={g.name} value={g.name}>{g.name} · {rupees(g.rate)}</option>)}
        </select></Field>}
        <div className="field-row">
          {service?.unit === 'KG' && <Field label="Weight (kg)"><input required type="number" inputMode="decimal" min="0.01" max="50" step="0.01" value={line.weightKg || ''} onChange={e => edit(index,{ ...line, weightKg: Number(e.target.value) })}/></Field>}
          <Field label={service?.unit === 'PIECE' ? 'Pieces' : 'Number of clothes'}><input required type="number" inputMode="numeric" min="1" max="300" step="1" value={line.clothesCount || ''} onChange={e => edit(index,{ ...line, clothesCount: Number(e.target.value) })}/></Field>
        </div>
        {items.length > 1 && <Button type="button" size="sm" onClick={() => onChange(items.filter((_,i) => i !== index))}>Remove line</Button>}
      </fieldset>;
    })}
    <Button type="button" icon="plus" disabled={items.length >= 30} onClick={() => onChange([...items, blankLine(services[0]?.id)])}>Add another service</Button>
  </div>;
}

export function InvoiceSummary({ quote }: { quote: InvoiceQuote | null }) {
  return <section className="counter-invoice" aria-label="Invoice" aria-live="polite">
    <h2>Invoice</h2>
    {!quote ? <p>Enter service quantities to see the bill.</p> : <>
      <ul>{quote.items.map((line, i) => <li key={i}><span>{line.service_name}{line.garment && ' · ' + line.garment}
        <small>{line.unit === 'KG' ? line.weight_kg + ' kg' : line.clothes_count + ' pcs'} × {rupees(line.rate)}</small></span><b>{rupees(line.amount)}</b></li>)}</ul>
      <dl><div><dt>Service subtotal</dt><dd>{rupees(quote.items.reduce((sum, line) => sum + Number(line.amount), 0))}</dd></div>
        {!!quote.express_fee && <div><dt>Express</dt><dd>{rupees(quote.express_fee)}</dd></div>}
        <div><dt>GST ({quote.gst_rate}%)</dt><dd>{rupees(quote.gst_amount)}</dd></div>
        <div className="invoice-total"><dt>Total bill</dt><dd>{rupees(quote.amount)}</dd></div>
      </dl>
    </>}
  </section>;
}
