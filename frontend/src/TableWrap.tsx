import { Children, cloneElement, isValidElement, type ReactElement, type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { t as tr, tf, locale, numberLocale } from './i18n';
import { downloadXlsx } from './xlsx';

type Kind = 'text' | 'number' | 'date';
interface Prefs { hidden: string[]; widths: Record<string, number>; sort: { col: string; dir: 1 | -1 } | null }
interface Info { headers: string[]; kinds: Kind[]; edges: (number | null)[]; headH: number; rows: number; shown: number; editable: boolean; matches: boolean }

const EMPTY_PREFS: Prefs = { hidden: [], widths: {}, sort: null };
const EMPTY_INFO: Info = { headers: [], kinds: [], edges: [], headH: 0, rows: 0, shown: 0, editable: false, matches: false };
const COLLAPSED_KEY = 'agera.tableTools.collapsed';
const COLLAPSED_EVENT = 'agera-table-tools';
const EMPTY_VALUE = '\u0000';

/** Shared, remembered open/closed state of the search, filter and column tools above every table. */
export function useToolsCollapsed(): [boolean, (collapsed: boolean) => void] {
  const [collapsed, setState] = useState(() => localStorage.getItem(COLLAPSED_KEY) === '1');
  useEffect(() => {
    const sync = () => setState(localStorage.getItem(COLLAPSED_KEY) === '1');
    window.addEventListener(COLLAPSED_EVENT, sync);
    return () => window.removeEventListener(COLLAPSED_EVENT, sync);
  }, []);
  return [collapsed, (v: boolean) => { localStorage.setItem(COLLAPSED_KEY, v ? '1' : '0'); window.dispatchEvent(new Event(COLLAPSED_EVENT)); }];
}

let monthCache: { loc: string; map: Map<string, number> } | null = null;
function months(): Map<string, number> {
  const loc = locale();
  if (monthCache?.loc === loc) return monthCache.map;
  const map = new Map<string, number>();
  for (let m = 0; m < 12; m++) {
    const token = new Date(2000, m, 15).toLocaleDateString(loc, { day: 'numeric', month: 'short', year: 'numeric' }).replace(/[\d,]/g, ' ').trim().split(/\s+/)[0];
    if (token) map.set(token.toLowerCase().replace(/\.$/, ''), m);
  }
  monthCache = { loc, map };
  return map;
}

const isEmpty = (v: string) => v === '' || v === '—' || v === '-';

function asDate(text: string): number | null {
  const tokens = text.toLowerCase().split(/[\s,]+/).filter(Boolean);
  if (tokens.length < 3 || tokens.length > 5) return null;
  let day: number | undefined, month: number | undefined, year: number | undefined, hh = 0, mm = 0;
  for (const tk of tokens) {
    if (/^\d{4}$/.test(tk)) year = Number(tk);
    else if (/^\d{1,2}\.?$/.test(tk)) day = parseInt(tk, 10);
    else if (/^\d{1,2}:\d{2}$/.test(tk)) [hh, mm] = tk.split(':').map(Number);
    else { const m = months().get(tk.replace(/\.$/, '')); if (m === undefined) return null; month = m; }
  }
  return day === undefined || month === undefined || year === undefined ? null : new Date(year, month, day, hh, mm).getTime();
}

function asNumber(text: string): number | null {
  const s = text.replace(/[€$£%\s\u00a0\u202f]/g, '').replace(/\u2212/g, '-');
  if (!/^[-+]?\d[\d.,]*$/.test(s)) return null;
  const dec = new Intl.NumberFormat(numberLocale()).formatToParts(1.5).find((p) => p.type === 'decimal')?.value ?? '.';
  const n = Number(s.split(dec === ',' ? '.' : ',').join('').replace(dec, '.'));
  return Number.isFinite(n) ? n : null;
}

const sortValue = (text: string, kind: Kind): string | number | null =>
  isEmpty(text) ? null : kind === 'number' ? asNumber(text) : kind === 'date' ? asDate(text) : text;

function compare(a: string | number | null, b: string | number | null): number {
  if (a === null || b === null) return a === b ? 0 : a === null ? 1 : -1;
  return typeof a === 'number' && typeof b === 'number' ? a - b : String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' });
}

/** "> 100", "<=50", "10-50", "=15" on number columns; otherwise “contains”. */
function numberMatches(text: string, filter: string): boolean {
  const v = asNumber(text);
  const op = /^(>=|<=|>|<|=)\s*(-?[\d.,]+)$/.exec(filter);
  const range = /^(-?[\d.,]+)\s*-\s*(-?[\d.,]+)$/.exec(filter);
  if (v !== null && op) {
    const x = asNumber(op[2]) ?? NaN;
    return op[1] === '>' ? v > x : op[1] === '<' ? v < x : op[1] === '>=' ? v >= x : op[1] === '<=' ? v <= x : v === x;
  }
  if (v !== null && range) return v >= (asNumber(range[1]) ?? NaN) && v <= (asNumber(range[2]) ?? NaN);
  return text.toLowerCase().includes(filter.toLowerCase());
}

const routeKey = () => window.location.hash.split('?')[0].replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, ':id');

