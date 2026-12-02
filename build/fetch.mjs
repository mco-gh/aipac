// Builds data/members.json from public FEC data.
//
//   node build/fetch.mjs            download (or reuse cached) files and rebuild
//   node build/fetch.mjs --fresh    ignore the cache and download everything again
//   node build/fetch.mjs --update   re-download what changes (members, the latest cycle's
//                                   bulk files); keep older cycles and past reports
//
// Sources:
//   • FEC "Contributions from committees to candidates & independent expenditures"
//     (pas2), one file per two-year cycle. It holds both direct contributions
//     (transaction type 24K, 24Z in-kind) and independent expenditures for (24E)
//     or against (24A) a candidate. https://www.fec.gov/data/browse-data/?tab=bulk-data
//   • AIPAC PAC's and United Democracy Project's own electronic reports (.fec), for
//     earmarks and for UDP's transfers to other committees.
//   • FEC "any transaction from one committee to another" (oth), PAC summaries (webk)
//     and committee–candidate linkages (ccl), for tracing money through other committees.
//   • unitedstates/congress-legislators, for current members and their FEC
//     candidate ids. https://github.com/unitedstates/congress-legislators
//
// Needs Node 20+ and the `unzip` command. The FEC API is used only to list each
// committee's reports (FEC_API_KEY, or the shared DEMO_KEY).

import { existsSync } from 'node:fs';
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
const update = process.argv.includes('--update');
const pac = config.committees.find((c) => c.key === 'pac');
const udp = config.committees.find((c) => c.key === 'udp');
const yy = (cycle) => String(cycle).slice(2);
const latest = Math.max(...config.cycles);

const LEGISLATORS = 'https://unitedstates.github.io/congress-legislators/legislators-current.json';
const bulkUrl = (cycle, name) => `https://www.fec.gov/files/bulk-downloads/${cycle}/${name}${yy(cycle)}.zip`;

// pas2 and oth share these columns, in order (see the FEC's data descriptions).
const COLS = ['CMTE_ID', 'AMNDT_IND', 'RPT_TP', 'TRANSACTION_PGI', 'IMAGE_NUM', 'TRANSACTION_TP', 'ENTITY_TP',
  'NAME', 'CITY', 'STATE', 'ZIP_CODE', 'EMPLOYER', 'OCCUPATION', 'TRANSACTION_DT', 'TRANSACTION_AMT',
  'OTHER_ID', 'CAND_ID', 'TRAN_ID', 'FILE_NUM', 'MEMO_CD', 'MEMO_TEXT', 'SUB_ID'];
const col = Object.fromEntries(COLS.map((c, i) => [c, i]));

// What each transaction type means for a candidate.
const KIND = { '24K': 'direct', '24Z': 'direct', '24E': 'support', '24A': 'oppose' };
// The same, for money attributed to UDP through another committee: a contribution or
// spending for a candidate both count as support.
const VIA_KIND = { '24K': 'supportVia', '24Z': 'supportVia', '24E': 'supportVia', '24A': 'opposeVia' };

// Through other committees, UDP's share must be at least this much of a committee's
// receipts before any of its spending is attributed to UDP.
const MIN_SHARE = 0.05;

// `changing`: a file that's replaced over time, so --update fetches it again.
async function download(url, file, changing = false) {
  if (!fresh && existsSync(file) && !(update && changing)) return file;
  console.log(`  downloading ${url}`);
  const res = await fetch(url, { headers: { 'user-agent': 'aipac-money-in-congress (static site build)' } });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  await writeFile(file, Buffer.from(await res.arrayBuffer()));
  return file;
}

// Stream the one .txt inside a bulk zip, keeping the split lines `keep` accepts.
function readBulk(zip, keep) {
  return new Promise((resolve, reject) => {
    const rows = [];
    const unzip = spawn('unzip', ['-p', zip]);
    unzip.on('error', reject);
    const lines = createInterface({ input: unzip.stdout, crlfDelay: Infinity });
    lines.on('line', (line) => {
      const r = keep(line);
      if (r) rows.push(r);
    });
    lines.on('close', () => resolve(rows));
    unzip.on('close', (code) => { if (code) reject(new Error(`unzip ${zip} exited ${code}`)); });
  });
}
const byFiler = (ids) => (line) => (ids.has(line.slice(0, 9)) ? line.split('|') : null);

