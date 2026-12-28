# FAH Global (sea-haf-gb) — project rules

Name (owner, 15 Dec 2026): **FAH Global**, "Forecast of Air quality, Hourly" (ฟ้า), formerly SEA-HAF Global. Don't call it
hybrid while days 4–5 are the raw model (days 1–3 are corrected since 28 Dec 2026). Address https://fah-global.pages.dev (Pages project `fah-global`, owner 15 Dec 2026);
the old project `sea-haf-gb` serves only the move page (`redirect/`: hands the browser's gb.* settings over in `#move=`, the data
paths answer 301). The repository keeps the name sea-haf-gb.

Global PM2.5 map: vanilla JS + Leaflet page (`index.html`), Node 22 pipeline (`scripts/*.mjs`, no dependencies; one Python step,
`scripts/ecmwf_global.py`, for the ECMWF GRIB of the rain, temperature and wind layers) run hourly by
`.github/workflows/update.yml` and deployed to Cloudflare Pages. See `README.md`.

## Other AI assistants (owner, 16 Dec 2026)

The owner also works on this repository with other assistants (Gemini redesigned the map page on 15 Dec 2026). These rules hold
for every assistant and every change, whoever makes it; `GEMINI.md` and `AGENTS.md` only point here. Before a push to main:

- run `for f in scripts/*.mjs; do node --check "$f"; done && node --test scripts/*.test.mjs` (rule 9) and fix what fails;
- `index.html`: every new text in Thai and English (rule 5); no new file loaded on the first load, and anything new loaded only
  when the user asks for it (rule 4, with its list); the copies of `scripts/grid.mjs` and of `REGIONS` of `scripts/score.mjs`
  stay identical (rule 3, tested); keep the element ids the code uses (`dSp`, `dAcc`, `qFi`, ... ): moving them is fine,
  dropping them breaks a feature; check the page at 390 px wide in Thai and at a wide window, light and dark, with no errors
  and no sideways scroll;
- no change to the forecast values, a correction or a threshold without a test on the logs and the owner's decision (rules 6, 7);
- commits: no model name and no AI co-author line; sign `Co-Authored-By: SEA-HAF <noreply@sea-haf.pages.dev>`.

## Rules

