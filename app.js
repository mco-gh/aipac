// AIPAC Money in Congress: renders data/members.json (built by build/fetch.mjs).

const $ = (sel) => document.querySelector(sel);
const KINDS = ['direct', 'earmark', 'support', 'oppose'];
const SHORT_LABEL = { direct: 'AIPAC PAC gave', earmark: 'Earmarked via AIPAC', support: 'Super PAC for', oppose: 'Super PAC against' };
const hasMoney = (t) => KINDS.some((k) => t[k]);
const TERRITORIES = { DC: 'Delegate', GU: 'Delegate', VI: 'Delegate', AS: 'Delegate', MP: 'Delegate', PR: 'Resident Commissioner' };
const PARTY_SHORT = { Democrat: 'D', Republican: 'R', Independent: 'I' };

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
const usdShort = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', notation: 'compact', maximumFractionDigits: 1 });
const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
const money = (n) => (n ? usd.format(n) : '—');

// ───────── Appearance ─────────
const schemeMeta = document.querySelector('meta[name="color-scheme"]');
for (const input of document.querySelectorAll('#scheme input')) {
  input.checked = input.value === schemeMeta.content;
  input.addEventListener('change', () => {
    schemeMeta.content = input.value;
    try { localStorage.setItem('aipac:scheme', input.value); } catch {}
  });
}

// ───────── Data ─────────
const res = await fetch('./data/members.json');
const data = await res.json();
const members = data.members;
const byId = new Map(members.map((m) => [m.id, m]));
const cycles = data.cycles;

const place = (m) => (m.chamber === 'House' && !TERRITORIES[m.state] ? `${m.state}-${m.district === 0 ? 'At large' : m.district}` : m.state);
const where = (m) => {
  const party = PARTY_SHORT[m.party] ?? m.party;
  if (m.candidate) return `${party}, ${place(m)} · ${m.chamber} candidate, ${m.year}`;
  if (m.chamber === 'Senate') return `${party}, ${m.state} · Senate`;
  if (TERRITORIES[m.state]) return `${party}, ${m.state} · ${TERRITORIES[m.state]}`;
  return `${party}, ${m.state}-${m.district === 0 ? 'At large' : m.district} · House`;
};
const cycleLabel = (c) => `${c - 1}–${String(c).slice(2)}`;
// Super PAC columns include UDP's share of spending by other committees it funded
// (supportVia/opposeVia), which is also kept apart so it can be shown separately.
const VIA = { support: 'supportVia', oppose: 'opposeVia' };
const totalsFor = (m, cycle) => {
  const out = { direct: 0, earmark: 0, support: 0, oppose: 0, supportVia: 0, opposeVia: 0 };
  for (const c of cycle === 'all' ? cycles : [Number(cycle)]) {
    const t = m.totals[c];
    if (t) for (const k in out) out[k] += t[k] ?? 0;
  }
  out.support += out.supportVia;
  out.oppose += out.opposeVia;
  for (const k in out) out[k] = Math.round(out[k] * 100) / 100;
  return out;
};

// One money cell: the total, plus how much of it came through other committees.
function fillCell(td, k, t) {
  td.textContent = money(t[k]);
  td.dataset.value = t[k];
  td.classList.toggle('zero', !t[k]);
  const via = t[VIA[k]];
  if (Math.round(via)) {
    const span = document.createElement('span');
    span.className = 'via';
    span.textContent = t[k] === via ? 'all via other PACs' : `incl. ${usd.format(via)} via other PACs`;
    td.append(span);
  }
}

