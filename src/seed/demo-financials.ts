/**
 * Demo financials. Adds licence-fee lines to the existing Agera Demo plans and, with --tenant-domain, approved demo
 * plans for 2025 and the current year (revenue, cost of goods, operating costs, licence fees; actuals for past
 * quarters) for each client of that organisation. Demo plans are named "[DEMO] …" and carry
 * metadata.source = 'agera-demo-financials'; --remove deletes exactly those again. Fixed ids: rerunning adds nothing.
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
        for (const fy of [year - 1, year]) {
          const mid = id(`plan:${tenant.id}:${c.id}:${fy}`);
          await insert('financial_models', {
            id: mid, tenant_id: tenant.id, model_name: `[DEMO] ${c.name} – Joint Business Plan ${fy}`.slice(0, 100), fiscal_year: fy, status: 'approved',
            metadata: JSON.stringify({ source: SOURCE, clientId: c.id, companyName: c.name }),
          });
          for (let q = 1; q <= 4; q++) {
            const revenue = (annual * (fy === year ? 1.08 : 1) * season[q - 1]) / 4;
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
    console.log(`demo-financials: ${added} rows added${tenant ? ` (Agera Demo and ${tenant.name})` : ' (Agera Demo)'}; 0 means everything was already there`);
  } finally {
    await db.end();
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
