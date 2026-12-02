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

const emptyTotals = () => ({ direct: 0, earmark: 0, support: 0, oppose: 0 });

const titleCase =(s) => s.toLowerCase().replace(/\b([a-z])/g, (m) => m.toUpperCase())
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
    const t = (m.totals[cycle] ??= emptyTotals());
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

// ───────── Earmarks (phase 2) ─────────
// AIPAC PAC acts as a conduit: donors give through it, earmarked for a candidate, and it
// forwards each gift. Every forward is a line-23 Schedule B entry in AIPAC PAC's own
// reports ("Earmark of <donor>"), naming the candidate it went to. The bulk files don't
// carry these lines, so read AIPAC PAC's raw electronic filings (.fec) instead, using
// the latest version of each report. Donor names are never kept: only totals per member
// per report.
const pac = config.committees.find((c) => c.key === 'pac');
const earmarkStats = {};   // cycle → { lines, all, members, unmatched, ownLines, own }

async function fecApi(path) {
  const key = process.env.FEC_API_KEY ?? 'DEMO_KEY';
  const res = await fetch(`https://api.open.fec.gov/v1${path}${path.includes('?') ? '&' : '?'}api_key=${key}`);
  if (!res.ok) throw new Error(`FEC API ${path}: HTTP ${res.status}`);
  return res.json();
}

// Report filings: one call, cached for the day so reruns don't spend the API's rate limit.
const filingsFile = join(CACHE, `filings-${pac.id}.json`);
let filings;
const today = new Date().toISOString().slice(0, 10);
try {
  const cached = JSON.parse(await readFile(filingsFile, 'utf8'));
  if (!fresh && cached.day === today) filings = cached.filings;
} catch {}
if (!filings) {
  console.log('AIPAC PAC report list');
  filings = [];
  for (let page = 1; ; page++) {
    const d = await fecApi(`/filings/?committee_id=${pac.id}&form_type=F3X&per_page=100&page=${page}&sort=-receipt_date`);
    filings.push(...d.results.map((f) => ({
      file: f.file_number, report: f.report_type, cycle: f.cycle, mostRecent: f.most_recent,
      start: f.coverage_start_date?.slice(0, 10), end: f.coverage_end_date?.slice(0, 10), url: f.fec_url,
    })));
    if (page >= d.pagination.pages) break;
  }
  await writeFile(filingsFile, JSON.stringify({ day: today, filings }));
}
const reports = filings.filter((f) => f.mostRecent && config.cycles.includes(f.cycle) && f.url);

// Candidate committee → candidate, for the rare line with no candidate id.
const cmteCand = new Map();
for (const cycle of config.cycles) {
  const zip = await download(`https://www.fec.gov/files/bulk-downloads/${cycle}/ccl${String(cycle).slice(2)}.zip`, join(CACHE, `ccl-${cycle}.zip`));
  const text = await new Promise((resolve, reject) => {
    const p = spawn('unzip', ['-p', zip]); let s = '';
    p.stdout.on('data', (b) => { s += b; }); p.on('close', () => resolve(s)); p.on('error', reject);
  });
  for (const line of text.split('\n')) {
    const [cand, , , cmte] = line.split('|');
    if (cand && cmte) cmteCand.set(cmte, cand);
  }
}

// SB23 field positions (FEC electronic format 8.x).
const SB = { tranId: 2, election: 17, date: 19, amount: 20, purpose: 22, benCmte: 24, benCmteName: 25, benCand: 26, memoCode: 41, memoText: 42 };

console.log(`Earmarks: ${reports.length} AIPAC PAC reports`);
for (const f of reports) {
  // A filing number's contents never change, so a cached copy is always good.
  const file = await download(f.url, join(CACHE, `fec-${f.file}.fec`));
  const text = await readFile(file, 'latin1');
  const st = (earmarkStats[f.cycle] ??= { lines: 0, all: 0, members: 0, unmatched: 0, ownLines: 0, own: 0 });
  const perMember = new Map();   // member → { amount, gifts, cand }
  for (const line of text.split(/\r?\n/)) {
    if (!line.startsWith('SB23')) continue;
    const r = line.split('\x1c');
    if (r[SB.memoCode] === 'X') continue;
    const amount = Number(r[SB.amount]);
    if (!Number.isFinite(amount)) throw new Error(`${f.file}: bad amount in ${r[SB.tranId]}`);
    if (!/earmark/i.test(`${r[SB.purpose]} ${r[SB.memoText]}`)) { st.ownLines++; st.own += amount; continue; }
    st.lines++; st.all += amount;
    const cand = r[SB.benCand] || cmteCand.get(r[SB.benCmte]);
    const m = byCand.get(cand);
    if (!m) { if (!cand) st.unmatched++; continue; }
    st.members += amount;
    const pm = perMember.get(m) ?? { amount: 0, gifts: 0, cand, cmte: r[SB.benCmte], payee: r[SB.benCmteName] };
    pm.amount += amount;
    if (amount > 0) pm.gifts++;
    perMember.set(m, pm);
  }
  for (const [m, pm] of perMember) {
    if (!pm.amount) continue;
    (m.totals[f.cycle] ??= emptyTotals()).earmark += pm.amount;
    m.items.push({
      cycle: f.cycle, kind: 'earmark', by: 'pac', amount: Math.round(pm.amount * 100) / 100,
      gifts: pm.gifts, date: f.end, report: f.report, start: f.start,
      payee: titleCase(pm.payee), file: String(f.file), cand: pm.cand, cmte: pm.cmte,
    });
  }
}
for (const cycle of config.cycles) {
  const s = earmarkStats[cycle];
  if (s) ((committeeTotals[cycle].pac ??= {}).earmark = { all: s.all, members: s.members });
}

for (const m of members) for (const t of Object.values(m.totals)) for (const k in t) t[k] = Math.round(t[k] * 100) / 100;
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
  const s = earmarkStats[cycle];
  if (s) console.log(`  earmarks: ${s.lines} lines, ${fmt(s.all)} (${fmt(s.members)} to current members, ${s.unmatched} with no candidate); ` +
    `PAC's own line-23 gifts in raw filings: ${s.ownLines} lines, ${fmt(s.own)}`);
}