// ───────── Update status ─────────
// data/status.json says when the nightly job last checked the FEC and when the numbers
// last changed; older builds only have members.json's "built" date.
{
  const status = await fetch('./data/status.json', { cache: 'no-cache' }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  const checked = new Date(status?.checked ?? data.built), changed = new Date(status?.changed ?? data.built);
  const day = (d) => d.toLocaleDateString('en-US', { dateStyle: 'long' });
  // Shown in the visitor's own time zone, named so it's unambiguous ("December 6, 2026 at 5:53 PM GMT").
  const dayTime = (d) => d.toLocaleString('en-US', { year: 'numeric', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });
  const t = $('#checked-date');
  t.dateTime = checked.toISOString();
  t.textContent = dayTime(checked);
  $('#updated').hidden = false;
  $('#u-checked').textContent = dayTime(checked);
  $('#u-changed').textContent = day(changed);
  const run = new Date(Date.UTC(2000, 0, 1, 9, 17));
  const local = run.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });
  $('#u-time').textContent = /UTC|GMT$/.test(local) ? '09:17 UTC' : `09:17 UTC (${local} where you are)`;
  $('#built').textContent = `Data from FEC filings. Updated ${day(checked)}; numbers last changed ${day(changed)}.`;
  // A link to another page of the site closes the popup on the way.
  $('#updates').addEventListener('click', (e) => { if (e.target.closest('a[href^="#"]')) $('#updates').close(); });
}

// ───────── Filters ─────────
const cycleSel = $('#cycle');
for (const c of [...cycles].reverse()) cycleSel.add(new Option(cycleLabel(c), c));
cycleSel.add(new Option(`All (${cycleLabel(cycles[0])} to ${cycleLabel(cycles.at(-1))})`, 'all'));
for (const s of [...new Set(members.map((m) => m.state))].sort()) $('#state').add(new Option(s, s));

const FILTERS = ['q', 'who', 'cycle', 'chamber', 'party', 'state', 'only'];
const prefs = (() => { try { return JSON.parse(localStorage.getItem('aipac:filters')) ?? {}; } catch { return {}; } })();
for (const id of FILTERS) {
  const el = $(`#${id}`);
  if (id === 'q') continue;
  if (prefs[id] !== undefined) el.type === 'checkbox' ? (el.checked = prefs[id]) : (el.value = prefs[id]);
}
if (!cycleSel.value) cycleSel.value = String(cycles.at(-1));

// ───────── Table ─────────
const table = $('#members');
const tbody = table.tBodies[0];
const tpl = $('#row-tpl');
const rows = new Map();   // member id → { tr, values }
for (const m of members) {
  const tr = tpl.content.firstElementChild.cloneNode(true);
  const a = tr.querySelector('.who');
  a.href = `#/m/${m.id}`;
  a.textContent = m.name;
  tr.querySelector('.where').textContent = where(m);
  tbody.append(tr);
  rows.set(m.id, { tr, m, values: null });
}

let sort = (() => { try { return JSON.parse(localStorage.getItem('aipac:sort')); } catch {} })() ?? { key: 'earmark', dir: 'descending' };

// Zip code → districts, loaded the first time someone types a zip.
let zips = null, zipsLoading = null;
function loadZips() {
  zipsLoading ??= fetch('./data/zips.json').then((r) => r.json()).then((z) => { zips = z; render(); });
  return zipsLoading;
}
const districtLabel = (d) => d.replace(/-0$/, ' (at large)');