function loadPrefs(key: string): Prefs {
  try { return { ...EMPTY_PREFS, ...(JSON.parse(localStorage.getItem(key) ?? '{}') as Partial<Prefs>) }; } catch { return EMPTY_PREFS; }
}

/**
 * Every table in Agera sits in this wrapper. It gives the table its own scroll area that ends at the bottom of the window, so the
 * header row and both scrollbars stay in view. Tables with a header row also get sorting (click a header), search, per-column
 * filters, show/hide columns, column resizing and an export of the current view; the layout is remembered per table. Tables
 * with input fields (editors) and `plain` tables only get the scroll area.
 */
export function TableWrap({ children, plain }: { children: ReactNode; plain?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const id = useId().replace(/[^\w-]/g, '');
  const values = useRef(new Map<string, string[]>());
  const [, setVersion] = useState(0);
  const [info, setInfo] = useState<Info>(EMPTY_INFO);
  const [prefs, setPrefs] = useState<Prefs>(EMPTY_PREFS);
  const [filters, setFilters] = useState<Record<string, string>>({});
  const [search, setSearch] = useState('');
  const [showFilters, setShowFilters] = useState(false);
  const [menu, setMenu] = useState(false);
  const [collapsed, setCollapsed] = useToolsCollapsed();

  const table = isValidElement(children) && children.type === 'table' ? (children as ReactElement<{ children?: ReactNode }>) : null;
  const parts = table ? Children.toArray(table.props.children) : [];
  const bodyAt = parts.findIndex((p) => isValidElement(p) && p.type === 'tbody');
  const body = bodyAt >= 0 ? (parts[bodyAt] as ReactElement<{ children?: ReactNode }>) : null;
  const rowEls = body ? Children.toArray(body.props.children).filter(isValidElement) : [];
  const interactive = !plain && !!body && info.headers.length > 0 && !info.editable;
  const prefsKey = interactive ? `agera.table.${routeKey()}|${info.headers.join('|')}` : '';

  useEffect(() => { setPrefs(prefsKey ? loadPrefs(prefsKey) : EMPTY_PREFS); }, [prefsKey]);
  const savePrefs = (next: Prefs) => { setPrefs(next); if (prefsKey) localStorage.setItem(prefsKey, JSON.stringify(next)); };

  const sortAt = prefs.sort ? info.headers.indexOf(prefs.sort.col) : -1;
  let ordered = rowEls;
  if (interactive && info.matches && sortAt >= 0 && prefs.sort) {
    const kind = info.kinds[sortAt] ?? 'text';
    const dir = prefs.sort.dir;
    const v = (el: ReactElement) => sortValue(values.current.get(String(el.key))?.[sortAt] ?? '', kind);
    ordered = [...rowEls].sort((a, b) => compare(v(a), v(b)) * dir);
  }
  const hiddenAt = new Set(prefs.hidden.map((h) => info.headers.indexOf(h)).filter((i) => i >= 0));
  const selectAt = new Set(info.headers.map((_, i) => i).filter((i) => {
    if (info.kinds[i] !== 'text' || info.rows < 4) return false;
    const distinct = new Set([...values.current.values()].map((r) => r[i] ?? ''));
    return distinct.size > 1 && distinct.size <= 12;
  }));

  // Fit the scroll area to the window.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const fit = () => {
      if (el.closest('.drawer')) { el.style.maxHeight = ''; return; }
      const bars = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--bars-height')) || 105;
      const room = window.innerHeight - (el.getBoundingClientRect().top + window.scrollY) - 16;
      el.style.maxHeight = `${Math.round(room >= 320 ? room : Math.max(320, window.innerHeight - bars - 16))}px`;
    };
    fit();
    const tableEl = el.querySelector(':scope > table');
    const observer = new ResizeObserver(() => { fit(); setVersion((v) => v + 1); });
    observer.observe(document.body);
    if (tableEl) observer.observe(tableEl);
    window.addEventListener('resize', fit);
    return () => { observer.disconnect(); window.removeEventListener('resize', fit); };
  }, []);

  // Read headers and cell texts from the rendered table, apply the filters and measure the column edges.
  useLayoutEffect(() => {
    const tableEl = ref.current?.querySelector(':scope > table') as HTMLTableElement | null;
    if (!tableEl) return;
    const ths = [...(tableEl.tHead?.rows[0]?.cells ?? [])] as HTMLElement[];
    const headers = ths.map((th) => th.textContent?.trim() ?? '');
    const tbody = tableEl.tBodies[0];
    const trs = tbody ? [...tbody.rows] : [];
    const editable = !!tbody?.querySelector('input:not([data-row-select]), select, textarea');
    const matches = trs.length === ordered.length;
    let changed = false;
    if (matches) {
      trs.forEach((row, i) => {
        const key = String(ordered[i].key);
        const texts = [...row.cells].map((c) => c.textContent?.trim() ?? '');
        if (values.current.get(key)?.join('\u0001') !== texts.join('\u0001')) { values.current.set(key, texts); changed = true; }
      });
      const keys = new Set(ordered.map((e) => String(e.key)));
      for (const k of [...values.current.keys()]) if (!keys.has(k)) values.current.delete(k);
    }
    const all = [...values.current.values()];
    const kinds: Kind[] = headers.map((_, i) => {
      const sample = all.map((r) => r[i] ?? '').filter((v) => !isEmpty(v));
      if (sample.length === 0) return 'text';
      if (sample.every((v) => asNumber(v) !== null)) return 'number';
      if (sample.every((v) => asDate(v) !== null)) return 'date';
      return 'text';
    });
    const q = search.trim().toLowerCase();
    let shown = 0;
    trs.forEach((row) => {
      const texts = [...row.cells].map((c) => c.textContent?.trim() ?? '');
      const pass = !interactive || (headers.every((h, i) => {
        const f = filters[h]?.trim();
        if (!f) return true;
        const v = texts[i] ?? '';
        if (f === EMPTY_VALUE) return isEmpty(v);
        if (selectAt.has(i)) return v === f;
        return kinds[i] === 'number' ? numberMatches(v, f) : v.toLowerCase().includes(f.toLowerCase());
      }) && (!q || texts.some((t, i) => !hiddenAt.has(i) && t.toLowerCase().includes(q))));
      if (row.hidden === pass) row.hidden = !pass;
      if (pass) shown++;
    });
    const rtl = getComputedStyle(tableEl).direction === 'rtl';
    const edges = ths.map((th) => (th.offsetWidth ? (rtl ? th.offsetLeft : th.offsetLeft + th.offsetWidth) : null));
    const next: Info = { headers, kinds, edges, headH: tableEl.tHead?.offsetHeight ?? 0, rows: trs.length, shown, editable, matches };
    if (JSON.stringify(next) !== JSON.stringify(info)) setInfo(next);
    else if (changed && sortAt >= 0) setVersion((v) => v + 1);
  });

  useEffect(() => {
    if (!menu) return;
    const close = (e: MouseEvent) => { if (!menuRef.current?.contains(e.target as Node)) setMenu(false); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [menu]);

  const onHeaderClick = (e: React.MouseEvent) => {
    if (!interactive || !info.matches) return;
    const target = e.target as HTMLElement;
    const th = target.closest('th');
    if (!th || th.parentElement !== (ref.current?.querySelector(':scope > table') as HTMLTableElement | null)?.tHead?.rows[0]) return;
    if (target.closest('a, button, input, select, label, .tw-resize')) return;
    const col = info.headers[(th as HTMLTableCellElement).cellIndex];
    if (!col) return;
    const s = prefs.sort;
    savePrefs({ ...prefs, sort: s?.col !== col ? { col, dir: 1 } : s.dir === 1 ? { col, dir: -1 } : null });
  };

  const startResize = (index: number, e: React.PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const ths = [...((ref.current?.querySelector(':scope > table') as HTMLTableElement | null)?.tHead?.rows[0]?.cells ?? [])];
    const widths: Record<string, number> = {};
    ths.forEach((th, i) => { if (!hiddenAt.has(i)) widths[info.headers[i]] = prefs.widths[info.headers[i]] ?? th.offsetWidth; });
    const col = info.headers[index];
    const start = widths[col];
    const startX = e.clientX;
    const rtl = getComputedStyle(ref.current!).direction === 'rtl';
    let latest: Prefs = { ...prefs, widths };
    setPrefs(latest);
    const move = (ev: PointerEvent) => {
      latest = { ...latest, widths: { ...widths, [col]: Math.max(50, Math.round(start + (rtl ? startX - ev.clientX : ev.clientX - startX))) } };
      setPrefs(latest);
    };
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); savePrefs(latest); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const visibleCols = info.headers.map((h, i) => ({ h, i })).filter(({ i }) => !hiddenAt.has(i));
  const fixed = interactive && visibleCols.length > 0 && visibleCols.every(({ h }) => prefs.widths[h]);
  const root = `[data-tw="${id}"]`;
  const css = interactive ? [
    ...[...hiddenAt].map((i) => `${root} > table > * > tr > :nth-child(${i + 1}):not([colspan]) { display: none; }`),
    sortAt >= 0 && info.matches && prefs.sort ? `${root} > table > thead > tr:first-child > th:nth-child(${sortAt + 1})::after { content: '${prefs.sort.dir === 1 ? ' ▲' : ' ▼'}'; color: var(--accent); }` : '',
    fixed ? `${root} > table { table-layout: fixed; width: ${visibleCols.reduce((s, { h }) => s + prefs.widths[h], 0)}px; }
      ${root} > table > * > tr > * { white-space: normal; overflow-wrap: anywhere; }
      ${visibleCols.map(({ h, i }) => `${root} > table > thead > tr:first-child > th:nth-child(${i + 1}) { width: ${prefs.widths[h]}px; }`).join('\n')}` : '',
  ].join('\n') : '';

  const activeFilters = Object.values(filters).filter((f) => f.trim()).length + (search.trim() ? 1 : 0);
  const exportView = () => {
    const tableEl = ref.current?.querySelector(':scope > table') as HTMLTableElement | null;
    if (!tableEl) return;
    const cols = visibleCols.map(({ i }) => i);
    const rows = [...(tableEl.tBodies[0]?.rows ?? [])].filter((r) => !r.hidden).map((r) => cols.map((i) => {
      const t = r.cells[i]?.textContent?.trim() ?? '';
      return info.kinds[i] === 'number' ? (asNumber(t) ?? t) : t;
    }));
    const title = document.querySelector('main h1')?.textContent?.trim() || 'agera-table';
    downloadXlsx(`${title.replace(/[^\w.-]+/g, '-')}.xlsx`, 'Export', [cols.map((i) => info.headers[i]), ...rows]);
  };
  const options = (i: number) => [...new Set([...values.current.values()].map((r) => r[i] ?? ''))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const tools = interactive && info.rows >= 2;
  const countText = tf("{shown} of {total} rows", { shown: info.shown, total: info.rows });

  return (
    <>
      {tools && (
        <div className="grid-toolbar tw-tools">
          <button type="button" className="tw-collapse" aria-expanded={!collapsed} title={collapsed ? tr("Show search and filters") : tr("Hide search and filters")} onClick={() => setCollapsed(!collapsed)}>
            {collapsed ? '▸' : '▾'}{collapsed ? ` ${tr("Search and filters")}` : ''}
          </button>
          {!collapsed && (
            <>
              <input className="list-search" type="search" value={search} placeholder={tr("Search in this list…")} aria-label={tr("Search in this list…")} onChange={(e) => setSearch(e.target.value)} />
              <button type="button" className="secondary small" aria-pressed={showFilters} onClick={() => setShowFilters((v) => !v)}>{tr("Filters")}{activeFilters > 0 ? ` (${activeFilters})` : ''}</button>
              {activeFilters > 0 && <button type="button" className="link-button" onClick={() => { setFilters({}); setSearch(''); }}>{tr("Clear filters")}</button>}
              <div className="grid-menu-anchor" ref={menuRef}>
                <button type="button" className="secondary small" aria-expanded={menu} onClick={() => setMenu((v) => !v)}>{tr("Columns")} ▾</button>
                {menu && (
                  <div className="menu grid-columns-menu" role="menu">
                    {info.headers.map((h, i) => h && (
                      <label key={`${h}-${i}`} className="grid-column-option">
                        <input type="checkbox" checked={!hiddenAt.has(i)} onChange={() => {
                          const hidden = hiddenAt.has(i) ? prefs.hidden.filter((x) => x !== h) : [...prefs.hidden, h];
                          if (hidden.length < info.headers.length) savePrefs({ ...prefs, hidden });
                        }} /> {h}
                      </label>
                    ))}
                    <div className="menu-group">
                      <button type="button" className="link-button" onClick={() => savePrefs({ ...prefs, hidden: [] })}>{tr("Show all columns")}</button>
                      <button type="button" className="link-button" onClick={() => savePrefs(EMPTY_PREFS)}>{tr("Reset layout")}</button>
                    </div>
                  </div>
                )}
              </div>
              <button type="button" className="secondary small" onClick={exportView}>{tr("Export view (.xlsx)")}</button>
            </>
          )}
          <span className="muted grid-count">{countText}{collapsed && activeFilters > 0 ? ` · ${tr("filtered")}` : ''}</span>
        </div>
      )}
      {tools && !collapsed && showFilters && (
        <div className="tw-filters">
          {visibleCols.filter(({ h }) => h).map(({ h, i }) => (
            <label key={`${h}-${i}`} className="tw-filter">
              <span>{h}</span>
              {selectAt.has(i) ? (
                <select value={filters[h] ?? ''} onChange={(e) => setFilters((f) => ({ ...f, [h]: e.target.value }))}>
                  <option value="">{tr("All")}</option>
                  {options(i).map((o) => <option key={o || 'empty'} value={isEmpty(o) ? EMPTY_VALUE : o}>{isEmpty(o) ? tr("(empty)") : o}</option>)}
                </select>
              ) : (
                <input type="search" value={filters[h] ?? ''} placeholder={info.kinds[i] === 'number' ? '> 100, 10-50' : tr("Contains…")} onChange={(e) => setFilters((f) => ({ ...f, [h]: e.target.value }))} />
              )}
            </label>
          ))}
        </div>
      )}
      {tools && !collapsed && <p className="field-hint grid-hint">{tr("Click a header to sort. Drag a header's edge to resize it; double-click an edge to reset the widths.")}</p>}
      <div className={interactive ? 'table-wrap tw-interactive' : 'table-wrap'} ref={ref} data-tw={id} onClick={onHeaderClick}>
        {css && <style>{css}</style>}
        {interactive && info.matches && (
          <div className="tw-handles" aria-hidden>
            {info.edges.map((x, i) => x !== null && (
              <span key={i} className="tw-resize" style={{ left: x - 4, height: info.headH }} onPointerDown={(e) => startResize(i, e)}
                onDoubleClick={() => savePrefs({ ...prefs, widths: {} })} />
            ))}
          </div>
        )}
        {table && body ? cloneElement(table, undefined, parts.map((p, i) => (i === bodyAt ? cloneElement(body, undefined, ordered) : p))) : children}
      </div>
    </>
  );
}
