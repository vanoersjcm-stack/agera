import { Field } from './ui';
import { t } from './i18n';

/** V48 structured address shared by clients, third parties and stores. */
export interface AddressValue { street: string; houseNumber: string; suiteNumber: string; postalCode: string; city: string; country: string }
type AddressSource = Partial<Record<keyof AddressValue, string | null>>;

export const addressValue = (r: AddressSource = {}, country = ''): AddressValue => ({
  street: r.street ?? '', houseNumber: r.houseNumber ?? '', suiteNumber: r.suiteNumber ?? '',
  postalCode: r.postalCode ?? '', city: r.city ?? '', country: r.country ?? country,
});

export const addressBody = (a: AddressValue) => ({
  street: a.street.trim() || null, houseNumber: a.houseNumber.trim() || null, suiteNumber: a.suiteNumber.trim() || null,
  postalCode: a.postalCode.trim() || null, city: a.city.trim() || null, country: a.country.trim() || null,
});

export const addressText = (r: { address?: string | null; postalCode?: string | null; city?: string | null; country?: string | null }) =>
  [r.address, [r.postalCode, r.city].filter(Boolean).join(' '), r.country].filter(Boolean).join(', ') || '—';

/** Postal-code prefix match that ignores spaces and case ("65" matches "6511 AB"). */
export const postcodeStarts = (postalCode: string | null | undefined, prefix: string) =>
  !prefix.trim() || (postalCode ?? '').replace(/\s/g, '').toUpperCase().startsWith(prefix.replace(/\s/g, '').toUpperCase());

export function AddressFields({ value, onChange }: { value: AddressValue; onChange: (v: AddressValue) => void }) {
  const set = (k: keyof AddressValue) => (e: { target: { value: string } }) => onChange({ ...value, [k]: e.target.value });
  return (
    <>
      <div className="field-row">
        <Field label={t("Street")}><input maxLength={200} value={value.street} onChange={set('street')} /></Field>
        <Field label={t("House / building no.")}><input maxLength={20} value={value.houseNumber} onChange={set('houseNumber')} /></Field>
        <Field label={t("Suite / unit no.")}><input maxLength={20} value={value.suiteNumber} onChange={set('suiteNumber')} placeholder={t("Optional")} /></Field>
      </div>
      <div className="field-row">
        <Field label={t("Postal code")}><input maxLength={20} value={value.postalCode} onChange={set('postalCode')} /></Field>
        <Field label={t("City")}><input maxLength={100} value={value.city} onChange={set('city')} /></Field>
        <Field label={t("Country")}><input maxLength={100} value={value.country} onChange={set('country')} /></Field>
      </div>
    </>
  );
}
