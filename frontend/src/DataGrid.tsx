import { type PointerEvent as ReactPointerEvent, type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { t as tr, tf } from './i18n';
import { downloadXlsx } from './xlsx';
import { useToolsCollapsed } from './TableWrap';
import { TableWrap } from './ui';

export interface GridColumn<T> {
  key: string;
  label: string;
  /** Used for sorting, filtering, search and export. */
  value: (row: T) => string | number | null | undefined;
  render?: (row: T) => ReactNode;
  num?: boolean;
  mono?: boolean;
  /** Hidden until the user shows it. */
  hidden?: boolean;
  /** 'select' filters on the distinct values of the column. */
  filter?: 'text' | 'select';
}

interface Layout { order: string[]; hidden: string[]; widths: Record<string, number>; sort: { key: string; dir: 1 | -1 } | null }

const storageKey = (id: string) => `agera.grid.${id}`;
const MIN_WIDTH = 60;

function loadLayout(id: string): Partial<Layout> {
  try { return JSON.parse(localStorage.getItem(storageKey(id)) ?? '{}') as Partial<Layout>; } catch { return {}; }
}

/** Numbers: "> 100", "<=50", "100-500", "=15"; otherwise “contains”. */
function matches(value: string | number | null | undefined, filter: string, num: boolean): boolean {
  const f = filter.trim();
  if (!f) return true;
  if (num && typeof value === 'number') {
    const n = (s: string) => Number(s.replace(/\s/g, '').replace(',', '.'));
    const op = /^(>=|<=|>|<|=)\s*(-?[\d.,]+)$/.exec(f);
    if (op) {
      const x = n(op[2]);
      return op[1] === '>' ? value > x : op[1] === '<' ? value < x : op[1] === '>=' ? value >= x : op[1] === '<=' ? value <= x : value === x;
    }
    const range = /^(-?[\d.,]+)\s*-\s*(-?[\d.,]+)$/.exec(f);
    if (range) return value >= n(range[1]) && value <= n(range[2]);
  }
  return String(value ?? '').toLowerCase().includes(f.toLowerCase());
}

const compare = (a: string | number | null | undefined, b: string | number | null | undefined): number => {
  const empty = (v: unknown) => v === null || v === undefined || v === '';
  if (empty(a) || empty(b)) return empty(a) === empty(b) ? 0 : empty(a) ? 1 : -1;
  return typeof a === 'number' && typeof b === 'number' ? a - b : String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' });
};

/**
 * Interactive table: sort by clicking a header, filter per column, search, show/hide and reorder columns, resize by dragging a
 * header edge. The layout (order, hidden columns, widths, sort) is remembered per grid in this browser.
 */
export function DataGrid<T>({ id, columns, rows, rowKey, exportName }: { id: string; columns: GridColumn<T>[]; rows: T[]; rowKey: (row: T) => string; exportName?: string }) {
  const saved = useMemo(() => loadLayout(id), [id]);
  const defaults = (): Layout => ({ order: columns.map((c) => c.key), hidden: columns.filter((c) => c.hidden).map((c) => c.key), widths: {}, sort: null });
  const [layout, setLayout] = useState<Layout>(() => ({ ...defaults(), ...saved }));
  const [filters, setFilters] = useState<Record<string, string>>({});
  const [showFilters, setShowFilters] = useState(false);
  const [search, setSearch] = useState('');
  const [collapsed, setCollapsed] = useToolsCollapsed();
  const [menu, setMenu] = useState(false);
  const [dragKey, setDragKey] = useState<string | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const headRefs = useRef<Record<string, HTMLTableCellElement | null>>({});

  useEffect(() => { localStorage.setItem(storageKey(id), JSON.stringify(layout)); }, [id, layout]);
  useEffect(() => {
    if (!menu) return;
    const close = (e: MouseEvent) => { if (!menuRef.current?.contains(e.target as Node)) setMenu(false); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [menu]);

  const byKey = new Map(columns.map((c) => [c.key, c]));
  const ordered = [...layout.order.filter((k) => byKey.has(k)), ...columns.map((c) => c.key).filter((k) => !layout.order.includes(k))].map((k) => byKey.get(k)!);
  const visible = ordered.filter((c) => !layout.hidden.includes(c.key));

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    let out = rows.filter((r) =>
      columns.every((c) => {
        const f = filters[c.key];
        if (!f) return true;
        return c.filter === 'select' ? String(c.value(r) ?? '') === (f === '\u0000' ? '' : f) : matches(c.value(r), f, !!c.num);
      }) && (!q || visible.some((c) => String(c.value(r) ?? '').toLowerCase().includes(q))));
    const s = layout.sort;
    const col = s && byKey.get(s.key);
    if (s && col) out = [...out].sort((a, b) => compare(col.value(a), col.value(b)) * s.dir);
    return out;
  }, [rows, columns, filters, search, layout.sort, layout.hidden]);

  const activeFilters = Object.values(filters).filter(Boolean).length + (search.trim() ? 1 : 0);
  const fixed = visible.length > 0 && visible.every((c) => layout.widths[c.key]);
  const tableWidth = fixed ? visible.reduce((sum, c) => sum + layout.widths[c.key], 0) : undefined;

  const toggleSort = (key: string) => setLayout((l) => ({
    ...l,
    sort: l.sort?.key !== key ? { key, dir: 1 } : l.sort.dir === 1 ? { key, dir: -1 } : null,
  }));
  const toggleColumn = (key: string) => setLayout((l) => {
    const hidden = l.hidden.includes(key) ? l.hidden.filter((k) => k !== key) : [...l.hidden, key];
    return hidden.length >= columns.length ? l : { ...l, hidden };
  });
  const startResize = (key: string, e: ReactPointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const widths: Record<string, number> = { ...layout.widths };
    for (const c of visible) widths[c.key] = widths[c.key] ?? headRefs.current[c.key]?.offsetWidth ?? 140;
    const startX = e.clientX;
    const start = widths[key];
    const rtl = document.documentElement.dir === 'rtl';
    const move = (ev: PointerEvent) => setLayout((l) => ({ ...l, widths: { ...widths, [key]: Math.max(MIN_WIDTH, Math.round(start + (rtl ? startX - ev.clientX : ev.clientX - startX))) } }));
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    setLayout((l) => ({ ...l, widths }));
  };
  const autoFit = (key: string) => setLayout((l) => {
    const widths = { ...l.widths };
    delete widths[key];
    return { ...l, widths: Object.keys(widths).length === 0 ? {} : { ...widths, [key]: 140 } };
  });
  const drop = (target: string) => {
    if (!dragKey || dragKey === target) return;
    setLayout((l) => {
      const order = ordered.map((c) => c.key).filter((k) => k !== dragKey);
      order.splice(order.indexOf(target), 0, dragKey);
      return { ...l, order };
    });
    setDragKey(null);
  };
  const exportView = () => downloadXlsx(`${(exportName ?? id).replace(/[^\w.-]+/g, '-')}.xlsx`, 'Export',
    [visible.map((c) => c.label), ...shown.map((r) => visible.map((c) => c.value(r) ?? ''))]);
  const options = (c: GridColumn<T>) => [...new Set(rows.map((r) => String(c.value(r) ?? '')))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

  return (
    <div className="data-grid">
      <div className="grid-toolbar">
        <button type="button" className="tw-collapse" aria-expanded={!collapsed} title={collapsed ? tr("Show search and filters") : tr("Hide search and filters")} onClick={() => setCollapsed(!collapsed)}>
          {collapsed ? '▸' : '▾'}{collapsed ? ` ${tr("Search and filters")}` : ''}
        </button>
        {!collapsed && (
          <>
        <input className="list-search" type="search" value={search} placeholder={tr("Search in this list…")} aria-label={tr("Search in this list…")} onChange={(e) => setSearch(e.target.value)} />
        <button type="button" className={showFilters ? 'secondary small active' : 'secondary small'} aria-pressed={showFilters} onClick={() => setShowFilters((v) => !v)}>{tr("Filters")}{activeFilters > 0 ? ` (${activeFilters})` : ''}</button>
        {activeFilters > 0 && <button type="button" className="link-button" onClick={() => (setFilters({}), setSearch(''))}>{tr("Clear filters")}</button>}
        <div className="grid-menu-anchor" ref={menuRef}>
          <button type="button" className="secondary small" aria-expanded={menu} onClick={() => setMenu((v) => !v)}>{tr("Columns")} ▾</button>
          {menu && (
            <div className="menu grid-columns-menu" role="menu">
              {ordered.map((c) => (
                <label key={c.key} className="grid-column-option">
                  <input type="checkbox" checked={!layout.hidden.includes(c.key)} onChange={() => toggleColumn(c.key)} /> {c.label}
                </label>
              ))}
              <div className="menu-group">
                <button type="button" className="link-button" onClick={() => setLayout((l) => ({ ...l, hidden: [] }))}>{tr("Show all columns")}</button>
                <button type="button" className="link-button" onClick={() => setLayout(defaults())}>{tr("Reset layout")}</button>
              </div>
            </div>
          )}
        </div>
        {exportName && <button type="button" className="secondary small" onClick={exportView}>{tr("Export view (.xlsx)")}</button>}
          </>
        )}
        <span className="muted grid-count">{tf("{shown} of {total} rows", { shown: shown.length, total: rows.length })}</span>
      </div>
      {!collapsed && <p className="field-hint grid-hint">{tr("Click a header to sort. Drag a header to move it, drag its edge to resize it; double-click the edge to reset the width.")}</p>}
      <TableWrap plain>
        <table className={fixed ? 'grid grid-fixed' : 'grid'} style={fixed ? { width: tableWidth, tableLayout: 'fixed' } : undefined}>
          <colgroup>{visible.map((c) => <col key={c.key} style={fixed ? { width: layout.widths[c.key] } : undefined} />)}</colgroup>
          <thead>
            <tr>
              {visible.map((c) => {
                const sorted = layout.sort?.key === c.key ? layout.sort.dir : 0;
                return (
                  <th key={c.key} ref={(el) => { headRefs.current[c.key] = el; }} className={[c.num ? 'num' : '', dragKey && dragKey !== c.key ? 'drop-target' : ''].join(' ').trim() || undefined}
                    aria-sort={sorted === 1 ? 'ascending' : sorted === -1 ? 'descending' : 'none'}
                    draggable onDragStart={(e) => { setDragKey(c.key); e.dataTransfer.effectAllowed = 'move'; }} onDragEnd={() => setDragKey(null)}
                    onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); drop(c.key); }}>
                    <button type="button" className="grid-sort" onClick={() => toggleSort(c.key)} title={tr("Sort")}>
                      {c.label}<span className="grid-sort-mark" aria-hidden>{sorted === 1 ? ' ▲' : sorted === -1 ? ' ▼' : ''}</span>
                    </button>
                    <span className="grid-resize" role="separator" aria-orientation="vertical" aria-label={tf("Resize {column}", { column: c.label })} draggable={false}
                      onDragStart={(e) => e.preventDefault()} onPointerDown={(e) => startResize(c.key, e)} onDoubleClick={() => autoFit(c.key)} />
                  </th>
                );
              })}
            </tr>
            {showFilters && !collapsed && (
              <tr className="grid-filter-row">
                {visible.map((c) => (
                  <th key={c.key} className={c.num ? 'num' : undefined}>
                    {c.filter === 'select' ? (
                      <select aria-label={tf("Filter {column}", { column: c.label })} value={filters[c.key] ?? ''} onChange={(e) => setFilters((f) => ({ ...f, [c.key]: e.target.value }))}>
                        <option value="">{tr("All")}</option>
                        {options(c).map((o) => <option key={o || 'empty'} value={o || '\u0000'}>{o || tr("(empty)")}</option>)}
                      </select>
                    ) : (
                      <input type="search" aria-label={tf("Filter {column}", { column: c.label })} placeholder={c.num ? '> 100, 10-50' : tr("Contains…")} value={filters[c.key] ?? ''}
                        onChange={(e) => setFilters((f) => ({ ...f, [c.key]: e.target.value }))} />
                    )}
                  </th>
                ))}
              </tr>
            )}
          </thead>
          <tbody>
            {shown.map((r) => (
              <tr key={rowKey(r)}>
                {visible.map((c) => {
                  const v = c.value(r);
                  return <td key={c.key} className={[c.num ? 'num' : '', c.mono ? 'mono' : ''].join(' ').trim() || undefined} title={fixed && typeof v === 'string' ? v : undefined}>{c.render ? c.render(r) : (v ?? '—')}</td>;
                })}
              </tr>
            ))}
            {shown.length === 0 && <tr><td colSpan={visible.length} className="muted">{tr("No rows match the filters.")}</td></tr>}
          </tbody>
        </table>
      </TableWrap>
    </div>
  );
}
