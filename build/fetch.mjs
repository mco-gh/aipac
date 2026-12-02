// Builds data/members.json from public FEC bulk data.
//
//   node build/fetch.mjs            download (or reuse cached) files and rebuild
//   node build/fetch.mjs --fresh    ignore the cache and download everything again
//
// Sources:
//   • FEC "Contributions from committees to candidates & independent expenditures"
//     (pas2), one file per two-year cycle. It holds both direct contributions
//     (transaction type 24K, 24Z in-kind) and independent expenditures for (24E)
//     or against (24A) a candidate. https://www.fec.gov/data/browse-data/?tab=bulk-data
//   • unitedstates/congress-legislators, for current members and their FEC
//     candidate ids. https://github.com/unitedstates/congress-legislators
//
// Needs Node 20+ and the `unzip` command. No API key.

import { createReadStream, existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CACHE = join(ROOT, 'build', '.cache');
const OUT = join(ROOT, 'data', 'members.json');
const config = JSON.parse(await readFile(join(ROOT, 'build', 'config.json'), 'utf8'));
const fresh = process.argv.includes('--fresh');

const LEGISLATORS = 'https://unitedstates.github.io/congress-legislators/legislators-current.json';
const pas2Url = (cycle) => `https://www.fec.gov/files/bulk-downloads/${cycle}/pas2${String(cycle).slice(2)}.zip`;

// pas2 columns, in order (see the FEC's data description for this file).
const COLS = ['CMTE_ID', 'AMNDT_IND', 'RPT_TP', 'TRANSACTION_PGI', 'IMAGE_NUM', 'TRANSACTION_TP', 'ENTITY_TP',
  'NAME', 'CITY', 'STATE', 'ZIP_CODE', 'EMPLOYER', 'OCCUPATION', 'TRANSACTION_DT', 'TRANSACTION_AMT',
  'OTHER_ID', 'CAND_ID', 'TRAN_ID', 'FILE_NUM', 'MEMO_CD', 'MEMO_TEXT', 'SUB_ID'];
const col = Object.fromEntries(COLS.map((c, i) => [c, i]));

// What each transaction type means for a candidate.
const KIND = { '24K': 'direct', '24Z': 'direct', '24E': 'support', '24A': 'oppose' };

async function download(url, file) {
  if (!fresh && existsSync(file)) return file;
  console.log(`  downloading ${url}`);
  const res = await fetch(url, { headers: { 'user-agent': 'aipac-money-in-congress (static site build)' } });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  await writeFile(file, Buffer.from(await res.arrayBuffer()));
  return file;
}

// Stream the one .txt inside a pas2 zip, keeping only our committees' rows.
function readPas2(zip, committeeIds) {
  return new Promise((resolve, reject) => {
    const rows = [];
    const unzip = spawn('unzip', ['-p', zip]);
    unzip.on('error', reject);
    const lines = createInterface({ input: unzip.stdout, crlfDelay: Infinity });
    lines.on('line', (line) => {
      const id = line.slice(0, 9);
      if (committeeIds.has(id)) rows.push(line.split('|'));
    });
    lines.on('close', () => resolve(rows));
    unzip.on('close', (code) => { if (code) reject(new Error(`unzip ${zip} exited ${code}`)); });
  });
}

// "MMDDYYYY" → "YYYY-MM-DD". Super PAC rows often have no date; their image
// number starts with the date the report was filed, so use that instead.
function dateOf(r) {
  const d = r[col.TRANSACTION_DT];
  if (/^\d{8}$/.test(d)) return { date: `${d.slice(4)}-${d.slice(0, 2)}-${d.slice(2, 4)}`, filed: false };
  const img = r[col.IMAGE_NUM];
  if (/^20\d{6}/.test(img)) return { date: `${img.slice(0, 4)}-${img.slice(4, 6)}-${img.slice(6, 8)}`, filed: true };
  return { date: null, filed: false };
}

const titleCase = (s) => s.toLowerCase().replace(/\b([a-z])/g, (m) => m.toUpperCase())
  .replace(/\b(Llc|Inc|Pac|Ii|Iii|Iv|Usa)\b/g, (m) => m.toUpperCase())
  .replace(/\bMc([a-z])/g, (_, c) => `Mc${c.toUpperCase()}`);

await mkdir(CACHE, { recursive: true });

console.log('Legislators');
const legislators = JSON.parse(await readFile(await download(LEGISLATORS, join(CACHE, 'legislators-current.json')), 'utf8'));
const members = legislators.map((l) => {
  const t = l.terms.at(-1);
  return {
    id: l.id.bioguide,
    name: l.name.official_full ?? `${l.name.first} ${l.name.last}`,
    last: l.name.last,
    chamber: t.type === 'sen' ? 'Senate' : 'House',
    party: t.party,
    state: t.state,
    district: t.type === 'rep' ? t.district : null,
    fec: l.id.fec ?? [],
    totals: {},   // cycle → { direct, support, oppose }
    items: [],
  };
});
const byCand = new Map();
for (const m of members) for (const f of m.fec) byCand.set(f, m);

const committeeIds = new Set(config.committees.map((c) => c.id));
const keyOf = Object.fromEntries(config.committees.map((c) => [c.id, c.key]));
const committeeTotals = {};   // cycle → key → kind → { all, members }
let skippedMemo = 0, skippedEarmark = 0;

for (const cycle of config.cycles) {
  console.log(`Cycle ${cycle}`);
  const zip = await download(pas2Url(cycle), join(CACHE, `pas2-${cycle}.zip`));
  const rows = await readPas2(zip, committeeIds);
  console.log(`  ${rows.length} rows from our committees`);
  committeeTotals[cycle] = {};

  for (const r of rows) {
    const kind = KIND[r[col.TRANSACTION_TP]];
    if (!kind) continue;
    // Memo entries (MEMO_CD "X") explain other entries; counting them would double up.
    if (r[col.MEMO_CD] === 'X') { skippedMemo++; continue; }
    // Earmarks: individual donors' money the PAC passed along ("EARMARK OF <donor>"),
    // mostly voids and refunds in this file. They aren't the PAC's own gifts and are
    // handled separately (phase 2), so leave them out here, and never keep donor names.
    if (/EARMARK/i.test(r[col.MEMO_TEXT])) { skippedEarmark++; continue; }
    const amount = Number(r[col.TRANSACTION_AMT]);
    const key = keyOf[r[col.CMTE_ID]];
    const ct = ((committeeTotals[cycle][key] ??= {})[kind] ??= { all: 0, members: 0 });
    ct.all += amount;

    const m = byCand.get(r[col.CAND_ID]);
    if (!m) continue;
    if (!amount) continue;   // zero-dollar lines (e.g. a corrected entry) add nothing
    ct.members += amount;
    const t = (m.totals[cycle] ??= { direct: 0, support: 0, oppose: 0 });
    t[kind] += amount;
    const { date, filed } = dateOf(r);
    m.items.push({
      cycle, kind, by: key, amount, date,
      ...(filed && { filed: true }),
      // Who got paid: the campaign for contributions, the vendor for super PAC ads.
      payee: titleCase(r[col.NAME]),
      election: r[col.TRANSACTION_PGI],   // e.g. P2026 = 2026 primary, G2024 = 2024 general
      image: r[col.IMAGE_NUM],
      file: r[col.FILE_NUM],
      cand: r[col.CAND_ID],
    });
  }
}

for (const m of members) {
  m.items.sort((a, b) => (b.date ?? '').localeCompare(a.date ?? '') || b.amount - a.amount);
  delete m.fec;
}
members.sort((a, b) => a.last.localeCompare(b.last) || a.name.localeCompare(b.name));

const out = {
  built: new Date().toISOString(),
  cycles: config.cycles,
  committees: config.committees,
  committeeTotals,
  members,
};
await writeFile(OUT, JSON.stringify(out));

const withMoney = members.filter((m) => Object.keys(m.totals).length).length;
console.log(`\n${members.length} members, ${withMoney} with AIPAC or UDP money; skipped ${skippedMemo} memo entries and ${skippedEarmark} earmark lines.`);
for (const cycle of config.cycles) {
  const c = committeeTotals[cycle];
  const fmt = (n) => `$${Math.round(n).toLocaleString('en-US')}`;
  console.log(`${cycle}: PAC direct ${fmt(c.pac?.direct?.all ?? 0)} (${fmt(c.pac?.direct?.members ?? 0)} to current members); ` +
    `UDP for ${fmt(c.udp?.support?.all ?? 0)}, against ${fmt(c.udp?.oppose?.all ?? 0)}`);
}
