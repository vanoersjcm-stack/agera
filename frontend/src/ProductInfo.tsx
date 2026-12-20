import { useState } from 'react';
import { t, tf } from './i18n';

export const STANDARD_BRANDS = ['Agera', 'Microsoft', 'Collabora'];
export const STANDARD_CATEGORIES = [
  'Consultancy', 'SLA Nexus', 'SLA Symphony', 'SLA Vanguard', 'Seat Nexus', 'Seat Symphony', 'Seat Vanguard', 'Support',
  'System software Nexus', 'System software Symphony', 'System software Vanguard', 'Vertical software RetailPower',
];

export interface ExplainedProduct { name: string; whyNeeded?: string | null; whereOperates?: string | null; howWorks?: string | null }

const OTHER = '__other__';

/** Standard values first, then values this organisation already uses, then “Other…” to type a new one. */
export function ListSelect({ label, value, onChange, standard, inUse, sort }: { label: string; value: string; onChange: (v: string) => void; standard: string[]; inUse: (string | null)[]; sort?: boolean }) {
  const std = sort ? [...standard].sort((a, b) => a.localeCompare(b)) : standard;
  const [typing, setTyping] = useState(false);
  // The current value always stays selectable, also before the catalogue has loaded.
  const custom = [...new Set([...inUse, typing ? null : value].filter((v): v is string => !!v && !standard.includes(v)))].sort((a, b) => a.localeCompare(b));
  return typing ? (
    <span className="inline-other">
      <input aria-label={label} maxLength={100} value={value} onChange={(e) => onChange(e.target.value)} placeholder={t("Type a new value")} autoFocus />
      <button type="button" className="link-button" onClick={() => (setTyping(false), onChange(''))}>{t("Choose from the list")}</button>
    </span>
  ) : (
    <select aria-label={label} value={value} onChange={(e) => (e.target.value === OTHER ? (setTyping(true), onChange('')) : onChange(e.target.value))}>
      <option value="">{t("— None —")}</option>
      <optgroup label={t("Standard")}>{std.map((v) => <option key={v} value={v}>{v}</option>)}</optgroup>
      {custom.length > 0 && <optgroup label={t("Custom")}>{custom.map((v) => <option key={v} value={v}>{v}</option>)}</optgroup>}
      <option value={OTHER}>{t("Other (type a new one)…")}</option>
    </select>
  );
}

export function explanationText(p: ExplainedProduct): string {
  return [
    p.name,
    `1. ${t("Why you need it")}: ${p.whyNeeded ?? ''}`,
    `2. ${t("Where it operates")}: ${p.whereOperates ?? ''}`,
    `3. ${t("How it works")}: ${p.howWorks ?? ''}`,
  ].join('\n');
}

/** Product name with its 3-point explanation (why → where → how), opened with ⓘ and copyable in one click. */
export function ProductName({ product }: { product: ExplainedProduct }) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const has = !!(product.whyNeeded || product.whereOperates || product.howWorks);
  if (!has) return <>{product.name}</>;
  const copy = () => void navigator.clipboard?.writeText(explanationText(product)).then(() => (setCopied(true), setTimeout(() => setCopied(false), 2000)));
  return (
    <span className="product-name">
      {product.name}{' '}
      <button type="button" className="link-button info-toggle" aria-expanded={open} title={tf("Explanation of {name}", { name: product.name })} onClick={() => setOpen(!open)}>ⓘ</button>
      {open && (
        <span className="product-explanation" role="note">
          <ol>
            <li><strong>{t("Why you need it")}:</strong> {product.whyNeeded || '—'}</li>
            <li><strong>{t("Where it operates")}:</strong> {product.whereOperates || '—'}</li>
            <li><strong>{t("How it works")}:</strong> {product.howWorks || '—'}</li>
          </ol>
          <button type="button" className="secondary small" onClick={copy}>{copied ? t("Copied") : t("Copy explanation")}</button>
        </span>
      )}
    </span>
  );
}
