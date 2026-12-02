/**
 * Demo financials. Adds licence-fee lines to the existing Agera Demo plans and, with --tenant-domain, approved demo
 * plans for 2025 and the current year (revenue, cost of goods, operating costs, licence fees; actuals for past
 * quarters) for each client of that organisation. Demo plans are named "[DEMO] …" and carry
 * metadata.source = 'agera-demo-financials'; --remove deletes exactly those plans again. It then builds the books behind the
 * figures (see simulateLedger) for Agera Demo, Agera Demo Vanguard and that organisation. Fixed ids: rerunning adds nothing.
 *
 * Usage: node dist/seed/demo-financials.js [--tenant-domain <domain>] [--remove]   (via ./deploy.sh seed-demo-financials)
 */
import { createHash } from 'node:crypto';
import pg from 'pg';

/** Same id scheme as demo-extend (not imported: importing that file runs its seed). */
function demoUuid(key: string): string {
  const hash = createHash('sha1').update(`agera-demo:${key}`).digest();
  hash[6] = (hash[6] & 0x0f) | 0x50;
  hash[8] = (hash[8] & 0x3f) | 0x80;
  const hex = hash.subarray(0, 16).toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

const SOURCE = 'agera-demo-financials';
const id = (key: string) => demoUuid(`financials:${key}`);
const env = (name: string, fallback?: string) => {
  const v = process.env[name] ?? fallback;
  if (!v) throw new Error(`${name} is not set`);
  return v;
};
/** Deterministic 0..1 from a key, so every run produces the same amounts. */
const unit = (key: string) => parseInt(demoUuid(key).replace(/-/g, '').slice(0, 8), 16) / 0xffffffff;
const money = (v: number) => v.toFixed(2);

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const domain = args.includes('--tenant-domain') ? args[args.indexOf('--tenant-domain') + 1] : undefined;
  const remove = args.includes('--remove');
  const db = new pg.Client({
    host: env('DB_HOST'), port: Number(process.env.DB_PORT ?? 5432), database: env('DB_NAME', process.env.POSTGRES_DB),
    user: env('SEED_DB_USER', process.env.POSTGRES_USER), password: env('SEED_DB_PASSWORD', process.env.POSTGRES_PASSWORD),
  });
  await db.connect();
  let added = 0;
  const insert = async (table: string, row: Record<string, unknown>) => {
    const cols = Object.keys(row);
    const r = await db.query(`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')}) ON CONFLICT (id) DO NOTHING`, cols.map((c) => row[c]));
    added += r.rowCount ?? 0;
  };
  try {
    const tenant = domain ? (await db.query<{ id: string; name: string }>('SELECT id, name FROM tenants WHERE domain = $1', [domain])).rows[0] : undefined;
    if (domain && !tenant) throw new Error(`no organisation with domain ${domain}`);
    if (remove) {
      if (!tenant) throw new Error('--remove needs --tenant-domain');
      const models = `SELECT id FROM financial_models WHERE tenant_id = $1 AND metadata->>'source' = '${SOURCE}'`;
      const lines = await db.query(`DELETE FROM financial_line_items WHERE tenant_id = $1 AND model_id IN (${models})`, [tenant.id]);
      const plans = await db.query(`DELETE FROM financial_models WHERE tenant_id = $1 AND metadata->>'source' = '${SOURCE}'`, [tenant.id]);
      console.log(`demo-financials: removed ${plans.rowCount} demo plans and ${lines.rowCount} lines from ${tenant.name}`);
      return;
    }

    // Licence fees (3% of revenue) on the existing Agera Demo plans, which only have revenue, cost of goods and operating costs.
    const demoRevenue = await db.query<{ id: string; tenant_id: string; model_id: string; period_code: string; projected_amount: string; actual_amount: string | null }>(
      `SELECT l.id, l.tenant_id, l.model_id, l.period_code, l.projected_amount, l.actual_amount FROM financial_line_items l
         JOIN financial_models m ON m.id = l.model_id WHERE m.metadata->>'source' = 'agera-demo' AND l.category = 'revenue'`,
    );
    for (const l of demoRevenue.rows) {
      const projected = Number(l.projected_amount) * 0.03;
      await insert('financial_line_items', {
        id: id(`licence:${l.id}`), tenant_id: l.tenant_id, model_id: l.model_id, category: 'license_fee', subcategory: 'Licentievergoeding',
        period_code: l.period_code, projected_amount: money(projected),
        actual_amount: l.actual_amount === null ? null : money(Number(l.actual_amount) * 0.03 * (0.95 + unit(`lic:${l.id}`) * 0.1)), currency: 'EUR',
      });
    }

    if (tenant) {
      const clients = (await db.query<{ id: string; name: string }>(
        "SELECT id, name FROM clients WHERE tenant_id = $1 AND status = 'active' AND entity_category IN ('client', 'vendor_client') ORDER BY name LIMIT 8", [tenant.id],
      )).rows;
      const now = new Date();
      const year = now.getUTCFullYear();
      const currentQ = Math.floor(now.getUTCMonth() / 3) + 1;
      const season = [0.9, 1.0, 0.95, 1.15];
      const mix: [category: string, sub: string, share: number][] = [
        ['revenue', 'Contractomzet', 1], ['cogs', 'Inkoop en uitvoering', 0.58], ['opex', 'Personeel en promotie', 0.14], ['license_fee', 'Licentievergoeding', 0.03],
      ];
      for (const c of clients) {
        const annual = Math.round((120_000 + unit(`annual:${c.id}`) * 480_000) / 1000) * 1000;
        for (const fy of [year - 3, year - 2, year - 1, year]) {
          const mid = id(`plan:${tenant.id}:${c.id}:${fy}`);
          await insert('financial_models', {
            id: mid, tenant_id: tenant.id, model_name: `[DEMO] ${c.name} – Joint Business Plan ${fy}`.slice(0, 100), fiscal_year: fy, status: 'approved',
            metadata: JSON.stringify({ source: SOURCE, clientId: c.id, companyName: c.name }),
          });
          for (let q = 1; q <= 4; q++) {
            const revenue = (annual * 1.08 ** (fy - (year - 1)) * season[q - 1]) / 4;
            const past = fy < year || q < currentQ;
            for (const [category, subcategory, share] of mix) {
              const projected = revenue * share;
              const actual = past ? projected * (0.88 + unit(`actual:${mid}:${q}:${category}`) * 0.24) : null;
              await insert('financial_line_items', {
                id: id(`line:${mid}:${q}:${category}`), tenant_id: tenant.id, model_id: mid, category, subcategory, period_code: `${fy}-Q${q}`,
                projected_amount: money(projected), actual_amount: actual === null ? null : money(actual), currency: 'EUR',
              });
            }
          }
        }
      }
    }
    const ledgers = [
      ...(await db.query<{ id: string; name: string }>("SELECT id, name FROM tenants WHERE domain IN ('demo.agera.nl', 'vanguard-demo.agera.nl') ORDER BY name")).rows.map((x) => ({ t: x, enrich: true, generate: false })),
      ...(tenant ? [{ t: tenant, enrich: false, generate: true }] : []),
    ];
    for (const l of ledgers) {
      await db.query('BEGIN');
      try {
        // Seeded documents are already sent (locked); the lock trigger would refuse their lines.
        await db.query('SET LOCAL session_replication_role = replica');
        await simulateLedger(db, insert, l.t, l);
        await db.query('COMMIT');
      } catch (e) {
        await db.query('ROLLBACK');
        throw e;
      }
    }
    console.log(`demo-financials: ${added} rows added${tenant ? ` (Agera Demo and ${tenant.name})` : ' (Agera Demo)'}; 0 means everything was already there`);
  } finally {
    await db.end();
  }
}