// "MMDDYYYY" → "YYYY-MM-DD". Super PAC rows often have no date; their image
// number starts with the date the report was filed, so use that instead.
function dateOf(r) {
  const d = r[col.TRANSACTION_DT];
  if (/^\d{8}$/.test(d)) return { date: `${d.slice(4)}-${d.slice(0, 2)}-${d.slice(2, 4)}`, filed: false };
  const img = r[col.IMAGE_NUM];
  if (/^20\d{6}/.test(img)) return { date: `${img.slice(0, 4)}-${img.slice(4, 6)}-${img.slice(6, 8)}`, filed: true };
  return { date: null, filed: false };
}

const emptyTotals = () => ({ direct: 0, earmark: 0, support: 0, oppose: 0, supportVia: 0, opposeVia: 0 });
const round2 = (n) => Math.round(n * 100) / 100;
const normName = (s) => s.toUpperCase().replace(/\(.*?\)|D\/B\/A.*|AKA .*/g, '').replace(/[^A-Z0-9]+/g, ' ').trim();

const titleCase = (s) => s.toLowerCase().replace(/\b([a-z])/g, (m) => m.toUpperCase())
  .replace(/\b(Llc|Inc|Pac|Ii|Iii|Iv|Usa|Edw|Sd|Udp|Ecw|Acn|Vrg|Bwa|Dmp|Sp\d+)\b/g, (m) => m.toUpperCase())
  .replace(/\bAka\b/g, 'aka')
  .replace(/\bMc([a-z])/g, (_, c) => `Mc${c.toUpperCase()}`);

await mkdir(CACHE, { recursive: true });

// ───────── FEC reports (raw electronic filings) ─────────
async function fecApi(path) {
  const key = process.env.FEC_API_KEY || 'DEMO_KEY';
  const res = await fetch(`https://api.open.fec.gov/v1${path}${path.includes('?') ? '&' : '?'}api_key=${key}`);
  if (!res.ok) throw new Error(`FEC API ${path}: HTTP ${res.status}`);
  return res.json();
}

// A committee's regular (F3X) reports, latest version of each, in our cycles. The list
// comes from one API call, cached for the day so reruns don't spend the API's rate limit.
async function reportsFor(id, label) {
  const file = join(CACHE, `filings-${id}.json`);
  const today = new Date().toISOString().slice(0, 10);
  let filings;
  try {
    const cached = JSON.parse(await readFile(file, 'utf8'));
    if (!fresh && cached.day === today) filings = cached.filings;
  } catch {}
  if (!filings) {
    console.log(`${label} report list`);
    filings = [];
    for (let page = 1; ; page++) {
      const d = await fecApi(`/filings/?committee_id=${id}&form_type=F3X&per_page=100&page=${page}&sort=-receipt_date`);
      filings.push(...d.results.map((f) => ({
        file: f.file_number, report: f.report_type, cycle: f.cycle, mostRecent: f.most_recent,
        start: f.coverage_start_date?.slice(0, 10), end: f.coverage_end_date?.slice(0, 10), url: f.fec_url,
      })));
      if (page >= d.pagination.pages) break;
    }
    await writeFile(file, JSON.stringify({ day: today, filings }));
  }
  return filings.filter((f) => f.mostRecent && config.cycles.includes(f.cycle) && f.url);
}

// The lines of one report, split into fields. A filing number's contents never change,
// so a cached copy is always good.
async function reportLines(f) {
  const file = await download(f.url, join(CACHE, `fec-${f.file}.fec`));
  return (await readFile(file, 'latin1')).split(/\r?\n/).map((l) => l.split('\x1c'));
}

// Schedule A and B field positions (FEC electronic format 8.x).
const SA = { entity: 5, org: 6, date: 19, amount: 20, otherId: 24, memoCode: 41 };
const SB = { tranId: 2, entity: 5, org: 6, election: 17, date: 19, amount: 20, purpose: 22, benCmte: 24, benCmteName: 25, benCand: 26, memoCode: 41, memoText: 42 };

// ───────── Members ─────────
console.log('Legislators');
const legislators = JSON.parse(await readFile(await download(LEGISLATORS, join(CACHE, 'legislators-current.json'), true), 'utf8'));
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
    totals: {},   // cycle → emptyTotals()
    items: [],
  };
});
const byCand = new Map();
for (const m of members) for (const f of m.fec) byCand.set(f, m);