1. **Keys stay only in GitHub Secrets** (`OPENAQ_API_KEY`, `FIRMS_MAP_KEY`, `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, later an ADS key
   for CAMS). They are read from `process.env` in the workflow. Never write a key, token or password into any file, data file,
   log line or commit message.
2. **Don't turn off certificate checks** (`NODE_TLS_REJECT_UNAUTHORIZED=0`, `rejectUnauthorized: false`, `curl -k`, ...).
3. **The page's copy of the grid code must equal `scripts/grid.mjs`** (`GRID`, `encode`/`decode`, `tileOf`, `cellOf`,
   `BANDS`, `bandOf`, and the detail/downscaling block: `NGRID` … `ftileRange`). `scripts/grid.test.mjs` compares them; change both together.
4. **Load only what is needed.** The page must not fetch more than the shown step (+ one prefetch), the clicked tile and the
   station regions in view at zoom ≥ 5 (grid "Auto" by default, the buttons stay, owner 14 Dec 2026: the n/ tiles in view at zoom ≥ 5, at most 16; `ds/x.json` and `ds/fit.json` once, and with a fit that passes its test also ds/x/ tiles, since Auto then shows 9 km; the 9-km button loads them too; the 9-km grid always shows the fitted β, the test decides only Auto, owner 14 Dec 2026), the weather layers at 9 km the ds/z/ terrain tiles in view (scripts/terrain.mjs, static),
   in the AQI unit the maps of the 12 hours before the step shown (the NowCast, owner 14 Dec 2026), with a weather layer chosen the ECMWF maps of the step (one or two; wind: u and v) (`w/`), for an opened place its weather from Open-Meteo (one request), the two web fonts (Google Fonts, owner 14 Dec 2026), the page icon (`assets/favicon.svg`), `build.txt` and `latest.json` (a few kB, with the official storm tracks; when Refresh is pressed and every 3 min while the page is in view: it updates itself), the Home view's place (owner, 14 Dec 2026: its 10° tile and one Open-Meteo request, the same as an opened place), the coast lines (`geo/w110.json` once; `geo/w50.json` once at zoom ≥ 5; see `geo/README.md`), and the measured correction (`corr/b.bin`, ~60 KB, once and again when `latest.json` names a newer one; owner 28 Dec 2026), and the search box's place list (`geo/places.tsv`, once, only when the search box is first typed into; owner 15 Dec 2026; the query never leaves the page); for an opened place also `score.json` (once) and the PM2.5 composition of its tile (`g/<run>/sp.json` once and `g/<run>/sp/<ty>_<tx>.bin`); with the fire layer switched on (off by default) `fires/w.json` below zoom 6 and the fire tiles in view (`fires/t/`, at most 16) from zoom 6 (owner 15 Dec 2026). Check the first-load size after any page change.
5. **Bilingual page:** every user-facing string has Thai and English (`T(en, th)`).
6. **Say plainly what is corrected and what is raw.** PM2.5 of days 1–3 is corrected with the stations (owner, 28 Dec 2026: "ทำเลยทั้งสองเรื่อง";
   `scripts/bias_field.mjs`, README "Measured correction"): on the page only while its daily check passes (`GATE`, stations left out, world and
   each region), none beyond 300 km from a station, from day 4 or on the 9-km grid; the page says so and has the "Raw model" button.
   Don't loosen the check, switch a region on by hand or change `FIELD` / `FADE` without a test on the logs (`--test`). The logs,
   `score.json`, the experts and HELD stay on the raw model. Everything else is shown raw. A further correction, a blend or a second model
   is a method change: test it on logged data first and propose it to the owner. The 9-km downscaling (owner, 14 Dec 2026: build it,
   owner-only for now, watch the results; use satellite data as well as stations) uses its β only while its leave-one-region-out
   test passes (`scripts/fit_downscale.mjs`); don't set β by hand or loosen the test. New covariates (e.g. daily AOD) go through the
   same test. The weather (ECMWF IFS: the rain, temperature and wind layers from open data, the place panel from Open-Meteo, owner
   14 Dec 2026) is shown raw too. Measured corrections of PM2.5 and the weather (owner, 14 Dec 2026: correct all of it) come only
   from fits on the logs (`pairs/`, and the METAR logs `wx/` of `scripts/wxobs.mjs`) that pass a held-out test; until then raw.
   The 9-km rain terrain factor is off (owner, 15 Dec 2026: SYNOP test 20 Nov–12 Dec, ln error significantly worse, CSI no
   better; `WXT.rain` in index.html): switch it on only after a rainy-season retest passes and the owner agrees.
   The two-layer method (`scripts/held.mjs`, owner requests 14 Dec 2026: Layer 1 the speciated base, weights only from its
   leave-one-region-out test; Layer 2 species-aware HELD) runs as a shadow test only (`scripts/held_shadow.mjs`,
   `data/held_score.json`, day sums in `held/` on the history branch; offline `scripts/hindcast_held.mjs`): nothing on the page
   changes until its causal leave-station-out scores show lower RMSE, no fewer high hours caught, no larger false-alarm share and
   no lower CSI over weeks, and the owner approves. Don't set the species weights or the HELD constants by hand.
   Global hindcast 29 Nov–9 Dec 2026 (owner agreed, 15 Dec 2026): Layer 1 failed its test in every run (stays [1, 1, 1, 1]);
   HELD leaving the station out passed worldwide on days 1–2 but failed in most regions (Europe more false alarms; East Asia,
   Southeast Asia and Africa fewer high hours caught). Decision: keep collecting the shadow scores for several weeks, then judge
   per region and lead day; any use would start with days 1–2 in the regions that pass, and goes to the owner first.
   A station Kalman bias like SEA-HAF's (owner, 15 Dec 2026: collect the logs for it) is replayed offline from the pair logs
   (`scripts/kalman_replay.mjs`, causal); backtested 28 Dec 2026 and, spread to a
   field, on the page since then (above).
   A multi-level expert ensemble (owner, 16 Dec 2026: "เริ่มเก็บ expert ML หลายระดับ แบบเงียบเลย"), `scripts/experts.mjs`: SEA-HAF's
   fixed-share weighting of experts at the levels station Kalman, station, station × time of day, 1° cell, 5° box, region and
   world, one set of weights per region and lead day; replayed causally from the pair logs every 6 h into `data/experts.json`
   (not published), day sums in `experts/` on the history branch (kept beyond 35 days). Constants start as SEA-HAF's; once a
   week `scripts/fit_experts.mjs` fits them on the earlier two thirds of the scored days and they are used only when the later
   third is better (lower RMSE, at least as many high hours caught, false-alarm ratio no larger; owner 16 Dec 2026); don't
   set them by hand. Silent: judged with the Kalman replay (28 Dec 2026) by high hours caught, false-alarm share and RMSE; using it on the
   page goes to the owner.
6b. **Storm tracks are the official ones, shown as issued** (owner, 15 Dec 2026: "ใช้เส้นทางพยากรณ์ทางการ" rather than a tracker of
   our own on the ECMWF pressure): `scripts/storms.mjs` reads JTWC and NHC (public domain, no key) into `latest.json` "storms";
   the page draws them (`drawStorms`). Don't move, smooth, extend or re-rate them; a track of our own or another agency (JMA,
   TMD) is a new method and goes to the owner first.
6c. **Fires and composition are shown as given** (owner, 15 Dec 2026, "1-3"): the fire layer is NASA FIRMS VIIRS detections of the
   last 24 h as reported (`scripts/fires.mjs`, secret `FIRMS_MAP_KEY`; skipped without it; its texts name only the satellites whose newest detection is under 12 h old, `satStatus`, and the run warns when one falls silent), the place panel's composition is
   GEOS-FP's own species shares (`publishSpecies` in `scripts/geos_global.mjs`; nitrate and other aerosol fall in "carbon and
   other") and its accuracy section is `score.json` as scored (raw model, the region of `scripts/score.mjs`, whose `REGIONS`
   the page copies as `SC_REGIONS`, tested). None of them feeds the model or a correction; using fires in the forecast is a
   new method and goes to the owner first.
7. Scores (`pairs.mjs`, `score.mjs`): logs on the branch `history` (35 days). A change to the model, a correction or a threshold
   is judged on them (bias, RMSE, high days caught and false alarms) before it is made; report the test.
8. `data/` is not committed (Actions cache). Don't change the cache path lists: the cache version depends on them, so the next
   run starts with no data (it happened on 14 Dec 2026 and the site went out without a model). The build step publishes nothing
   unless `data/latest.json` has a model run whose folder exists.
8b. The hourly run is started by `.github/workflows/clock.yml` (owner, 14 Dec 2026: GitHub's schedule did not fire in this
   repository): a chain that waits for minute 23, starts `update.yml` if none began in the last 20 minutes and `aod.yml` once a
   day, then starts itself again. If no update run began for two hours, the chain is broken: dispatch `clock.yml` once.
9. Check before committing: `for f in scripts/*.mjs; do node --check "$f"; done && node --test scripts/*.test.mjs`.
10. Commits and PRs: no model name and no Claude co-author line. Sign with
   `Co-Authored-By: SEA-HAF <noreply@sea-haf.pages.dev>`.