const DAY = 86_400_000;
/** Four years of history: 1 January three years ago until today. */
const HISTORY_START = Date.UTC(new Date().getUTCFullYear() - 3, 0, 1);
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + Math.round(n) * DAY).toISOString().slice(0, 10);
const round2 = (v: number) => Math.round(v * 100) / 100;
const monthName = (ym: string) => new Date(`${ym}-15T00:00:00Z`).toLocaleString('nl-NL', { month: 'long', year: 'numeric', timeZone: 'UTC' });
type Insert = (table: string, row: Record<string, unknown>) => Promise<void>;
interface Booked { id: string; client_id: string; invoice_number: string; issue_date: string; due_date: string | null; amount: number; status: string }

/**
 * The books behind the figures: lines on invoices that only had a header amount (enrich), monthly invoices from the
 * [DEMO] plans (generate), credit notes from price corrections, credited RMAs and paid stock claims, refunds and
 * partial payments, and purchase invoices for cost of goods and operating costs. Deterministic ids: rerunning adds nothing.
 */
async function simulateLedger(db: pg.Client, insert: Insert, t: { id: string; name: string }, opts: { enrich: boolean; generate: boolean }): Promise<void> {
  const q = async <T extends pg.QueryResultRow>(sql: string, p: unknown[] = []) => (await db.query<T>(sql, p)).rows;
  const exists = async (table: string, rid: string) => ((await db.query(`SELECT 1 FROM ${table} WHERE id = $1`, [rid])).rowCount ?? 0) > 0;
  const u = (key: string) => unit(`${t.id}:${key}`);
  const between = (key: string, lo: number, hi: number) => lo + u(key) * (hi - lo);
  const today = new Date().toISOString().slice(0, 10);
  const minDate = (a: string, b: string) => (a < b ? a : b);
  const seq = new Map<string, number>();
  const nextNumber = async (series: 'INV' | 'CN', year: number) => {
    const key = `${series}:${year}`;
    if (!seq.has(key)) {
      const [s] = await q<{ last_value: number }>('SELECT last_value FROM invoice_sequences WHERE tenant_id = $1 AND series = $2 AND year = $3', [t.id, series, year]);
      const [m] = await q<{ n: number | null }>("SELECT max(substring(invoice_number from '([0-9]+)$')::int) AS n FROM invoices WHERE tenant_id = $1 AND invoice_number LIKE $2", [t.id, `${series}-${year}-%`]);
      seq.set(key, Math.max(s?.last_value ?? 0, m?.n ?? 0));
    }
    const n = seq.get(key)! + 1;
    seq.set(key, n);
    await db.query(
      `INSERT INTO invoice_sequences (tenant_id, series, year, last_value) VALUES ($1, $2, $3, $4)
       ON CONFLICT (tenant_id, series, year) DO UPDATE SET last_value = GREATEST(invoice_sequences.last_value, EXCLUDED.last_value)`, [t.id, series, year, n]);
    return `${series}-${year}-${String(n).padStart(4, '0')}`;
  };
  const positions = new Map<string, number>();
  const line = async (invoiceId: string, key: string, l: { source_type: string; source_id?: string | null; description: string; quantity?: number; unit_price: number; revenue_type: string; product_id?: string | null }) => {
    const qty = l.quantity ?? 1;
    const position = (positions.get(invoiceId) ?? 0) + 1;
    positions.set(invoiceId, position);
    await insert('invoice_lines', {
      id: id(`line:${invoiceId}:${key}`), tenant_id: t.id, invoice_id: invoiceId, position, source_type: l.source_type, source_id: l.source_id ?? null,
      description: l.description.slice(0, 200), quantity: qty.toFixed(2), unit_price: money(l.unit_price), line_total: money(round2(qty * l.unit_price)),
      vat_rate: '21.00', revenue_type: l.revenue_type, product_id: l.product_id ?? null,
    });
  };
  const pay = async (invoiceId: string, key: string, paidOn: string, amount: number, method: string, reference: string) =>
    insert('invoice_payments', { id: id(`pay:${invoiceId}:${key}`), tenant_id: t.id, invoice_id: invoiceId, paid_on: paidOn, amount: money(amount), method, reference });
  const agreements = new Map((await q<{ id: string; client_id: string; title: string }>(
    `SELECT DISTINCT ON (client_id) id, client_id, title FROM agreements WHERE tenant_id = $1
      ORDER BY client_id, (status = 'active') DESC, annual_value DESC NULLS LAST`, [t.id])).map((a) => [a.client_id, a]));
  const scope: string[] = [];

  // Monthly invoices per client from the [DEMO] plan targets: service fee, store visits, passed-on costs, licence fee.
  if (opts.generate) {
    const plan = await q<{ client_id: string; client_name: string; period_code: string; category: string; projected: string }>(
      `SELECT c.id AS client_id, c.name AS client_name, l.period_code, l.category, l.projected_amount AS projected
         FROM financial_models m JOIN financial_line_items l ON l.tenant_id = m.tenant_id AND l.model_id = m.id
         JOIN clients c ON c.tenant_id = m.tenant_id AND c.id::text = m.metadata->>'clientId'
        WHERE m.tenant_id = $1 AND m.metadata->>'source' = $2 AND l.category IN ('revenue', 'license_fee')`, [t.id, SOURCE]);
    const target = new Map<string, number>();
    for (const p of plan) target.set(`${p.client_id}|${p.period_code}|${p.category}`, Number(p.projected));
    const clients = [...new Map(plan.map((p) => [p.client_id, p.client_name])).entries()];
    for (const [clientId, clientName] of clients) {
      for (let d = new Date(HISTORY_START); ; d = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1))) {
        const ym = d.toISOString().slice(0, 7);
        const issue = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).toISOString().slice(0, 10);
        if (issue > today) break;
        const pc = `${ym.slice(0, 4)}-Q${Math.floor(d.getUTCMonth() / 3) + 1}`;
        const revenue = round2(((target.get(`${clientId}|${pc}|revenue`) ?? 0) / 3) * between(`rev:${clientId}:${ym}`, 0.9, 1.08));
        if (revenue <= 0) continue;
        const invId = id(`inv:${t.id}:${clientId}:${ym}`);
        scope.push(invId);
        if (await exists('invoices', invId)) continue;
        const licence = round2(((target.get(`${clientId}|${pc}|license_fee`) ?? revenue * 0.03) / 3) * between(`lic:${clientId}:${ym}`, 0.97, 1.03));
        const visits = Math.round(between(`visits:${clientId}:${ym}`, 8, 24));
        const visitPrice = round2((revenue * 0.3) / visits);
        const rebill = u(`rebill:${clientId}:${ym}`) < 0.35 ? round2(revenue * between(`rb:${clientId}:${ym}`, 0.02, 0.05)) : 0;
        const fee = round2(revenue - visits * visitPrice - rebill);
        const net = round2(fee + visits * visitPrice + rebill + licence);
        const due = addDays(issue, 30);
        const age = (Date.parse(today) - Date.parse(issue)) / DAY;
        const paidOn = addDays(issue, between(`paidon:${clientId}:${ym}`, 14, 55));
        const paid = paidOn <= today && u(`paid:${clientId}:${ym}`) < (age > 75 ? 0.97 : age > 40 ? 0.7 : 0.2);
        const total = round2(net * 1.21);
        await insert('invoices', {
          id: invId, tenant_id: t.id, client_id: clientId, invoice_number: await nextNumber('INV', Number(issue.slice(0, 4))),
          description: `Merchandising ${monthName(ym)} – ${clientName}`.slice(0, 255), issue_date: issue, due_date: due,
          amount_excl_vat: money(net), vat_amount: money(round2(net * 0.21)), vat_rate: '21.00', status: paid ? 'paid' : 'issued',
          paid_at: paid ? new Date(`${paidOn}T10:00:00Z`) : null, idms_status: 'FINAL_LOCKED', kind: 'invoice',
        });
        const a = agreements.get(clientId);
        await line(invId, 'fee', { source_type: a ? 'agreement' : 'manual', source_id: a?.id ?? null, description: `Maandvergoeding ${a?.title ?? 'merchandising'} – ${monthName(ym)}`, unit_price: fee, revenue_type: 'service' });
        await line(invId, 'visits', { source_type: 'manual', description: `Winkelbezoeken ${monthName(ym)}`, quantity: visits, unit_price: visitPrice, revenue_type: 'service' });
        if (rebill) await line(invId, 'rebill', { source_type: 'manual', description: 'Doorbelaste kosten: POS-materiaal en huurauto', unit_price: rebill, revenue_type: 'rebilled' });
        await line(invId, 'licence', { source_type: 'manual', description: `Licentievergoeding Agera ${monthName(ym)}`, unit_price: licence, revenue_type: 'licence' });
        if (paid) {
          const method = u(`dd:${clientId}`) < 0.4 ? 'direct_debit' : 'bank_transfer';
          if (u(`split:${clientId}:${ym}`) < 0.2) {
            const first = round2(total / 2);
            await pay(invId, '1', addDays(paidOn, -10), first, method, `Termijn 1`);
            await pay(invId, '2', paidOn, round2(total - first), method, `Termijn 2`);
          } else await pay(invId, '1', paidOn, total, method, 'Betaling');
        }
      }
    }
  }

  // Matching lines on invoices that only have a header amount: agreement fee, completed store visits, licence fee.
  if (opts.enrich) {
    const visitRows = await q<{ id: string; client_id: string; month: string; store: string; d: string }>(
      `SELECT v.id, s.client_id, to_char(v.visit_date, 'YYYY-MM') AS month, s.name AS store, to_char(v.visit_date, 'DD-MM-YYYY') AS d
         FROM merchandising_visits v JOIN stores s ON s.tenant_id = v.tenant_id AND s.id = v.store_id
        WHERE v.tenant_id = $1 AND v.status = 'COMPLETED' AND s.client_id IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM invoice_lines l WHERE l.tenant_id = v.tenant_id AND l.source_type = 'store_visit' AND l.source_id = v.id)
        ORDER BY v.visit_date`, [t.id]);
    const visits = new Map<string, typeof visitRows>();
    for (const v of visitRows) visits.set(`${v.client_id}|${v.month}`, [...(visits.get(`${v.client_id}|${v.month}`) ?? []), v]);
    const bare = await q<{ id: string; client_id: string; issue_date: string; amount: string; description: string | null }>(
      `SELECT i.id, i.client_id, to_char(i.issue_date, 'YYYY-MM-DD') AS issue_date, i.amount_excl_vat AS amount, i.description FROM invoices i
        WHERE i.tenant_id = $1 AND i.kind = 'invoice' AND i.amount_excl_vat > 0
          AND NOT EXISTS (SELECT 1 FROM invoice_lines l WHERE l.tenant_id = i.tenant_id AND l.invoice_id = i.id) ORDER BY i.issue_date`, [t.id]);
    for (const inv of bare) {
      const amount = Number(inv.amount);
      const ym = inv.issue_date.slice(0, 7);
      const prev = new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)) - 2, 1)).toISOString().slice(0, 7);
      const pool = visits.get(`${inv.client_id}|${prev}`)?.length ? visits.get(`${inv.client_id}|${prev}`)! : visits.get(`${inv.client_id}|${ym}`) ?? [];
      const licence = round2(amount * 0.03);
      const used = pool.splice(0, Math.min(4, pool.length));
      const visitPrice = round2(amount * 0.06);
      const manualVisits = used.length ? 0 : Math.round(between(`mv:${inv.id}`, 6, 16));
      const manualPrice = manualVisits ? round2((amount * 0.22) / manualVisits) : 0;
      const fee = round2(amount - licence - used.length * visitPrice - manualVisits * manualPrice);
      if (fee <= 0) {
        await line(inv.id, 'fee', { source_type: 'manual', description: inv.description ?? 'Merchandising', unit_price: amount, revenue_type: 'service' });
        continue;
      }
      const a = agreements.get(inv.client_id);
      await line(inv.id, 'fee', { source_type: a ? 'agreement' : 'manual', source_id: a?.id ?? null, description: `Maandvergoeding ${a?.title ?? 'merchandising'} – ${monthName(ym)}`, unit_price: fee, revenue_type: 'service' });
      for (const v of used) await line(inv.id, `visit:${v.id}`, { source_type: 'store_visit', source_id: v.id, description: `Winkelbezoek ${v.store} – ${v.d}`, unit_price: visitPrice, revenue_type: 'service' });
      if (manualVisits) await line(inv.id, 'visits', { source_type: 'manual', description: `Winkelbezoeken ${monthName(ym)}`, quantity: manualVisits, unit_price: manualPrice, revenue_type: 'service' });
      await line(inv.id, 'licence', { source_type: 'manual', description: `Licentievergoeding Agera ${monthName(ym)}`, unit_price: licence, revenue_type: 'licence' });
    }
  }

  const users = (await q<{ id: string }>('SELECT id FROM users WHERE tenant_id = $1 AND is_active ORDER BY created_at, id LIMIT 5', [t.id])).map((x) => x.id);
  const creditNote = async (orig: Pick<Booked, 'id' | 'client_id' | 'invoice_number' | 'status'>, key: string, date: string, reason: string, l: Parameters<typeof line>[2]) => {
    const cnId = id(`cn:${orig.id}:${key}`);
    if (await exists('invoices', cnId)) return;
    const net = round2((l.quantity ?? 1) * l.unit_price);
    const number = await nextNumber('CN', Number(date.slice(0, 4)));
    await insert('invoices', {
      id: cnId, tenant_id: t.id, client_id: orig.client_id, invoice_number: number, description: `Creditnota bij ${orig.invoice_number}: ${reason}`.slice(0, 255),
      issue_date: date, due_date: null, amount_excl_vat: money(net), vat_amount: money(round2(net * 0.21)), vat_rate: '21.00', status: 'issued',
      idms_status: 'FINAL_LOCKED', kind: 'credit_note', credited_invoice_id: orig.id, credit_reason: reason.slice(0, 255),
    });
    await line(cnId, key, l);
    if (orig.status === 'paid') await pay(orig.id, `refund:${key}`, minDate(addDays(date, 7), today), -round2(net * 1.21), 'bank_transfer', `Terugbetaling ${number}`);
  };

  if (opts.enrich) {
    // Four-year history: monthly invoices per client before its first existing invoice, growing ~7% a year towards it.
    const prefix = (await q<{ p: string | null }>("SELECT substring(min(invoice_number) from '^([A-Z]+)-') AS p FROM invoices WHERE tenant_id = $1 AND kind = 'invoice'", [t.id]))[0]?.p ?? 'INV';
    const first = await q<{ client_id: string; name: string; ym: string; amount: string }>(
      `SELECT DISTINCT ON (i.client_id) i.client_id, c.name, to_char(i.issue_date, 'YYYY-MM') AS ym, sum(i.amount_excl_vat) OVER (PARTITION BY i.client_id, date_trunc('month', i.issue_date)) AS amount
         FROM invoices i JOIN clients c ON c.tenant_id = i.tenant_id AND c.id = i.client_id
        WHERE i.tenant_id = $1 AND i.kind = 'invoice' AND i.status <> 'draft' AND i.id NOT IN (SELECT id FROM invoices WHERE tenant_id = $1 AND invoice_number LIKE $2)
        ORDER BY i.client_id, i.issue_date`, [t.id, `${prefix}-____-1____`]);
    let k = 0;
    for (const c of first) {
      for (let d = new Date(HISTORY_START); d.toISOString().slice(0, 7) < c.ym; d = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1))) {
        k++;
        const ym = d.toISOString().slice(0, 7);
        const yearsBack = (Date.parse(`${c.ym}-01`) - d.getTime()) / (365 * DAY);
        const revenue = round2((Number(c.amount) / 1.07 ** yearsBack) * between(`hrev:${c.client_id}:${ym}`, 0.95, 1.05));
        const invId = id(`hist:${t.id}:${c.client_id}:${ym}`);
        if (await exists('invoices', invId)) continue;
        const issue = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).toISOString().slice(0, 10);
        const licence = round2(revenue * 0.03);
        const visits = Math.round(between(`hv:${c.client_id}:${ym}`, 6, 16));
        const visitPrice = round2((revenue * 0.22) / visits);
        const fee = round2(revenue - licence - visits * visitPrice);
        const paidOn = addDays(issue, between(`hpo:${c.client_id}:${ym}`, 14, 55));
        const paid = u(`hpaid:${c.client_id}:${ym}`) < 0.985;
        const total = round2(revenue * 1.21);
        await insert('invoices', {
          id: invId, tenant_id: t.id, client_id: c.client_id, invoice_number: `${prefix}-${ym.slice(0, 4)}-${10000 + k}`,
          description: `Fee ${monthName(ym)} – ${c.name}`.slice(0, 255), issue_date: issue, due_date: addDays(issue, 30),
          amount_excl_vat: money(revenue), vat_amount: money(round2(revenue * 0.21)), vat_rate: '21.00', status: paid ? 'paid' : 'issued',
          paid_at: paid ? new Date(`${paidOn}T10:00:00Z`) : null, idms_status: 'FINAL_LOCKED', kind: 'invoice',
        });
        const a = agreements.get(c.client_id);
        await line(invId, 'fee', { source_type: a ? 'agreement' : 'manual', source_id: a?.id ?? null, description: `Maandvergoeding ${a?.title ?? 'merchandising'} – ${monthName(ym)}`, unit_price: fee, revenue_type: 'service' });
        await line(invId, 'visits', { source_type: 'manual', description: `Winkelbezoeken ${monthName(ym)}`, quantity: visits, unit_price: visitPrice, revenue_type: 'service' });
        await line(invId, 'licence', { source_type: 'manual', description: `Licentievergoeding Agera ${monthName(ym)}`, unit_price: licence, revenue_type: 'licence' });
        if (paid) await pay(invId, '1', paidOn, total, u(`dd:${c.client_id}`) < 0.4 ? 'direct_debit' : 'bank_transfer', 'Betaling');
      }
    }

    // Returns and stock claims in the earlier years (the demo only had recent ones); they become credit notes below.
    const stores = await q<{ id: string; client_id: string }>('SELECT id, client_id FROM stores WHERE tenant_id = $1 AND client_id IS NOT NULL ORDER BY id LIMIT 60', [t.id]);
    const products = await q<{ id: string; name: string; unit_price: string }>('SELECT id, name, unit_price FROM products WHERE tenant_id = $1 AND unit_price > 0 ORDER BY id LIMIT 60', [t.id]);
    if (stores.length && products.length && users.length) {
      const pick = <T,>(arr: T[], key: string) => arr[Math.floor(u(key) * arr.length) % arr.length];
      const lastYear = new Date().getUTCFullYear() - 1;
      for (let y = lastYear - 2; y <= lastYear; y++) {
        let n = 0;
        for (let qn = 1; qn <= 4; qn++) {
          for (let j = 0; j < 3; j++) {
            const key = `${y}:${qn}:${j}`;
            const store = pick(stores, `hst:${key}`);
            const product = pick(products, `hpr:${key}`);
            const opened = `${y}-${String((qn - 1) * 3 + 1 + (j % 3)).padStart(2, '0')}-${String(3 + Math.floor(u(`hday:${key}`) * 20)).padStart(2, '0')}`;
            const closed = addDays(opened, between(`hcl:${key}`, 10, 35));
            if (j < 2) {
              n++;
              await insert('rma_cases', {
                id: id(`hist-rma:${t.id}:${key}`), tenant_id: t.id, case_number: `RMA-${y}-${String(n).padStart(4, '0')}`, store_id: store.id, product_id: product.id,
                client_id: store.client_id, quantity: Math.round(between(`hq:${key}`, 2, 24)), reason: pick(['damaged', 'defective', 'expired', 'recall', 'wrong_delivery'], `hr:${key}`),
                status: 'credited', description: 'Retour via merchandiser, gecrediteerd na ontvangst', opened_by: pick(users, `hu:${key}`), closed_at: new Date(`${closed}T12:00:00Z`),
                created_at: new Date(`${opened}T09:00:00Z`), updated_at: new Date(`${closed}T12:00:00Z`), return_channel: 'merchandiser',
              });
            } else {
              const qty = Math.round(between(`hcq:${key}`, 6, 48));
              await insert('stock_protection_claims', {
                id: id(`hist-claim:${t.id}:${key}`), tenant_id: t.id, store_id: store.id, product_id: product.id, client_id: store.client_id,
                claim_type: pick(['price_protection', 'damaged', 'expired', 'shrinkage'], `hct:${key}`), quantity: qty,
                amount: money(round2(qty * Number(product.unit_price) * between(`hca:${key}`, 0.3, 1))), status: 'paid', description: 'Claim afgehandeld en uitbetaald',
                submitted_by: pick(users, `hsu:${key}`), decided_by: users[0], decided_at: new Date(`${closed}T12:00:00Z`),
                created_at: new Date(`${opened}T09:00:00Z`), updated_at: new Date(`${closed}T12:00:00Z`), return_channel: 'merchandiser',
              });
            }
          }
        }
      }
    }

    // A sent invoice is never cancelled: the old "cancelled" demo invoices become sent invoices with a full credit note.
    const cancelled = await q<{ id: string; client_id: string; invoice_number: string; issue_date: string; amount: string }>(
      "SELECT id, client_id, invoice_number, to_char(issue_date, 'YYYY-MM-DD') AS issue_date, amount_excl_vat AS amount FROM invoices WHERE tenant_id = $1 AND kind = 'invoice' AND status = 'cancelled'", [t.id]);
    for (const c of cancelled) {
      await creditNote({ id: c.id, client_id: c.client_id, invoice_number: c.invoice_number, status: 'issued' }, 'full', minDate(addDays(c.issue_date, 7), today), 'Factuur ingetrokken – volledig gecrediteerd',
        { source_type: 'credit', source_id: c.id, description: `Volledige creditering ${c.invoice_number}`, unit_price: Number(c.amount), revenue_type: 'service' });
      await db.query("UPDATE invoices SET status = 'credited', paid_at = NULL WHERE tenant_id = $1 AND id = $2", [t.id, c.id]);
    }
  }

  const booked = (await q<Booked>(
    `SELECT id, client_id, invoice_number, to_char(issue_date, 'YYYY-MM-DD') AS issue_date, to_char(due_date, 'YYYY-MM-DD') AS due_date, amount_excl_vat::float AS amount, status
       FROM invoices WHERE tenant_id = $1 AND kind = 'invoice' AND status IN ('issued', 'paid') AND amount_excl_vat > 0 ${opts.enrich ? '' : 'AND id = ANY($2)'}
      ORDER BY issue_date`, opts.enrich ? [t.id] : [t.id, scope]));

  // Credit notes: price corrections on ~4% of invoices, credited RMAs (returned quantity × price) and paid stock claims.
  for (const inv of booked) {
    if (u(`cn:${inv.id}`) >= 0.04 || addDays(inv.issue_date, 10) > today) continue;
    const pct = Math.round(between(`pct:${inv.id}`, 5, 15));
    const reason = u(`why:${inv.id}`) < 0.5 ? `Prijscorrectie ${pct}% (afspraak tarief)` : `Bezoeken niet uitgevoerd (${pct}%)`;
    await creditNote(inv, 'price', minDate(addDays(inv.issue_date, between(`cnd:${inv.id}`, 7, 40)), today), reason,
      { source_type: 'credit', source_id: inv.id, description: `${reason} – ${inv.invoice_number}`, unit_price: round2((inv.amount * pct) / 100), revenue_type: 'service' });
  }
  const lastInvoice = (clientId: string, before: string) => [...booked].reverse().find((b) => b.client_id === clientId && b.issue_date <= before);
  const returns = await q<{ id: string; kind: string; ref: string; client_id: string; date: string; quantity: number; amount: string | null; product_id: string | null; product: string | null; price: string | null }>(
    `SELECT r.id, 'rma_case' AS kind, r.case_number AS ref, COALESCE(r.client_id, s.client_id) AS client_id, to_char(r.closed_at, 'YYYY-MM-DD') AS date,
            r.quantity, NULL::numeric AS amount, p.id AS product_id, p.name AS product, p.unit_price AS price
       FROM rma_cases r JOIN stores s ON s.tenant_id = r.tenant_id AND s.id = r.store_id LEFT JOIN products p ON p.tenant_id = r.tenant_id AND p.id = r.product_id
      WHERE r.tenant_id = $1 AND r.status = 'credited'
     UNION ALL
     SELECT k.id, 'stock_claim', k.claim_type, COALESCE(k.client_id, s.client_id), to_char(COALESCE(k.decided_at, k.updated_at), 'YYYY-MM-DD'),
            k.quantity, k.amount, p.id, p.name, p.unit_price
       FROM stock_protection_claims k JOIN stores s ON s.tenant_id = k.tenant_id AND s.id = k.store_id LEFT JOIN products p ON p.tenant_id = k.tenant_id AND p.id = k.product_id
      WHERE k.tenant_id = $1 AND k.status = 'paid'`, [t.id]);
  for (const r of returns) {
    if (!r.client_id) continue;
    const orig = lastInvoice(r.client_id, r.date);
    if (!orig) continue;
    if ((await q('SELECT 1 FROM invoice_lines WHERE tenant_id = $1 AND source_type = $2 AND source_id = $3', [t.id, r.kind, r.id])).length) continue;
    const what = r.kind === 'rma_case' ? `Retour ${r.ref}` : `Claim ${r.ref.replace('_', ' ')}`;
    const price = r.amount !== null ? Number(r.amount) / r.quantity : Number(r.price ?? 12.5);
    const unitPrice = Math.min(round2(price), round2((orig.amount * 0.5) / r.quantity));
    if (unitPrice <= 0) continue;
    await creditNote(orig, `${r.kind}:${r.id}`, minDate(r.date, today), `${what}${r.product ? ` – ${r.product}` : ''}`, {
      source_type: r.kind, source_id: r.id, description: `${what}: ${r.quantity} × ${r.product ?? 'artikel'}`, quantity: r.quantity, unit_price: unitPrice,
      revenue_type: 'product', product_id: r.product_id,
    });
  }

  // Partial payments on part of the overdue invoices.
  for (const inv of booked) {
    if (inv.status !== 'issued' || !inv.due_date || inv.due_date >= today || u(`part:${inv.id}`) >= 0.35) continue;
    if ((await q('SELECT 1 FROM invoice_payments WHERE tenant_id = $1 AND invoice_id = $2', [t.id, inv.id])).length) continue;
    await pay(inv.id, 'part', minDate(addDays(inv.due_date, between(`pd:${inv.id}`, 0, 20)), today), round2(inv.amount * 1.21 * between(`pa:${inv.id}`, 0.3, 0.6)), 'bank_transfer', `Deelbetaling ${inv.invoice_number}`);
  }

  // Purchase invoices: per client per month cost of goods (field staff hire, POS material) and direct operating costs, plus overheads.
  const purchase = async (key: string, p: { supplier: string; date: string; category: 'cogs' | 'opex'; cost_type: string; description: string; client_id?: string | null; purchase_order_id?: string | null; amount: number; vat: number; number?: string }) => {
    const pid = id(`pi:${t.id}:${key}`);
    if (p.amount <= 0 || p.date > today) return;
    const paidOn = addDays(p.date, between(`pp:${key}`, 10, 30));
    const paid = paidOn <= today && u(`ppaid:${key}`) < 0.95;
    await insert('purchase_invoices', {
      id: pid, tenant_id: t.id, supplier_name: p.supplier, invoice_number: p.number ?? `${p.date.slice(0, 7).replace('-', '')}-${parseInt(pid.slice(0, 6), 16) % 90000 + 10000}`,
      invoice_date: p.date, due_date: addDays(p.date, 30), category: p.category, cost_type: p.cost_type, description: p.description, client_id: p.client_id ?? null,
      purchase_order_id: p.purchase_order_id ?? null, amount_excl_vat: money(round2(p.amount)), vat_amount: money(round2(p.amount * p.vat / 100)), vat_rate: money(p.vat),
      status: paid ? 'paid' : 'open', paid_on: paid ? paidOn : null,
    });
  };
  const months = new Map<string, number>();
  const perClient = new Map<string, { client: string; ym: string; amount: number }>();
  for (const b of booked) {
    const ym = b.issue_date.slice(0, 7);
    months.set(ym, (months.get(ym) ?? 0) + b.amount);
    const key = `${b.client_id}|${ym}`;
    perClient.set(key, { client: b.client_id, ym, amount: (perClient.get(key)?.amount ?? 0) + b.amount });
  }
  const hire = ['FieldForce Uitzendbureau B.V.', 'Merchpro Inhuur B.V.', 'RetailCrew Staffing B.V.'];
  for (const [key, c] of perClient) {
    const date = `${c.ym}-25`;
    const f = (k: string) => between(`${k}:${key}`, 0.92, 1.08);
    await purchase(`hire:${key}`, { supplier: hire[Math.floor(u(`sup:${c.client}`) * hire.length)], date, category: 'cogs', cost_type: 'subcontracting', description: `Inhuur merchandisers ${monthName(c.ym)}`, client_id: c.client, amount: c.amount * 0.44 * f('h'), vat: 21 });
    await purchase(`pos:${key}`, { supplier: 'Display & POS Groothandel B.V.', date: `${c.ym}-12`, category: 'cogs', cost_type: 'pos_material', description: `POS-materiaal en displays ${monthName(c.ym)}`, client_id: c.client, amount: c.amount * 0.13 * f('p'), vat: 21 });
    await purchase(`staff:${key}`, { supplier: 'Salarisadministratie (loonstrook)', date: `${c.ym}-28`, category: 'opex', cost_type: 'staff', description: `Accountteam ${monthName(c.ym)}`, client_id: c.client, amount: c.amount * 0.1 * f('s'), vat: 0, number: `LOON-${c.ym}-${parseInt(c.client.slice(0, 4), 16) % 900 + 100}` });
    await purchase(`car:${key}`, { supplier: 'Ayvens Lease Nederland B.V.', date: `${c.ym}-05`, category: 'opex', cost_type: 'vehicles', description: `Leaseauto's buitendienst ${monthName(c.ym)}`, client_id: c.client, amount: c.amount * 0.03 * f('c'), vat: 21 });
  }
  const avg = [...months.values()].reduce((s, v) => s + v, 0) / Math.max(1, months.size);
  for (const ym of [...months.keys()].sort()) {
    await purchase(`rent:${ym}`, { supplier: 'Vastgoed Utrecht B.V.', date: `${ym}-01`, category: 'opex', cost_type: 'housing', description: `Kantoorhuur ${monthName(ym)}`, amount: Math.round((avg * 0.03) / 50) * 50, vat: 21 });
    await purchase(`it:${ym}`, { supplier: 'Hetzner Online GmbH', date: `${ym}-03`, category: 'opex', cost_type: 'it', description: `Hosting en software ${monthName(ym)}`, amount: avg * 0.012 * between(`it:${ym}`, 0.95, 1.05), vat: 21 });
    await purchase(`mkt:${ym}`, { supplier: 'Studio Noord Communicatie', date: `${ym}-18`, category: 'opex', cost_type: 'marketing', description: `Marketing en beurzen ${monthName(ym)}`, amount: avg * 0.008 * between(`mk:${ym}`, 0.5, 1.6), vat: 21 });
  }
  // Matched purchase orders without a booked supplier invoice.
  const pos = await q<{ id: string; supplier_name: string; client_id: string | null; po_number: string; number: string | null; date: string; amount: string; category: string | null }>(
    `SELECT p.id, p.supplier_name, p.client_id, p.po_number, p.supplier_invoice_number AS number, to_char(COALESCE(p.supplier_invoice_date, p.matched_at::date), 'YYYY-MM-DD') AS date,
            p.supplier_invoice_amount AS amount, (SELECT category FROM purchase_order_lines l WHERE l.tenant_id = p.tenant_id AND l.purchase_order_id = p.id ORDER BY position LIMIT 1) AS category
       FROM purchase_orders p WHERE p.tenant_id = $1 AND p.status = 'matched' AND p.supplier_invoice_amount > 0
        AND NOT EXISTS (SELECT 1 FROM purchase_invoices pi WHERE pi.tenant_id = p.tenant_id AND pi.purchase_order_id = p.id)`, [t.id]);
  for (const p of pos) {
    await purchase(`po:${p.id}`, { supplier: p.supplier_name, date: p.date, category: 'cogs', cost_type: p.category ?? 'other', description: `Inkooporder ${p.po_number}`, client_id: p.client_id, purchase_order_id: p.id, amount: Number(p.amount) / 1.21, vat: 21, number: p.number ?? undefined });
  }
  // Plans that fit the books: per client a plan for each of the four years; targets close to what was booked, the
  // remaining quarters of this year from last year's figures plus growth.
  if (opts.enrich) {
    const books = new Map<string, number>();
    const add = (key: string, v: number) => books.set(key, (books.get(key) ?? 0) + v);
    for (const r of await q<{ client_id: string; ym: string; cat: string; v: string }>(
      `SELECT i.client_id, to_char(i.issue_date, 'YYYY-MM') AS ym, CASE WHEN l.revenue_type = 'licence' THEN 'license_fee' ELSE 'revenue' END AS cat,
              sum(CASE WHEN i.kind = 'credit_note' THEN -l.line_total ELSE l.line_total END) AS v
         FROM invoices i JOIN invoice_lines l ON l.tenant_id = i.tenant_id AND l.invoice_id = i.id
        WHERE i.tenant_id = $1 AND i.status IN ('issued', 'paid', 'credited') GROUP BY 1, 2, 3
       UNION ALL
       SELECT client_id, to_char(invoice_date, 'YYYY-MM'), category, sum(amount_excl_vat) FROM purchase_invoices WHERE tenant_id = $1 AND client_id IS NOT NULL GROUP BY 1, 2, 3`, [t.id])) add(`${r.client_id}|${r.ym}|${r.cat}`, Number(r.v));
    const months = (period: string): string[] => {
      const y = period.slice(0, 4);
      const m = /Q([1-4])$/.exec(period);
      if (m) return [0, 1, 2].map((i) => `${y}-${String((Number(m[1]) - 1) * 3 + 1 + i).padStart(2, '0')}`);
      if (/^\d{4}-\d{2}$/.test(period)) return [period];
      return Array.from({ length: 12 }, (_, i) => `${y}-${String(i + 1).padStart(2, '0')}`);
    };
    const thisMonth = today.slice(0, 7);
    const booked4 = (clientId: string, period: string, cat: string) => months(period).reduce((sum, ym) => sum + (books.get(`${clientId}|${ym}|${cat}`) ?? 0), 0);
    const targetFor = (clientId: string, period: string, cat: string, key: string): number => {
      const ms = months(period);
      const done = ms.filter((ym) => ym < thisMonth).length;
      if (done === ms.length) return round2(booked4(clientId, period, cat) * between(`tg:${key}`, 0.94, 1.08));
      const lastYear = `${Number(period.slice(0, 4)) - 1}${period.slice(4)}`;
      return round2(booked4(clientId, lastYear, cat) * 1.06 * between(`tg:${key}`, 0.97, 1.05));
    };
    const plans = await q<{ id: string; client_id: string; name: string; fiscal_year: number }>(
      `SELECT m.id, c.id AS client_id, c.name, m.fiscal_year FROM financial_models m JOIN clients c ON c.tenant_id = m.tenant_id AND c.id::text = m.metadata->>'clientId'
        WHERE m.tenant_id = $1 AND m.status = 'approved' AND m.metadata->>'source' IN ('agera-demo', $2)`, [t.id, SOURCE]);
    for (const pl of plans) {
      for (const l of await q<{ id: string; period_code: string; category: string }>('SELECT id, period_code, category FROM financial_line_items WHERE tenant_id = $1 AND model_id = $2', [t.id, pl.id])) {
        if (!['revenue', 'license_fee', 'cogs', 'opex'].includes(l.category)) continue;
        await db.query('UPDATE financial_line_items SET projected_amount = $3 WHERE tenant_id = $1 AND id = $2', [t.id, l.id, money(targetFor(pl.client_id, l.period_code, l.category, l.id))]);
      }
    }
    const firstYear = new Date(HISTORY_START).getUTCFullYear();
    for (const c of [...new Map(plans.map((pl) => [pl.client_id, pl.name])).entries()]) {
      for (let fy = firstYear; fy <= new Date().getUTCFullYear(); fy++) {
        if (plans.some((pl) => pl.client_id === c[0] && pl.fiscal_year === fy)) continue;
        const mid = id(`hist-plan:${t.id}:${c[0]}:${fy}`);
        await insert('financial_models', {
          id: mid, tenant_id: t.id, model_name: `${c[1]} – Joint Business Plan ${fy}`.slice(0, 100), fiscal_year: fy, status: 'approved',
          metadata: JSON.stringify({ source: SOURCE, clientId: c[0], companyName: c[1] }),
        });
        for (let qn = 1; qn <= 4; qn++) {
          for (const [category, subcategory] of [['revenue', 'Contractomzet'], ['cogs', 'Inkoop en uitvoering'], ['opex', 'Personeel en promotie'], ['license_fee', 'Licentievergoeding']]) {
            const lid = id(`hist-line:${mid}:${qn}:${category}`);
            await insert('financial_line_items', {
              id: lid, tenant_id: t.id, model_id: mid, category, subcategory, period_code: `${fy}-Q${qn}`,
              projected_amount: money(targetFor(c[0], `${fy}-Q${qn}`, category, lid)), actual_amount: null, currency: 'EUR',
            });
          }
        }
      }
    }
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