function render() {
  const cycle = cycleSel.value;
  const q = $('#q').value.trim().toLowerCase();
  const who = $('#who').value;
  const chamber = $('#chamber').value, party = $('#party').value, state = $('#state').value, only = $('#only').checked;
  try { localStorage.setItem('aipac:filters', JSON.stringify({ who, cycle, chamber, party, state, only })); } catch {}

  // A five-digit search is a zip code: show the House seats it falls in and its state's Senate seats.
  let zipNote = '';
  let inZip = null;
  if (/^\d{5}$/.test(q)) {
    if (!zips) { loadZips(); zipNote = 'Looking up that zip code… '; inZip = () => false; }
    else if (!zips[q]) { zipNote = `Zip code ${q} isn't in the Census Bureau's list. `; inZip = () => false; }
    else {
      const districts = zips[q].split(' ');
      const states = new Set(districts.map((d) => d.split('-')[0]));
      inZip = (m) => (m.chamber === 'Senate' ? states.has(m.state) : districts.includes(`${m.state}-${TERRITORIES[m.state] ? 0 : m.district}`));
      zipNote = `Zip code ${q} is in ${districts.length > 1 ? `parts of ${districts.map(districtLabel).join(', ')}` : districtLabel(districts[0])}; showing its House ${districts.length > 1 ? 'seats' : 'seat'} and ${[...states].join(' and ')}'s Senate seats. `;
    }
  }

  const shown = [];
  const sums = Object.fromEntries(KINDS.map((k) => [k, 0]));
  for (const row of rows.values()) {
    const { m, tr } = row;
    const t = (row.values = totalsFor(m, cycle));
    const has = hasMoney(t);
    const match = (who === 'all' || (who === 'candidates') === !!m.candidate)
      && (!q || (inZip ? inZip(m) : m.name.toLowerCase().includes(q) || m.state.toLowerCase() === q))
      && (!chamber || m.chamber === chamber) && (!party || m.party === party) && (!state || m.state === state)
      && (!only || has);
    tr.hidden = !match;
    for (const k of KINDS) fillCell(tr.querySelector(`.${k}`), k, t);
    if (match) { shown.push(row); for (const k of KINDS) sums[k] += t[k]; }
  }
  applySort(false);

  const n = shown.length;
  const withMoney = shown.filter((r) => hasMoney(r.values)).length;
  const noun = who === 'members' ? ['member', 'members'] : who === 'candidates' ? ['candidate', 'candidates'] : ['person', 'people'];
  $('#summary').textContent = `${zipNote}${n} ${noun[n === 1 ? 0 : 1]} shown, ${withMoney} with AIPAC money in ${cycle === 'all' ? 'these cycles' : cycleLabel(Number(cycle))}. `
    + `Together: ${usd.format(sums.direct)} from AIPAC PAC, ${usd.format(sums.earmark)} earmarked through it, `
    + `${usd.format(sums.support)} in super PAC spending for them, ${usd.format(sums.oppose)} against.`;
  renderKinds(cycle);
}

// Overall committee totals for the cycle, to show how much reached current members.
function renderKinds(cycle) {
  const cs = cycle === 'all' ? cycles : [Number(cycle)];
  const sum = (key, kind, which) => cs.reduce((s, c) => s + (data.committeeTotals[c]?.[key]?.[kind]?.[which] ?? 0), 0);
  const via = { support: sum('via', 'supportVia', 'all'), oppose: sum('via', 'opposeVia', 'all') };
  const cards = [
    { kind: 'direct', all: sum('pac', 'direct', 'all'), mem: sum('pac', 'direct', 'members'), what: 'AIPAC PAC gave to candidates' },
    { kind: 'earmark', all: sum('pac', 'earmark', 'all'), mem: sum('pac', 'earmark', 'members'), what: 'AIPAC donors gave through AIPAC PAC' },
    { kind: 'support', all: sum('udp', 'support', 'all'), mem: sum('udp', 'support', 'members'), what: 'United Democracy Project spent to help candidates' },
    { kind: 'oppose', all: sum('udp', 'oppose', 'all'), mem: sum('udp', 'oppose', 'members'), what: 'United Democracy Project spent to defeat candidates' },
  ];
  $('#kinds').replaceChildren(...cards.map(({ kind, all, mem, what }) => {
    const div = document.createElement('div');
    div.className = `kind ${kind}`;
    div.innerHTML = `<p class="kind-n"></p><p class="kind-what"></p><p class="kind-mem"></p>`;
    div.querySelector('.kind-n').textContent = usdShort.format(all);
    div.querySelector('.kind-what').textContent = what;
    div.querySelector('.kind-mem').textContent = `${usdShort.format(mem)} of it ${{ direct: 'went to', earmark: 'went to', support: 'helped', oppose: 'targeted' }[kind]} current members`;
    if (via[kind]) {
      const p = document.createElement('p');
      p.className = 'kind-mem';
      p.innerHTML = `Plus <a href="#/method">${usdShort.format(via[kind])} through other PACs</a> (UDP's share)`;
      div.append(p);
    }
    return div;
  }));
}

