# FAH Global (sea-haf-gb): instructions for AI assistants

Read and follow **`CLAUDE.md`** in this folder: it is the one rule set of this repository, for every assistant (Gemini, Claude,
Codex, ...), not for Claude only. Its section "Other AI assistants" is the short list to check before every push to main:

1. `for f in scripts/*.mjs; do node --check "$f"; done && node --test scripts/*.test.mjs` passes.
2. `index.html`: every text in Thai and English (`T(en, th)`); nothing new loaded on the first load; the copies of
   `scripts/grid.mjs` and of `scripts/score.mjs` `REGIONS` unchanged; the element ids the code uses kept; checked at 390 px in
   Thai and on a wide window, light and dark, without errors or sideways scroll.
3. No change to forecast values, corrections or thresholds without a test on the logs and the owner's decision.
4. No key, token or password in any file, log or commit; certificate checks stay on.
5. Commits: no model name and no AI co-author line; sign `Co-Authored-By: SEA-HAF <noreply@sea-haf.pages.dev>`.