// Candidate committee → candidate.
const cmteCand = new Map();
for (const cycle of config.cycles) {
  const zip = await download(bulkUrl(cycle, 'ccl'), join(CACHE, `ccl-${cycle}.zip`), cycle === latest);
  for (const [cand, , , cmte] of await readBulk(zip, (l) => l.split('|'))) if (cand && cmte) cmteCand.set(cmte, cand);
}

// ───────── Through other committees (phase 3) ─────────
// UDP has given money to other PACs, which then spent in races themselves. For each
// cycle: take what UDP gave each committee from UDP's own reports (less refunds), follow
// what those committees passed on to further committees (from the bulk oth file, on the
// giver's side), and work out UDP's share of each committee's receipts. That share of
// the committee's spending for or against a member is attributed to UDP.
const passThrough = {};   // cycle → Map(id → { id, name, fromUdp, viaOthers, receipts, share, sources })
const exclude = new Map((config.passThroughExclude ?? []).map((e) => [e.id, e.reason]));

const udpReports = await reportsFor(udp.id, 'United Democracy Project');
for (const cycle of config.cycles) {
  // Committee names and total receipts this cycle.
  const webk = await readBulk(await download(bulkUrl(cycle, 'webk'), join(CACHE, `webk-${cycle}.zip`), cycle === latest), (l) => l.split('|'));
  const info = new Map(webk.map((r) => [r[0], { name: r[1], receipts: Number(r[5]) }]));
  const byName = new Map(webk.map((r) => [normName(r[1]), r[0]]));

  const pts = new Map();
  const get = (id) => pts.get(id) ?? pts.set(id, { id, name: info.get(id)?.name ?? id, fromUdp: 0, viaOthers: 0, receipts: info.get(id)?.receipts ?? 0, sources: [] }).get(id);
  const unmatched = [];

  // Oldest report first, so a refund always comes after the gift it returns.
  const cycleReports = udpReports.filter((r) => r.cycle === cycle).sort((a, b) => (a.end ?? '').localeCompare(b.end ?? ''));
  const refunds = [];
  for (const f of cycleReports) {
    for (const r of await reportLines(f)) {
      const rec = r[0];
      const isCmte = r[SB.entity] === 'PAC' || r[SB.entity] === 'COM';
      // Contributions (line 23) and other disbursements (line 29) to committees.
      if ((rec === 'SB23' || rec === 'SB29') && isCmte && r[SB.memoCode] !== 'X') {
        const id = r[SB.benCmte] || byName.get(normName(r[SB.org]));
        const amount = Number(r[SB.amount]);
        if (!id) { unmatched.push(`${r[SB.org]} $${amount}`); continue; }
        if (cmteCand.has(id)) continue;   // a candidate's own committee: already counted as a contribution
        const p = get(id);
        p.fromUdp += amount;
        p.sources.push({ file: String(f.file), report: f.report, amount, date: r[SB.date] });
      }
      // Refunds of those contributions (line 16) come back on Schedule A.
      if (rec === 'SA16' && (r[SA.entity] === 'PAC' || r[SA.entity] === 'COM') && r[SA.memoCode] !== 'X') {
        refunds.push({ id: r[SA.otherId] || byName.get(normName(r[SA.org])), amount: Number(r[SA.amount]) });
      }
    }
  }
  for (const { id, amount } of refunds) if (id && pts.has(id)) pts.get(id).fromUdp -= amount;
  for (const p of pts.values()) p.share = p.receipts > 0 ? Math.min(1, p.fromUdp / p.receipts) : 0;

  // Second hop: what the first-hop committees passed on to other (non-candidate) committees.
  const first = new Set(pts.keys());
  const oth = await readBulk(await download(bulkUrl(cycle, 'oth'), join(CACHE, `oth-${cycle}.zip`), cycle === latest), byFiler(first));
  for (const r of oth) {
    if (!['24G', '24K', '24Z'].includes(r[col.TRANSACTION_TP]) || r[col.MEMO_CD] === 'X') continue;
    const to = r[col.OTHER_ID];
    if (!/^C\d{8}$/.test(to) || cmteCand.has(to) || to === udp.id || to === pac.id) continue;
    const from = pts.get(r[col.CMTE_ID]);
    if (from.share < MIN_SHARE) continue;
    const q = get(to);
    q.viaOthers += from.share * Number(r[col.TRANSACTION_AMT]);
    q.sources.push({ via: from.id, amount: Number(r[col.TRANSACTION_AMT]) });
  }
  for (const p of pts.values()) {
    p.share = p.receipts > 0 ? Math.min(1, (p.fromUdp + p.viaOthers) / p.receipts) : 0;
    p.included = p.share >= MIN_SHARE && !exclude.has(p.id);
    if (exclude.has(p.id)) p.excluded = exclude.get(p.id);
  }
  passThrough[cycle] = pts;
  const used = [...pts.values()].filter((p) => p.included);
  console.log(`Through other committees ${cycle}: UDP gave $${Math.round([...pts.values()].reduce((s, p) => s + p.fromUdp, 0)).toLocaleString('en-US')} to ${first.size}; ` +
    `${used.length} committees at ${MIN_SHARE * 100}%+ UDP money` + (unmatched.length ? `; no FEC id for: ${unmatched.join(', ')}` : ''));
  for (const p of [...pts.values()].sort((a, b) => b.share - a.share)) {
    if (p.fromUdp || p.share >= 0.01) console.log(`  ${p.included ? '✓' : ' '} ${p.id} ${p.name.slice(0, 40).padEnd(40)} UDP $${Math.round(p.fromUdp).toLocaleString('en-US').padStart(10)} + via $${Math.round(p.viaOthers).toLocaleString('en-US').padStart(9)} of $${Math.round(p.receipts).toLocaleString('en-US').padStart(11)} = ${(p.share * 100).toFixed(1)}%`);
  }
}