function applySort(announce) {
  for (const th of table.tHead.rows[0].cells) {
    if (th.dataset.key === sort.key) th.setAttribute('aria-sort', sort.dir); else th.removeAttribute('aria-sort');
  }
  const factor = sort.dir === 'ascending' ? 1 : -1;
  const list = [...rows.values()];
  list.sort((a, b) => {
    if (sort.key === 'last') return factor * (collator.compare(a.m.last, b.m.last) || collator.compare(a.m.name, b.m.name));
    return factor * (a.values[sort.key] - b.values[sort.key]) || collator.compare(a.m.last, b.m.last);
  });
  const move = 'moveBefore' in Element.prototype ? (tr) => tbody.moveBefore(tr, null) : (tr) => tbody.append(tr);
  for (const r of list) move(r.tr);
  if (announce) {
    const th = table.tHead.querySelector(`[data-key="${sort.key}"]`);
    $('#sort-status').textContent = `Sorted by ${th.textContent.trim()}, ${sort.dir}`;
  }
}

function sortBy(button) {
  const key = button.closest('th').dataset.key;
  // Money columns start biggest-first; names start A–Z.
  const first = key === 'last' ? 'ascending' : 'descending';
  sort = { key, dir: sort.key === key ? (sort.dir === 'ascending' ? 'descending' : 'ascending') : first };
  try { localStorage.setItem('aipac:sort', JSON.stringify(sort)); } catch {}
  applySort(true);
}
table.addEventListener('command', (e) => { if (e.command === '--sort') sortBy(e.source); });
if (!('commandForElement' in HTMLButtonElement.prototype)) {
  for (const b of table.tHead.querySelectorAll('button[command="--sort"]')) b.addEventListener('click', () => sortBy(b));
}

$('#filters').addEventListener('input', render);
$('#filters').addEventListener('submit', (e) => e.preventDefault());

