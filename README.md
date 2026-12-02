# AIPAC Money in Congress

How much AIPAC's PAC gave each current member of Congress, and how much its super PAC
(United Democracy Project) spent for or against them, from FEC filings. Static site:
`index.html` + `app.js` read `data/members.json`.

## Rebuilding the data

```
node build/fetch.mjs           # reuses downloads in build/.cache
node build/fetch.mjs --fresh   # downloads everything again
```

Needs Node 20+ and `unzip`. No API key. Committees and cycles are in `build/config.json`.

Sources: the FEC's per-cycle "contributions from committees to candidates & independent
expenditures" bulk file (`pas2`), and `unitedstates/congress-legislators` for members and
their FEC candidate ids.

## What's counted (phase 1)

| Kind | Rows |
|---|---|
| Given by AIPAC PAC | C00797670, types 24K/24Z, excluding memo entries and earmark lines |
| Super PAC spent for | C00799031, type 24E |
| Super PAC spent against | C00799031, type 24A |

Earmark lines ("EARMARK OF …" in the memo text) are left out: they're individual donors'
money, mostly voids and refunds in this file, and they carry donor names. Earmarks are
phase 2; spending routed through other PACs is phase 3.

Figures are shown as filed. Some filings contain errors (for example UDP's July 2024
report lists $84,325 against George Latimer, whom it supported); the site links every
entry to its filing rather than correcting them silently.