// ───────── Direct gifts and super PAC spending ─────────
const ownIds = new Set(config.committees.map((c) => c.id));
const keyOf = Object.fromEntries(config.committees.map((c) => [c.id, c.key]));
const committeeTotals = {};   // cycle → key → kind → { all, members }
let skippedMemo = 0, skippedEarmark = 0;

for (const cycle of config.cycles) {
  console.log(`Cycle ${cycle}`);
  const pts = passThrough[cycle];
  const ptIds = new Set([...pts.values()].filter((p) => p.included).map((p) => p.id));
  const zip = await download(bulkUrl(cycle, 'pas2'), join(CACHE, `pas2-${cycle}.zip`), cycle === latest);
  const rows = await readBulk(zip, byFiler(new Set([...ownIds, ...ptIds])));
  console.log(`  ${rows.length} rows from our committees`);
  committeeTotals[cycle] = {};
  const viaItems = new Map();   // member|committee|kind → item

  for (const r of rows) {
    const filer = r[col.CMTE_ID];
    const via = ptIds.has(filer) && !ownIds.has(filer);
    const kind = (via ? VIA_KIND : KIND)[r[col.TRANSACTION_TP]];
    if (!kind) continue;
    // Memo entries (MEMO_CD "X") explain other entries; counting them would double up.
    if (r[col.MEMO_CD] === 'X') { skippedMemo++; continue; }
    // Earmarks: individual donors' money a PAC passed along ("EARMARK OF <donor>").
    // They aren't the PAC's own gifts; AIPAC PAC's are counted from its own reports below.
    if (/EARMARK/i.test(r[col.MEMO_TEXT])) { skippedEarmark++; continue; }
    const amount = Number(r[col.TRANSACTION_AMT]);
    if (!amount) continue;   // zero-dollar lines (e.g. a corrected entry) add nothing

    if (via) {
      const p = pts.get(filer);
      const attributed = amount * p.share;
      const ct = ((committeeTotals[cycle].via ??= {})[kind] ??= { all: 0, members: 0 });
      ct.all += attributed;
      const m = byCand.get(r[col.CAND_ID]);
      if (!m) continue;
      ct.members += attributed;
      (m.totals[cycle] ??= emptyTotals())[kind] += attributed;
      const key = `${m.id}|${filer}|${kind}`;
      const it = viaItems.get(key) ?? { m, cycle, kind, by: 'via', amount: 0, spent: 0, share: round2(p.share * 100) / 100, via: titleCase(p.name), viaId: filer, cand: r[col.CAND_ID], date: '' };
      it.amount += attributed;
      it.spent += amount;
      const { date } = dateOf(r);
      if (date && date > it.date) it.date = date;
      viaItems.set(key, it);
      continue;
    }

    const key = keyOf[filer];
    const ct = ((committeeTotals[cycle][key] ??= {})[kind] ??= { all: 0, members: 0 });
    ct.all += amount;
    const m = byCand.get(r[col.CAND_ID]);
    if (!m) continue;
    ct.members += amount;
    (m.totals[cycle] ??= emptyTotals())[kind] += amount;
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
  for (const { m, ...it } of viaItems.values()) {
    if (Math.abs(it.amount) < 0.5) continue;
    m.items.push({ ...it, amount: round2(it.amount), spent: round2(it.spent), date: it.date || null });
  }
}

// ───────── Earmarks (phase 2) ─────────
// AIPAC PAC acts as a conduit: donors give through it, earmarked for a candidate, and it
// forwards each gift. Every forward is a line-23 Schedule B entry in AIPAC PAC's own
// reports ("Earmark of <donor>"), naming the candidate it went to. The bulk files don't
// carry these lines, so read AIPAC PAC's raw electronic filings (.fec) instead, using
// the latest version of each report. Donor names are never kept: only totals per member
// per report.
const earmarkStats = {};   // cycle → { lines, all, members, unmatched, ownLines, own }
const pacReports = await reportsFor(pac.id, 'AIPAC PAC');

console.log(`Earmarks: ${pacReports.length} AIPAC PAC reports`);
for (const f of pacReports) {
  const st = (earmarkStats[f.cycle] ??= { lines: 0, all: 0, members: 0, unmatched: 0, ownLines: 0, own: 0 });
  const perMember = new Map();   // member → { amount, gifts, cand }
  for (const r of await reportLines(f)) {
    if (r[0] !== 'SB23') continue;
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
      cycle: f.cycle, kind: 'earmark', by: 'pac', amount: round2(pm.amount),
      gifts: pm.gifts, date: f.end, report: f.report, start: f.start,
      payee: titleCase(pm.payee), file: String(f.file), cand: pm.cand, cmte: pm.cmte,
    });
  }
}
for (const cycle of config.cycles) {
  const s = earmarkStats[cycle];
  if (s) ((committeeTotals[cycle].pac ??= {}).earmark = { all: s.all, members: s.members });
}