// ───────── Member page ─────────
function renderMember(m) {
  document.title = `${m.name} · AIPAC Money in Congress`;
  $('#m-name').textContent = m.name;
  $('#m-meta').textContent = m.candidate
    ? `${m.party} · ${place(m)} · ${m.chamber} candidate, ${m.year} · not a current member of Congress`
    : `${m.party} · ${place(m)} · ${TERRITORIES[m.state] && m.chamber === 'House' ? TERRITORIES[m.state] : m.chamber}`;
  const photo = $('#m-photo');
  photo.hidden = !!m.candidate;   // photos exist only for members of Congress
  photo.onerror = () => { photo.hidden = true; };
  if (!m.candidate) photo.src = `https://unitedstates.github.io/images/congress/225x275/${m.id}.jpg`;
  sharing = m;
  $('#m-share-status').textContent = '';

  const cands = [...new Set(m.items.map((i) => i.cand))];
  const links = $('#m-links');
  links.replaceChildren();
  for (const c of cands) {
    const a = document.createElement('a');
    a.href = `https://www.fec.gov/data/candidate/${c}/`;
    a.target = '_blank'; a.rel = 'noopener';
    a.textContent = `FEC candidate ${c}`;
    links.append(a, ' ');
  }
  // FEC.gov lists AIPAC PAC's forwarded earmarks per recipient committee and cycle.
  const earmarkSets = new Map();
  for (const i of m.items) if (i.kind === 'earmark' && i.cmte) earmarkSets.set(`${i.cycle}:${i.cmte}`, i);
  for (const i of [...earmarkSets.values()].sort((a, b) => b.cycle - a.cycle)) {
    const a = document.createElement('a');
    a.href = `https://www.fec.gov/data/disbursements/?data_type=processed&committee_id=C00797670&recipient_name=${i.cmte}&two_year_transaction_period=${i.cycle}&line_number=F3X-23`;
    a.target = '_blank'; a.rel = 'noopener';
    a.textContent = `Earmarks on FEC.gov, ${cycleLabel(i.cycle)}`;
    links.append(a, ' ');
  }

  const tb = $('#m-totals');
  tb.replaceChildren();
  for (const c of [...cycles].reverse().concat('all')) {
    const t = totalsFor(m, c);
    const tr = document.createElement('tr');
    if (c === 'all') tr.className = 'sum';
    const th = document.createElement('th');
    th.scope = 'row';
    th.textContent = c === 'all' ? 'All cycles' : cycleLabel(c);
    tr.append(th, ...KINDS.map((k) => {
      const td = document.createElement('td');
      td.className = `num ${k}${t[k] ? '' : ' zero'}`;
      td.dataset.label = SHORT_LABEL[k];
      fillCell(td, k, t);
      return td;
    }));
    tb.append(tr);
  }

  const ol = $('#m-items');
  ol.replaceChildren();
  $('#m-items-help').textContent = m.items.length
    ? `${m.items.length} entr${m.items.length === 1 ? 'y' : 'ies'}, newest first. Earmarked gifts are totaled per AIPAC PAC report; donors aren't named here. Super PAC spending is paid to the firms that made the ads or mail, so they're named. Amounts marked "est." are UDP's share of another committee's spending. Negative amounts are refunds or corrections.`
    : 'No AIPAC PAC contributions, earmarks or United Democracy Project spending was reported for this member.';
  for (const i of m.items) {
    const li = document.createElement('li');
    li.className = `item ${i.kind}`;
    const date = i.date ? new Date(`${i.date}T12:00`).toLocaleDateString('en-US', { dateStyle: 'medium' }) : 'No date';
    li.innerHTML = `<span class="item-amt"></span><span class="item-body"><span class="item-what"></span><span class="item-sub"></span></span><a class="item-link" target="_blank" rel="noopener">Filing</a>`;
    li.querySelector('.item-amt').textContent = usd.format(i.amount);
    const a = li.querySelector('.item-link');
    if (i.by === 'via') {
      const forAgainst = i.kind === 'supportVia' ? 'for' : 'against';
      li.className = `item ${i.kind === 'supportVia' ? 'support' : 'oppose'} via`;
      li.querySelector('.item-what').textContent = `${i.via} spent ${usd.format(i.spent)} ${forAgainst}; UDP's share, ${Math.round(i.share * 100)}%`;
      li.querySelector('.item-sub').textContent = `${cycleLabel(i.cycle)}${i.date ? ` · latest ${date}` : ''} · UDP money was ${Math.round(i.share * 100)}% of what this committee raised`;
      a.textContent = 'Committee';
      a.href = `https://www.fec.gov/data/committee/${i.viaId}/?cycle=${i.cycle}`;
      a.setAttribute('aria-label', `${i.via} on FEC.gov`);
    } else if (i.kind === 'earmark') {
      li.querySelector('.item-what').textContent = i.gifts ? `${i.gifts} earmarked gift${i.gifts === 1 ? '' : 's'} passed on by AIPAC PAC to ${i.payee}` : `Earmarked gifts to ${i.payee} voided or refunded`;
      li.querySelector('.item-sub').textContent = `${reportLabel(i)} report`;
      a.href = `https://docquery.fec.gov/cgi-bin/forms/C00797670/${i.file}/sb/23`;
      a.setAttribute('aria-label', `AIPAC PAC's ${reportLabel(i)} report`);
    } else {
      li.querySelector('.item-what').textContent = i.kind === 'direct'
        ? `AIPAC PAC to ${i.payee}`
        : `United Democracy Project ${i.kind === 'support' ? 'for' : 'against'} · paid to ${i.payee}`;
      li.querySelector('.item-sub').textContent = `${i.filed ? 'Reported ' : ''}${date} · ${electionLabel(i.election)}`;
      a.href = `https://docquery.fec.gov/cgi-bin/fecimg/?${i.image}`;
      a.setAttribute('aria-label', `FEC filing for ${usd.format(i.amount)} on ${date}`);
    }
    ol.append(li);
  }
}

// "Sep 1–30, 2026", "Dec 2025", etc. for an AIPAC PAC report's coverage period.
const reportLabel = (i) => {
  const s = new Date(`${i.start}T12:00`), e = new Date(`${i.date}T12:00`);
  const mon = (d) => d.toLocaleDateString('en-US', { month: 'short' });
  if (!i.start) return e.toLocaleDateString('en-US', { dateStyle: 'medium' });
  if (s.getMonth() === e.getMonth() && s.getFullYear() === e.getFullYear()) return `${mon(s)} ${s.getDate()}–${e.getDate()}, ${e.getFullYear()}`;
  return `${mon(s)} ${s.getDate()}${s.getFullYear() !== e.getFullYear() ? `, ${s.getFullYear()}` : ''} – ${mon(e)} ${e.getDate()}, ${e.getFullYear()}`;
};

