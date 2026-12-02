/**
 * Additive demo data for Agera Demo (HUR-08): extra NL and EU/UK associates (staff without a login), clients,
 * stores and third parties with contacts. Never deletes or updates anything and never touches any other
 * organisation; every row has a fixed id, so running it again adds nothing new.
 *
 * Usage: node dist/seed/demo-extend.js   (via ./deploy.sh seed-demo-extend)
 */
import { createHash } from 'node:crypto';
import pg from 'pg';

function env(name: string, fallback?: string): string {
  const v = process.env[name] ?? fallback;
  if (!v) throw new Error(`${name} is not set`);
  return v;
}

export function demoUuid(key: string): string {
  const hash = createHash('sha1').update(`agera-demo:${key}`).digest();
  hash[6] = (hash[6] & 0x0f) | 0x50;
  hash[8] = (hash[8] & 0x3f) | 0x80;
  const hex = hash.subarray(0, 16).toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Deterministic PRNG (mulberry32) so every run produces the same data set. */

const id = (key: string) => demoUuid(`extend:${key}`);

const NL_FIRST = ['Sanne', 'Bram', 'Julia', 'Lucas', 'Femke', 'Jesse', 'Lieke', 'Thijs', 'Anouk', 'Sem', 'Iris', 'Luuk', 'Eva', 'Niels', 'Fleur', 'Koen', 'Merel', 'Joris', 'Nina', 'Stijn'];
const NL_LAST = ['de Graaf', 'van Dijk', 'Bos', 'Vos', 'Hendriks', 'Dekker', 'van Leeuwen', 'Brouwer', 'de Wit', 'Dijkstra', 'Smits', 'de Haan', 'Kuipers', 'Verbeek', 'Jacobs', 'van den Berg', 'Meijer', 'Koster', 'Prins', 'Huisman'];
const EU: [country: string, first: string[], last: string[], cities: string[]][] = [
  ['BE', ['Lotte', 'Wout', 'Elise', 'Arne', 'Margaux'], ['Peeters', 'Janssens', 'Maes', 'Claes', 'Dubois'], ['Antwerpen', 'Gent', 'Brussel', 'Leuven', 'Brugge', 'Liège']],
  ['DE', ['Lena', 'Jonas', 'Mia', 'Felix', 'Hannah'], ['Müller', 'Schmidt', 'Weber', 'Wagner', 'Becker'], ['Düsseldorf', 'Köln', 'Hamburg', 'München', 'Berlin', 'Frankfurt am Main']],
  ['FR', ['Camille', 'Hugo', 'Chloé', 'Louis', 'Manon'], ['Martin', 'Bernard', 'Durand', 'Lefèvre', 'Moreau'], ['Lille', 'Paris', 'Lyon', 'Nantes', 'Bordeaux', 'Strasbourg']],
  ['GB', ['Olivia', 'Harry', 'Amelia', 'George', 'Isla'], ['Smith', 'Jones', 'Taylor', 'Brown', 'Evans'], ['London', 'Manchester', 'Birmingham', 'Leeds', 'Bristol', 'Glasgow']],
  ['ES', ['Lucía', 'Pablo', 'Sofía', 'Javier', 'Carmen'], ['García', 'Fernández', 'López', 'Martínez', 'Sánchez'], ['Madrid', 'Barcelona', 'Valencia', 'Sevilla', 'Bilbao', 'Málaga']],
];
const NL_CITIES = ['Amsterdam', 'Rotterdam', 'Utrecht', 'Den Haag', 'Eindhoven', 'Groningen', 'Tilburg', 'Almere', 'Breda', 'Nijmegen', 'Zwolle', 'Arnhem', 'Haarlem', 'Leiden', 'Maastricht'];
const STREETS = ['Hoofdstraat', 'Kerkstraat', 'Marktplein', 'Stationsweg', 'Dorpsstraat', 'Molenweg', 'Industrieweg', 'Parklaan'];
const TITLES = ['Field Marketing Lead (North)', 'Field Marketing Lead (East)', 'Field Marketing Lead (South)', 'Field Marketing Lead (West)', 'Field Marketing Lead (Midden)', 'Senior Marketing Consultant', 'Marketing Consultant', 'Field merchandiser'];
const NL_CLIENTS = ['Versmarkt Holland', 'De Buurtwinkel Groep', 'Noordzee Drogisterij', 'Polder Sport', 'Tulp Wonen', 'Delta Elektro', 'Kanaal Mode', 'Molen Bakkerij Ketens', 'Hollandse Hoeve Supermarkt'];
const EU_CLIENTS: [string, string][] = [
  ['BE', 'Brabo Retail'], ['BE', 'Ardennes Market'], ['BE', 'Flandria Home'], ['DE', 'Rheinland Handel'], ['DE', 'Nordlicht Drogerie'], ['DE', 'Alpen Sport'],
  ['FR', 'Maison Lumière'], ['FR', 'Marché du Nord'], ['FR', 'Atelier Provence'], ['GB', 'Thames Grocers'], ['GB', 'Pennine Outdoor'], ['GB', 'Highland Pharmacy'],
  ['ES', 'Mercado Sol'], ['ES', 'Costa Hogar'], ['ES', 'Iberia Deportes'], ['DE', 'Elbe Elektro'], ['FR', 'Bretagne Bio'], ['GB', 'Cotswold Living'], ['BE', 'Meuse Mode'], ['ES', 'Catalunya Moda'],
];
const THIRD: [category: string, names: string[]][] = [
  ['bank', ['Rabobank Zakelijk (demo)', 'ING Business (demo)', 'ABN AMRO Ondernemen (demo)', 'Triodos Bank (demo)', 'KBC Bank (demo)']],
  ['insurer', ['Achmea Zakelijk (demo)', 'Nationale-Nederlanden (demo)', 'Allianz Benelux (demo)']],
  ['doctor', ['Huisartsenpraktijk Centrum (demo)', 'Huisartsen De Linde (demo)', 'Gezondheidscentrum Oost (demo)', 'Huisartsenpraktijk Zuid (demo)', 'Praktijk Van Dam (demo)', 'Huisartsen Het Park (demo)']],
  ['hospital', ['Ziekenhuis Midden (demo)', 'Universitair Medisch Centrum Noord (demo)', 'Sint Anna Ziekenhuis (demo)', 'Rijnstate Locatie West (demo)', 'Isala Klinieken (demo)', 'Maxima Medisch Centrum (demo)']],
  ['emergency_112_191', ['Ambulancezorg Amsterdam (demo)', 'Ambulancezorg Rotterdam (demo)', 'Ambulance Utrecht (demo)', 'Ambulancezorg Brabant (demo)', 'Ambulance Groningen (demo)', 'Ambulance Gelderland (demo)']],
  ['fire_department', ['Brandweer Amsterdam-Amstelland (demo)', 'Brandweer Rotterdam-Rijnmond (demo)', 'Brandweer Utrecht (demo)']],
  ['partner', ['Brand Activation Partners (demo)', 'Retail Co-Promotion Fund (demo)', 'Benelux Shelf Sponsors (demo)']],
  ['police', ['Politie Eenheid Midden-Nederland (demo)', 'Politie Eenheid Rotterdam (demo)', 'Politie Eenheid Oost-Brabant (demo)']],
];
const OTHER = ['accountant', 'notary', 'lawyer', 'consultant', 'car_rental', 'catering', 'cleaning_supplier', 'packaging_supplier', 'taxi_company', 'telecom_domain_provider', 'office_supplier', 'apparel_supplier', 'landlord'];
const OTHER_NAME: Record<string, string> = {
  accountant: 'Accountants', notary: 'Notarissen', lawyer: 'Advocaten', consultant: 'Advies', car_rental: 'Autoverhuur', catering: 'Catering', cleaning_supplier: 'Schoonmaak',
  packaging_supplier: 'Verpakkingen', taxi_company: 'Taxi', telecom_domain_provider: 'Telecom', office_supplier: 'Kantoorartikelen', apparel_supplier: 'Bedrijfskleding', landlord: 'Vastgoed',
};

async function main(): Promise<void> {
  const db = new pg.Client({
    host: env('DB_HOST'),
    port: Number(process.env.DB_PORT ?? 5432),
    user: env('SEED_DB_USER', process.env.POSTGRES_USER),
    password: env('SEED_DB_PASSWORD', process.env.POSTGRES_PASSWORD),
    database: env('DB_NAME', process.env.POSTGRES_DB),
  });
  await db.connect();
  const t = demoUuid('tenant:symphony');
  let added = 0;
  const insert = async (table: string, row: Record<string, unknown>) => {
    const cols = Object.keys(row);
    const r = await db.query(`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')}) ON CONFLICT (id) DO NOTHING`, cols.map((c) => row[c]));
    added += r.rowCount ?? 0;
  };
  try {
    const [tenant] = (await db.query('SELECT id FROM tenants WHERE id = $1', [t])).rows;
    if (!tenant) throw new Error('Agera Demo does not exist; create it first with ./deploy.sh seed-demo');
    await db.query('BEGIN');
    await db.query('SELECT set_config($1, $2, true)', ['app.current_tenant', t]);
    const [admin] = (await db.query("SELECT id FROM users WHERE tenant_id = $1 AND email = 'iris.bakker@agera-demo.nl'", [t])).rows as { id: string }[];

    const people: { key: string; first: string; last: string; country: string; domain: string }[] = [];
    for (let i = 0; i < 20; i++) people.push({ key: `nl:${i}`, first: NL_FIRST[i], last: NL_LAST[(i * 7) % 20], country: 'NL', domain: 'agera-demo.nl' });
    for (let i = 0; i < 25; i++) {
      const [country, first, last] = EU[i % 5];
      people.push({ key: `eu:${i}`, first: first[Math.floor(i / 5)], last: last[(i * 3) % 5], country, domain: `agera-demo.${country === 'GB' ? 'co.uk' : country.toLowerCase()}` });
    }
    for (const [i, p] of people.entries()) {
      const uid = id(`user:${p.key}`);
      const email = `${p.first}.${p.last}`.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z.]/g, '') + `@${p.domain}`;
      await insert('users', { id: uid, tenant_id: t, keycloak_id: `nologin:${uid}`, email, first_name: p.first, last_name: p.last, realm_roles: ['FIELD_REPRESENTATIVE', 'user'], title: TITLES[i % TITLES.length], zone: p.country === 'NL' ? ['Noord', 'Oost', 'Zuid', 'West', 'Midden'][i % 5] : p.country, is_active: true });
    }

    const clients: { cid: string; country: string; name: string }[] = [
      ...NL_CLIENTS.map((name) => ({ cid: id(`client:${name}`), country: 'NL', name })),
      ...EU_CLIENTS.map(([country, name]) => ({ cid: id(`client:${name}`), country, name })),
    ];
    for (const [i, c] of clients.entries()) {
      const cities = c.country === 'NL' ? NL_CITIES : EU.find((e) => e[0] === c.country)![3];
      await insert('clients', {
        id: c.cid, tenant_id: t, name: c.name, legal_name: c.name, city: cities[i % cities.length], country: c.country, street: STREETS[i % STREETS.length], house_number: String(10 + i),
        status: 'active', entity_category: 'client', payment_terms: '30 days', credit_limit: 25000, credit_status: 'approved', sector: 'Retail', created_by: admin?.id ?? null,
      });
      await insert('contacts', { id: id(`contact:client:${i}`), tenant_id: t, client_id: c.cid, first_name: people[i % people.length].first, last_name: people[(i + 11) % people.length].last, email: `inkoop@${c.name.toLowerCase().replace(/[^a-z]/g, '')}.example`, role_title: 'Head of purchasing', is_primary: true });
    }
    const nlClients = clients.filter((c) => c.country === 'NL');
    const euClients = clients.filter((c) => c.country !== 'NL');
    for (let i = 0; i < 80; i++) {
      const c = nlClients[i % nlClients.length];
      const city = NL_CITIES[i % NL_CITIES.length];
      await insert('stores', { id: id(`store:nl:${i}`), tenant_id: t, store_code: `NLX-${String(i + 1).padStart(3, '0')}`, name: `${c.name} ${city} ${Math.floor(i / NL_CITIES.length) + 1}`, street: STREETS[i % STREETS.length], house_number: String(i + 1), city, country: 'NL', status: 'active', client_id: c.cid, region: ['Noord', 'Oost', 'Zuid', 'West', 'Midden'][i % 5] });
    }
    for (let i = 0; i < 80; i++) {
      const c = euClients[i % euClients.length];
      const cities = EU.find((e) => e[0] === c.country)![3];
      const city = cities[i % cities.length];
      await insert('stores', { id: id(`store:eu:${i}`), tenant_id: t, store_code: `${c.country}X-${String(i + 1).padStart(3, '0')}`, name: `${c.name} ${city}`, street: STREETS[i % STREETS.length], house_number: String(i + 1), city, country: c.country, status: 'active', client_id: c.cid, region: c.country });
    }

    let contactNo = 0;
    const third = async (category: string, name: string, contacts: number) => {
      const tid = id(`third:${name}`);
      await insert('clients', { id: tid, tenant_id: t, name, country: 'NL', status: 'active', entity_category: category, payment_terms: '30 days', credit_limit: 0, credit_status: 'approved', created_by: admin?.id ?? null });
      for (let k = 0; k < contacts; k++) {
        const p = people[contactNo % people.length];
        await insert('contacts', { id: id(`contact:third:${name}:${k}`), tenant_id: t, client_id: tid, first_name: p.first, last_name: NL_LAST[(contactNo * 3) % 20], email: `contact${contactNo}@${name.toLowerCase().replace(/[^a-z]/g, '').slice(0, 20)}.example`, role_title: 'Contact person', is_primary: k === 0 });
        contactNo++;
      }
    };
    for (const [category, names] of THIRD) for (const name of names) await third(category, name, 1);
    for (let i = 0; i < 25; i++) await third(OTHER[i % OTHER.length], `${OTHER_NAME[OTHER[i % OTHER.length]]} ${NL_CITIES[i % NL_CITIES.length]} (demo)`, 2);
    // V48: a few demo stores get a partner, so Client › Partner › Chain › Store shows in RetailPower.
    const partners = THIRD.find(([c]) => c === 'partner')![1].map((n) => id(`third:${n}`));
    for (let i = 0; i < 80; i += 10) {
      await db.query('UPDATE stores SET partner_id = $1 WHERE tenant_id = $2 AND id = $3 AND partner_id IS NULL', [partners[(i / 10) % partners.length], t, id(`store:nl:${i}`)]);
    }
    await db.query('COMMIT');
    console.log(`demo-extend: ${added} rows added to Agera Demo (0 means everything was already there)`);
  } catch (error) {
    await db.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    await db.end();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