// ───────── Output ─────────
for (const m of members) for (const t of Object.values(m.totals)) for (const k in t) t[k] = round2(t[k]);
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
  minShare: MIN_SHARE,
  // Every committee UDP money reached, for the methodology page.
  passThrough: Object.fromEntries(config.cycles.map((c) => [c, [...passThrough[c].values()]
    .filter((p) => p.fromUdp || p.share >= 0.01)
    .sort((a, b) => b.share - a.share)
    .map(({ sources, ...p }) => ({ ...p, name: titleCase(p.name), fromUdp: round2(p.fromUdp), viaOthers: round2(p.viaOthers), share: Math.round(p.share * 1000) / 1000 }))])),
  members,
};
// Keep the old file (and its "built" date) when nothing but the date would change, so
// a nightly run with no new filings makes no commit.
let unchanged = false;
try {
  const prev = JSON.parse(await readFile(OUT, 'utf8'));
  unchanged = JSON.stringify({ ...prev, built: '' }) === JSON.stringify({ ...out, built: '' });
} catch {}
if (unchanged) console.log('No changes in the data.');
else await writeFile(OUT, JSON.stringify(out));

const withMoney = members.filter((m) => Object.keys(m.totals).length).length;
console.log(`\n${members.length} members, ${withMoney} with AIPAC or UDP money; skipped ${skippedMemo} memo entries and ${skippedEarmark} earmark lines.`);
const fmt = (n) => `$${Math.round(n).toLocaleString('en-US')}`;
for (const cycle of config.cycles) {
  const c = committeeTotals[cycle];
  console.log(`${cycle}: PAC direct ${fmt(c.pac?.direct?.all ?? 0)} (${fmt(c.pac?.direct?.members ?? 0)} to current members); ` +
    `UDP for ${fmt(c.udp?.support?.all ?? 0)}, against ${fmt(c.udp?.oppose?.all ?? 0)}; ` +
    `via others for ${fmt(c.via?.supportVia?.all ?? 0)} (${fmt(c.via?.supportVia?.members ?? 0)} members), against ${fmt(c.via?.opposeVia?.all ?? 0)} (${fmt(c.via?.opposeVia?.members ?? 0)} members)`);
  const s = earmarkStats[cycle];
  if (s) console.log(`  earmarks: ${s.lines} lines, ${fmt(s.all)} (${fmt(s.members)} to current members, ${s.unmatched} with no candidate); ` +
    `PAC's own line-23 gifts in raw filings: ${s.ownLines} lines, ${fmt(s.own)}`);
}