const electionLabel = (pgi) => {
  const kind = { P: 'primary', G: 'general', R: 'runoff', S: 'special', C: 'convention', O: 'other' }[pgi?.[0]] ?? 'election';
  const year = pgi?.slice(1, 5);
  return year ? `${year} ${kind}` : kind;
};

// ───────── Sharing ─────────
// Each person has a small page at m/<id>/ with a link preview, which forwards here.
let sharing = null;
$('#m-share').addEventListener('click', async () => {
  if (!sharing) return;
  const url = new URL(`m/${sharing.id.toLowerCase()}/`, new URL('./', location.href)).href;   // the site build lowercases these paths
  const title = `${sharing.name}: AIPAC money, from FEC filings`;
  try {
    if (navigator.share) { await navigator.share({ title, url }); return; }
  } catch (e) { if (e.name === 'AbortError') return; }
  try {
    await navigator.clipboard.writeText(url);
    $('#m-share-status').textContent = 'Link copied';
  } catch {
    $('#m-share-status').textContent = url;
  }
});

// ───────── Committees UDP funded (methodology page) ─────────
function renderPassThrough() {
  const wrap = $('#pt-tables');
  wrap.replaceChildren();
  $('#pt-min').textContent = `${Math.round((data.minShare ?? 0.05) * 100)}%`;
  for (const c of [...cycles].reverse()) {
    const list = data.passThrough?.[c] ?? [];
    if (!list.length) continue;
    const h = document.createElement('h3');
    h.textContent = cycleLabel(c);
    const div = document.createElement('div');
    div.className = 'table-wrap';
    div.innerHTML = `<table class="pt"><thead><tr><th scope="col">Committee</th><th scope="col" class="num">From UDP</th><th scope="col" class="num">Via other PACs</th><th scope="col" class="num">Raised in all</th><th scope="col" class="num">UDP share</th></tr></thead><tbody></tbody></table>`;
    const tb = div.querySelector('tbody');
    for (const p of list) {
      const tr = document.createElement('tr');
      if (!p.included) tr.className = 'zero-row';
      const th = document.createElement('th');
      th.scope = 'row';
      const a = document.createElement('a');
      a.href = `https://www.fec.gov/data/committee/${p.id}/?cycle=${c}`;
      a.target = '_blank'; a.rel = 'noopener';
      a.textContent = p.name;
      th.append(a);
      if (!p.included) th.append(' ', Object.assign(document.createElement('span'), { className: 'where', textContent: p.excluded ?? 'Below the threshold: not counted' }));
      tr.append(th, ...[money(p.fromUdp), money(p.viaOthers), money(p.receipts), `${(p.share * 100).toFixed(1)}%`].map((v) => {
        const td = document.createElement('td');
        td.className = 'num';
        td.textContent = v;
        return td;
      }));
      tb.append(tr);
    }
    wrap.append(h, div);
  }
}
renderPassThrough();

// ───────── Routing ─────────
function route() {
  const hash = location.hash.replace(/^#\/?/, '');
  const [page, id] = hash.split('/');
  for (const v of document.querySelectorAll('.view')) v.hidden = true;
  for (const a of document.querySelectorAll('.header-actions a')) { if (a.getAttribute('href') === `#/${page}`) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); }
  if (page === 'm' && byId.has(id)) {
    renderMember(byId.get(id));
    $('#view-member').hidden = false;
    scrollTo(0, 0);
  } else if (page === 'why') {
    document.title = 'Why this exists · AIPAC Money in Congress';
    $('#view-why').hidden = false;
    scrollTo(0, 0);
  } else if (page === 'method') {
    document.title = 'How it works · AIPAC Money in Congress';
    $('#view-method').hidden = false;
    scrollTo(0, 0);
  } else {
    document.title = 'AIPAC Money in Congress';
    $('#view-list').hidden = false;
  }
}
addEventListener('hashchange', route);
render();
route();
