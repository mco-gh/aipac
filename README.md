# AIPAC Money in Congress

How much AIPAC's PAC gave each current member of Congress, and how much its super PAC
(United Democracy Project) spent for or against them, from FEC filings. Static site:
`index.html` + `app.js` read `data/members.json`.

## Rebuilding the data

```
node build/fetch.mjs           # reuses downloads in build/.cache
node build/fetch.mjs --fresh   # downloads everything again
```

Needs Node 20+ and `unzip`. Committees and cycles are in `build/config.json`.

Sources: the FEC's per-cycle "contributions from committees to candidates & independent
expenditures" bulk file (`pas2`); AIPAC PAC's raw electronic reports (`.fec`, latest version
of each, listed with one OpenFEC API call; set `FEC_API_KEY` to use your own key instead of
`DEMO_KEY`); the committee–candidate linkage file (`ccl`); and `unitedstates/congress-legislators`
for members and their FEC candidate ids. The first run downloads about 150 MB into
`build/.cache`; later runs only fetch new reports.

## What's counted

| Kind | Rows |
|---|---|
| Given by AIPAC PAC | C00797670, types 24K/24Z, excluding memo entries and earmark lines |
| Earmarked via AIPAC | AIPAC PAC's raw reports: Schedule B line 23 lines whose purpose or memo says "Earmark", net of voids, totaled per member per report |
| Super PAC spent for | C00799031, type 24E |
| Super PAC spent against | C00799031, type 24A |
| …via other PACs (est.) | UDP's share × spending (24E/24A) and contributions (24K) by committees UDP funded; see below |

The bulk `pas2` file holds only a few earmark lines (mostly voids), so earmarks come from
the raw reports instead, and the `pas2` ones are skipped to avoid double counting. Donor
names are never stored. Checks: 2023–24 earmarks ($50.2M) plus the PAC's own gifts come to
about $53.7M, in line with what AIPAC said it gave that cycle; 2025–26 through July is
close to Sludge's August 2026 figure.

## Through other committees (phase 3)

UDP's transfers to other committees come from UDP's own reports (lines 23 and 29 to
PACs/committees, less line-16 refunds). One further hop comes from the bulk `oth` file,
on the giver's side only (24G/24K/24Z to non-candidate committees). Each committee's UDP
share = UDP money in ÷ total receipts (`webk`), and that share of its spending on members
is attributed. Committees under 5% are left out; `passThroughExclude` in
`build/config.json` (`[{ "id", "reason" }]`) drops others by hand. For 2025–26 UDP's
transfers total $13.13M before refunds, matching The Intercept's $13.1M.

The report lists come from the FEC API. The shared `DEMO_KEY` is limited to 40 calls an
hour across everyone using it, so set `FEC_API_KEY` (free from api.data.gov) for regular
rebuilds.

## Candidates, zip codes and share pages (phase 4)

- Anyone tied to AIPAC money who isn't a current member gets an entry (`candidate: true`)
  from the FEC candidate files (`cn`); the Show filter switches between them.
- `data/zips.json` maps each 2020 ZCTA to its 119th Congress districts (Census relationship
  file), largest overlap first; the app loads it only when someone searches a zip.
- `m/<id>/index.html` is a share page per person: link-preview title and summary, then a
  redirect to `#/m/<id>`. `og.png` is rendered from `build/og/card.html` with
  `bash build/og/render.sh`. Share pages for people who drop off the list are left in place.

## Nightly rebuild

`.github/workflows/nightly.yml` runs `node build/fetch.mjs --update` at 09:17 UTC with the
`FEC_API_KEY` repository secret, keeps `build/.cache` in the Actions cache, and commits
`data/` and `m/` when they changed. mco.dev's `update-aipac.yml` moves the `static/aipac` submodule to
the new commit at 10:47 UTC, and that push makes Netlify redeploy. Both can be run by hand
from the Actions tab.

Figures are shown as filed. Some filings contain errors (for example UDP's July 2024
report lists $84,325 against George Latimer, whom it supported); the site links every
entry to its filing rather than correcting them silently.

## License

Code by Marc Cohen is licensed under the [Apache License 2.0](LICENSE). If you
redistribute it or build on it, keep the [NOTICE](NOTICE) file with your copy, as the
license requires. I'd also appreciate a credit in your README and on any website or app
you make from it, such as: *Based on [AIPAC Money in Congress](https://github.com/mco-gh/aipac) by Marc Cohen.*
Third-party code and data keep their own licenses, as noted above and in `vendor/`.
