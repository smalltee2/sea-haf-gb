# SEA-HAF Global (sea-haf-gb) — project rules

Global PM2.5 map: vanilla JS + Leaflet page (`index.html`), Node 22 pipeline (`scripts/*.mjs`, no dependencies) run hourly by
`.github/workflows/update.yml` and deployed to Cloudflare Pages. See `README.md`.

## Rules

1. **Keys stay only in GitHub Secrets** (`OPENAQ_API_KEY`, `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, later an ADS key
   for CAMS). They are read from `process.env` in the workflow. Never write a key, token or password into any file, data file,
   log line or commit message.
2. **Don't turn off certificate checks** (`NODE_TLS_REJECT_UNAUTHORIZED=0`, `rejectUnauthorized: false`, `curl -k`, ...).
3. **The page's copy of the grid code must equal `scripts/grid.mjs`** (`GRID`, `encode`/`decode`, `tileOf`, `cellOf`,
   `BANDS`, `bandOf`). `scripts/grid.test.mjs` compares them; change both together.
4. **Load only what is needed.** The page must not fetch more than the shown step (+ one prefetch), the clicked tile and the
   station regions in view at zoom ≥ 5. Check the first-load size after any page change.
5. **Bilingual page:** every user-facing string has Thai and English (`T(en, th)`).
6. **Raw model, said plainly.** Values are shown uncorrected and the page says so. A correction, a blend or a second model
   is a method change: test it on logged data first and propose it to the owner.
7. Scores (`pairs.mjs`, `score.mjs`): logs on the branch `history` (35 days). A change to the model, a correction or a threshold
   is judged on them (bias, RMSE, high days caught and false alarms) before it is made; report the test.
8. `data/` is not committed (Actions cache). Don't add files to the cache path.
9. Check before committing: `for f in scripts/*.mjs; do node --check "$f"; done && node --test scripts/*.test.mjs`.
10. Commits and PRs: no model name and no Claude co-author line. Sign with
   `Co-Authored-By: SEA-HAF <noreply@sea-haf.pages.dev>`.
