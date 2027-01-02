# FAH Global (sea-haf-gb)

**FAH** (Thai ฟ้า, sky): **F**orecast of **A**ir quality, **H**ourly, a global hourly PM2.5 forecast (named by the owner on
15 Dec 2026; until then "SEA-HAF Global"). "SEA" (Southeast Asia) did not fit a world map, and "HAF" (Hybrid Air-quality
Forecast) would claim more than this system does: days 1–3 are corrected with the stations (since 28 Dec 2026), days 4–5 are the raw model. Address: https://fah-global.pages.dev
(Cloudflare Pages project `fah-global`, since 15 Dec 2026). The old address https://sea-haf-gb.pages.dev serves only a move
page (`redirect/`): it sends the visitor on and hands this browser's settings (places, theme, language) over in the URL
fragment, which no server sees; the data paths answer 301. The repository keeps the name sea-haf-gb.

A light global PM2.5 map: the newest **NASA GEOS-FP** 5-day forecast of surface PM2.5 on one page, plus the latest
**OpenAQ** station values. It is the world-wide companion of [SEA-HAF](https://sea-haf.pages.dev), which covers mainland
Southeast Asia with corrected forecasts.

แผนที่ PM2.5 ทั้งโลกแบบเบา: พยากรณ์ PM2.5 ผิวพื้น 5 วันจากแบบจำลอง NASA GEOS-FP รอบล่าสุด และค่าล่าสุดของสถานีตรวจวัดจาก OpenAQ
เป็นหน้าคู่ของ SEA-HAF ซึ่งครอบคลุมเอเชียตะวันออกเฉียงใต้ภาคพื้นทวีปด้วยค่าพยากรณ์ที่ปรับแก้แล้ว

## What is shown

- **Home** (owner, 14 Dec 2026, as on SEA-HAF; phones open on it, wider windows on the map; the house button switches): my location
  (the browser's, kept only in this browser, rounded to 0.001°) or My place in large type: the NowCast AQI (or the hourly
  µg/m³) of the current hour with its US EPA band and advice, the 1-h value and the 24-h mean, the nearest OpenAQ station,
  the next 24 h every 3 h, the ECMWF weather of the hour (temperature, rain, wind, humidity, the NWS heat index), and the next
  3 days as 24-h means. The same values and sources as the place panel; nothing new is computed.
- **Model:** GEOS-FP `inst1_2d_hwl_Nx`, variable `pm25` (total reconstructed dry PM2.5: dust, sea salt, black and organic carbon, sulphate, nitrate, ammonium; kg/m³, shown in µg/m³), 00 UTC
  run, hourly values (the value at each whole hour, not a mean), 123 steps on the page (22 UTC the day before to 00 UTC on day 6),
  243 kept for the scores (10 days). Until 14 Dec 2026 the page showed the 3-hour means of `tavg3_2d_aer_Nx` (owner's change to
  hourly). Read through NASA's OPeNDAP server (no key) at GEOS-FP's own 0.25° × 0.3125°; the world map uses every second point,
  0.5° × 0.625° (361 × 576 cells).
- **Stations:** OpenAQ v3, the latest PM2.5 value of each location, kept if at most 3 h old and between 0 and 1000 µg/m³.
  Values are shown as the providers report them (different averaging times and instruments, including low-cost sensors).
- **Colours:** the US EPA AQI breakpoints for PM2.5 (2024 revision): 9.0 / 35.4 / 55.4 / 125.4 / 225.4 µg/m³. These are set
  for 24-h means; an hourly model or station value only indicates the band.
- **AQI numbers (owner, 14 Dec 2026), the US EPA way:** a day shows the AQI of its 24-h mean (days with at least 18 hours in
  the forecast); an hour (the place's big number, the chart, the city strip, the ranking, My place) shows the NowCast AQI, the
  last 12 model hours weighted as AirNow does. The map itself colours each hourly value. In the µg/m³ unit the numbers are the
  hourly model values, and the chart of a place draws the WHO 2021 guideline for the 24-h mean (15 µg/m³).

- **Weather of a place (owner, 14 Dec 2026):** the place panel shows the 2-m temperature and the rain of each hour from
  ECMWF IFS HRES (9 km, hourly) through the Open-Meteo forecast API (`models=ecmwf_ifs`, the weather model SEA-HAF uses), fetched
  by the page for the place opened only (no key, nothing in the pipeline, not on the map); the day cards add the day's highest /
  lowest temperature and rain. Raw model; Open-Meteo adjusts the temperature to the height of the point.

- **Rain, temperature and wind layers (owner, 14 Dec 2026):** Layers → Map layer. ECMWF IFS HRES open data (CC BY 4.0), the newest
  complete 00/12 UTC run, 0.25° (about 28 km), every 3 h to 144 h (`scripts/ecmwf_global.py`, `w/<run>/`: one byte per cell,
  temperature in 0.5 °C, rain as 40·√(mm/h), 10-m wind components u, v in 0.5 m/s; the map colours the speed and moving lines follow the wind; arrows instead with reduced motion). The temperature is interpolated in time to the hour shown; the rain is the mean
  rate of the 3 h holding it. Raw model; the place panel keeps the hourly 9-km values from Open-Meteo.

- **Weather observations, logging only (owner, 14 Dec 2026: correct everything with measurements):** each hour
  `scripts/wxobs.mjs` reads the METAR reports of the world's airports (Aviation Weather Center cache, no key) and logs each new
  report beside the ECMWF layer values at the airport (`wx/wxpairs-*.csv.gz` on the branch `history`: temperature, wind, rain
  where reported). A correction of the weather is fitted and tested on these logs before it is proposed; nothing uses them yet.

## Limits

- Days 1–3 are corrected with the stations nearby ("Measured correction" below); farther than 300 km from every station, in the
  regions where the daily check finds no gain, on the 9-km test grid and from day 4 the values are the **raw** model.
- A model cell is about 55 × 70 km at the equator: it cannot show a single town, valley or road.
- OpenAQ coverage is uneven; regions without stations show the model only.

## Keeping the load small

The page loads only what the viewer is looking at:

| What | When | Size |
|---|---|---|
| `index.html` | first load | ~253 KB (~78 KB compressed) |
| `geo/w110.json` (coasts and borders, Natural Earth) | first load, kept 30 days | 72 KB (~30 KB compressed) |
| `geo/w50.json` (the same, finer) | at zoom 5 and closer, kept 30 days | 547 KB (~200 KB compressed) |
| `geo/places.tsv` (the search box's places: 35 010 lines, GeoNames and the Thai provinces and districts; `scripts/places.mjs`) | once, when the search box is first typed into, kept 30 days | 1.1 MB (~490 KB compressed) |
| fonts Inter and Noto Sans Thai (Google Fonts; text shows first in the system font) | first load, kept by the browser | ~50–100 KB |
| `latest.json` (run, times, station index, storm tracks, fire summary) | first load, then every 3 min while the page is in view (with `build.txt`, a few bytes) | ~5 KB on 19 Dec 2026 (more with active storms; ~2 KB compressed) |
| one map step `g/<run>/sNN.bin` | the step shown (and the next one, prefetched) | ~95 KB (already deflated) |
| the 11 map steps before the one shown | in the AQI unit (the default), for the NowCast of the city strip, the ranking and My place | ~1.05 MB on the first load, then one new map per hour stepped |
| `ds/x.json`, `ds/fit.json` (the 9-km tile list and the fit) | first load | ~7 KB (~2 KB compressed) |
| one 10° tile `g/<run>/t/<ty>_<tx>.bin` (all 123 steps) | when a point is clicked | a few to tens of KB |
| native tiles `g/<run>/n/<ty>_<tx>.bin` (28 km) | at zoom 5 and closer, the tiles in view, at most 16 | tens of KB |
| one 30° station region `st/<ry>_<rx>.json` | at zoom 5 and closer | a few KB |
| `corr/b.bin` (the measured correction: one byte per native cell) | first load, and when a new one is made (hourly) | ~60 KB (already deflated) |
| `score.json` (the raw model's scores) | once, when a place is opened | ~35 KB on 23 Dec 2026 (~9 KB compressed; grows as lead days 7–10 fill) |
| `g/<run>/sp.json`, `g/<run>/sp/<ty>_<tx>.bin` (PM2.5 composition of a 10° tile, every 3 h) | when a place is opened | ~1 KB + up to ~30 KB |
| `fires/w.json` (fires of 24 h on 1° cells), `fires/t/<ty>_<tx>.json` (each detection) | only with the fire layer on: below zoom 6 / from zoom 6 the tiles in view, at most 16 | tens to hundreds of KB |

The page updates itself, as SEA-HAF does: every 3 minutes while it is in view (and when it comes back into view or goes
online) it reads `build.txt` and `latest.json`. A new page version reloads the page; a new GEOS-FP run, new station data or a
new ECMWF run are loaded in place, keeping the hour chosen, the place panel and the map view; at a new hour "now" moves on.

Each cell is one byte, `round(8·√PM)` (255 = missing), deflated. The error is at most half a step: ±0.06 µg/m³ at 1 µg/m³,
±0.6 at 100. The largest code is 254: a model value above 1008 µg/m³ is stored and shown as 1008 (run of 30 Dec 2026: one cell in
northern Alberta reached the limit on the map; the run's highest value on the 28-km grid was 1891).

- **Storm tracks (owner, 15 Dec 2026: the official forecast tracks):** Layers → Storm tracks (on by default). Each hour
  `scripts/storms.mjs` reads the warnings of the Joint Typhoon Warning Center (JTWC: western North Pacific, North Indian Ocean,
  southern hemisphere; the RSS feed and each warning's `.tcw` file) and of the National Hurricane Center (NHC with the Central
  Pacific Hurricane Center: Atlantic, eastern and central Pacific; `CurrentStorms.json` and the forecast/advisory text); NHC is
  used where both have a storm. The map draws them as issued: the past track (JTWC's own; for NHC the positions of its
  advisories, kept 14 days), the forecast positions to 5 days (dashed), each point coloured by its 1-min sustained wind on the
  Saffir–Simpson scale, and the largest radius of 34-kt winds at the warning position. Nothing is computed or changed by us;
  national services (in Thailand the TMD, which follows the 10-min winds of RSMC Tokyo) may differ in wind and category. A
  source that fails keeps its last warnings while they are under 24 h old. The tracks ride in `latest.json` (a few kB).
- **Active fires (owner, 15 Dec 2026):** Layers → Active fires (off by default). NASA FIRMS VIIRS 375 m detections of S-NPP,
  NOAA-20 and NOAA-21 in the last 24 h (low confidence left out), read at most once an hour by `scripts/fires.mjs` (secret
  `FIRMS_MAP_KEY`). Below zoom 6 the counts per 1° square, from zoom 6 each detection coloured by its fire radiative power.
  Shown as reported; not used by the model. The layer's texts name only the satellites that deliver (owner, 21 Dec 2026): one
  whose newest detection is 12 h old or more counts as not delivering ("NOAA-21 only; NOAA-20, S-NPP: no new data"), whether
  FIRMS answers with nothing or with the same old set; the run warns once a day for a week when a satellite falls silent
  (`data/fires-sat.json` keeps each satellite's newest detection; `sat` in the "fires" part of `latest.json`). 12 h because a
  healthy VIIRS is never that late: an orbit takes 101 min and FIRMS publishes within about 3 h (NOAA-21 on 21 Dec 2026: newest
  detection 0.9 h old, no gap above 1.6 h in 24 h). On 21 Dec 2026 only NOAA-21 delivered (about 27–37 thousand detections a
  day against about 85 thousand with three satellites), so fewer fires are seen until the other two return (the three fly the same early-afternoon
  and night orbit some 25–50 min apart: a place is now passed about twice a day instead of about six times).
- **Place panel:** besides the forecast, the weather and the nearest station, how the raw model did in the place's region (from
  `score.json`: bias, RMSE, hours above 35.4 µg/m³ caught and false alarms at the lead day shown; the world when the region has
  fewer than 200 pairs) and what the model's PM2.5 is made of at the hour shown (GEOS-FP species every 3 h on the 0.5° grid:
  dust, sea salt, sulphate as ammonium sulphate, and carbon and other; nitrate is not split out). Both are model facts, not
  measurements.

## Pipeline

`.github/workflows/update.yml` runs every hour (Node 22, no dependencies; one Python step, `scripts/ecmwf_global.py`, which
installs `pygrib` to read the ECMWF GRIB files). It is started by `.github/workflows/clock.yml`: a chain that waits for minute
23, starts the update unless one began in the last 5 minutes, starts the daily AOD workflow after 05 UTC and then starts itself
again (GitHub's own schedule fires only in some hours in this repository). In the order of the workflow:

1. `scripts/geos_global.mjs` builds the newest complete 00 UTC run once (it is skipped while that run is already built; the
   run is read in 31 requests, each asked for up to 6 times, 30 minutes at most, and the parts already read are kept in
   `data/state/parts/<run>/` (hourly cache, not published) so that the next hourly run asks only for the rest: 1 Jan 2027), and
   `scripts/ecmwf_global.py` the newest complete ECMWF run of the weather layers; `scripts/wxobs.mjs` logs the METAR reports;
2. `scripts/storms.mjs` reads the official storm tracks (JTWC, NHC) into `latest.json`, `scripts/fires.mjs` the FIRMS fires (secret `FIRMS_MAP_KEY`); `scripts/stations.mjs` fetches the OpenAQ latest values (secret `OPENAQ_API_KEY`), `scripts/pairs.mjs` logs them beside the model (below), and `scripts/held_shadow.mjs` runs the two-layer shadow test;
3. the new logs are pushed to the branch `history`; `scripts/bias_field.mjs` makes the measured correction from them; every 6 h `scripts/score.mjs` (with the station check) and
   `scripts/experts.mjs` run on them, once a day `scripts/fit_downscale.mjs`; the data cache is saved and
   `scripts/downscale.mjs` writes the 9-km tiles;
4. the site (`index.html` + `data/`) is deployed to the Cloudflare Pages project `fah-global` (the old project `sea-haf-gb` keeps the move page) (secrets `CLOUDFLARE_API_TOKEN`,
   `CLOUDFLARE_ACCOUNT_ID`). `data/` is carried between runs in the Actions cache and is not committed.

Local preview with invented data: `node scripts/demo.mjs`, then serve the folder (`npx serve .` or similar).
Tests: `node --test scripts/*.test.mjs`.

## Scores against the stations

Every hour `scripts/pairs.mjs` puts each new OpenAQ value beside the GEOS-FP value at the station (bilinear on the model's own 0.25° × 0.3125° grid; the first logs of 13 Dec 2026 took the 0.5° map cell and are no longer scored) and time in the runs kept
in the cache (the newest 11: lead days 1–10; the page shows days 1–5, days 6–10 are only scored), and the workflow adds the file to the branch `history` (`pairs/pairs-YYYYMMDD-HH.csv.gz`,
last 35 days). Every 6 h `scripts/score.mjs` scores them by region and lead day into `score.json` (published; the place panel shows the hourly part): bias, RMSE and correlation of the hourly pairs, and of the 24-h means (station-days with at least 18 hours) the high
days above 35.4 µg/m³ caught and missed and the false alarms. The lead day is counted from when the run was available (test,
owner 19 Dec 2026): day 1 is hours 1–24 after the run came out (the end of the hour of the first pair log holding it; the 00 UTC
run is built about 13 UTC), day 2 hours 25–48, and so on, so the daily score of day 1 has whole 24-h windows (until then the UTC
calendar day from the run's 00 UTC was used, and day 1 held only the hours after about 13 UTC: 63 station-days against 35,172 on
day 2 on 19 Dec; with the new count 27,829 and 29,716). The place panel names the lead day the same way, from the run's build
time in `latest.json`. Rerun any time with `node scripts/score.mjs <folder>` on a copy of
the branch. The station values are taken as reported (low-cost sensors and reference monitors mixed), so the scores describe
the model against what the page shows beside it, not against reference monitors only.
The same run warns when the stations of an area stop arriving (`dropouts` in `score.mjs`, logging only, 25 Dec 2026): a 10° box
that usually has at least 20 stations and now has fewer than half, counted over the 6 h that ended 3 h before the newest log
against the median of the same 6 h on the 3 days before. On the logs of 14–25 Dec 2026 it speaks only in four real gaps
(India 23–24 Dec, when about 500 of 580 stations were missing for 30 h; northern and central Mexico from 24 Dec; Colombia 20–21 Dec;
northern Japan 19–21 Dec) and never on the ordinary hour-to-hour changes; nothing on the page or in the scores depends on it.
It tells when a gap begins, not how long it lasts: once the same hours of two of the three days before lie inside a gap themselves, the
usual number is the gap's own and the warning stops while the stations are still missing (India again from 25 Dec 06 UTC, about 50 of
510 stations an hour: warned at the four scorings from 25 Dec 15 UTC to 26 Dec 09 UTC, silent from 26 Dec 21 UTC).

**Station check (test, owner 19 Dec 2026).** `scripts/qc.mjs`, run with the scores, compares each station with its neighbours
(other stations 0.2–50 km away, at least 3), never with the model. A station-day is suspect when in the 7 days ending that day
its daily median differed from the neighbours' median by more than a factor 3 and more than 15 µg/m³ on at least 3 days (higher
or lower), or (that day only; owner, 21 Dec 2026) its daily median jumped to more than 10 times and more than 50 µg/m³ above both the
neighbours' median and its own median of the other days within 6 days (at least 3), or it read 1 µg/m³ or less all day while the neighbours' median was above 30, or its position is impossible ((0, 0), or
south of 60° S with latitude and longitude swapped onto a place of the search list). The scores leave suspect station-days out, and so do the fits and shadow tests (owner, 20 Dec 2026: the downscaling fit, the expert replay and its fit, the Kalman replay; the HELD shadow skips the marked stations);
the page still shows the station, marked "suspect" (dashed dot, a note in the popup, the place panel and Home). Logs of 14–19 Dec
2026: 92 of 10,043 stations suspect on 19 Dec (Europe 27, North America 26, South Asia 18, Africa 7, Southeast Asia 6, Middle
East 4, North & Central Asia 3, Antarctica 1), among them every station of the daily check's hand list except one Beijing sensor with too few neighbours;
none in Bishkek, Karaganda, Khujand, Strumica, Sofia or Bucharest, and none of the UK sensors that report whole numbers.

Spike hours (owner, 22 Dec 2026). A fault shorter than half a day does not move the daily median. At a station with a suspect day at
most 7 days before or after, the scores, fits and shadow tests therefore also leave out each hour that reads more than 10 times and
more than 100 µg/m³ above both the median of its neighbours at that hour (at least 3) and its own median of the other hours within
72 h (at least 24). Logs of 14–22 Dec 2026 (1.19 million station-hours with 3 neighbours): 32 hours of 5 stations, among them the 8
hours of 21 Dec at Cambridge. Day-1 hourly RMSE: Europe 26.01 → 25.84, North America 13.70 → 13.60, world 31.90 → 31.85; no hour above
35.4 µg/m³ that the model had caught is lost. The same limits at every station would take 139 hours of 63 stations, many of them
rising and falling over hours as smoke from a fire nearby does, so they are not used there. The page still marks stations by day.
Which stations count as faulty for this rule is judged on the complete UTC days only (owner, 23 Dec 2026): judged with the running day,
the verdict on one station (6552072, Papendrecht) came and went between runs and the count moved between 21 and 44 hours. It can still
change from one day to the next, until the 6 days after a jump are over.

Stuck hours (owner, 23 Dec 2026). At least 12 reports in a row with exactly the same value above 100 µg/m³ (no gap over 24 h) are left
out of the scores, fits and shadow tests at every station; no neighbours are needed. Logs of 14–23 Dec 2026: 80 reports in 4 runs of 3 stations,
each checked by hand: 8148 (Oaxaca, 987.0 since 21 Dec, no neighbour within 50 km), 50 (Delhi, 213 and 102) and 6551496 (Delhi, 132.1),
the last two while 99 neighbours went up and down. Both changes together, day-1 hourly RMSE: North America 14.46 → 12.94, world 31.91 → 31.67,
Europe 24.95 → 25.16 (the hours of Papendrecht are back in); 50 hours above 35.4 µg/m³ counted as caught were a stuck Delhi value. Repeated values
of 54–93 µg/m³ are common at Indian monitors that report whole numbers and are left in. A run shorter than 12 is not caught
(6986, near Delhi: 997 for 9 reports on 20 Dec). The page marks such a
station "suspect" too (code `s`; owner, 24 Dec 2026) while it still reports the stuck value: the scores (every 6 h) write the stations and
values to `qc.json`, and the mark goes in the first hourly run with another value. The HELD shadow skips it like the other marked stations.

One-day jump rule, tested on the logs of 14–21 Dec 2026 (64,247 station-days with 3 neighbours; the example was OpenAQ 4019582,
Cambridge UK: 0 all week, 140–535 µg/m³ for 17 h of 20 Dec while its 8 neighbours had a median of 6, then 0 again). It adds 6
station-days of 6 stations, all checked by hand: Cambridge; Canoga Park, California (3–7 µg/m³ with single reports of 721 and
875; 284 neighbours, none above 48); Easton, Pennsylvania (132–508; the 3-day rule takes it two days later); Englewood,
Colorado (100–216 for 16 h, 88 neighbours with medians of 7 or less, the nearest at 3 km reading 5); Papendrecht, Netherlands
(483 falling smoothly to 1 in 18 h, then 239–410; the neighbour at 3 km read 7); Salem, Oregon (a step from 13 to 117, then
63–86 for 12 h; the neighbour at 1 km read 3). Four are instrument faults; the last two are a fault or a source at the
sensor itself, seen by no neighbour 1–3 km away. None is in a pollution episode: of the 1,999 station-days with a median above
100 µg/m³ the rule takes 3 (Cambridge, Englewood, Easton), none in South Asia, Central Asia or the Balkans. Scores with and
without it: 97 of 1,402,850 pairs more left out; day-1 hourly RMSE world 31.92 → 31.86, Europe 27.09 → 26.86, North America
13.56 → 13.40; hours above 35.4 µg/m³: 67 fewer misses, hits and false alarms unchanged, POD and false-alarm ratio the same to
two decimals in every region. Variants that failed the hand check and were not used: against the neighbours alone (also
takes Teplice, Czechia, 33–52 µg/m³ every day in its basin with its 3 neighbours 32–41 km away); a factor 5 and 30 µg/m³
(takes a Yerevan station at 346 µg/m³ in an episode one neighbour shared); a factor 3 and 15 µg/m³ (48 days, mostly real
local smoke that neighbours partly share); a low-side jump (takes Almaty's foothill stations on days when their nearest
neighbours read low too). A fault shorter than half a UTC day's reports is caught only by the spike-hour rule above, at stations already found faulty.
The test covers 8 days of December; `score.mjs` lists the jump days in its log, to be looked over again when the logs span the burning season.

### Multi-level experts (silent test)

`scripts/experts.mjs` (owner, 16 Dec 2026) replays, from the same pair logs, an ensemble of bias experts at seven levels: the
station Kalman filter, the station's mean log error of the last 7 days, the same by local time of day, the 1° and 5° squares
(3 days), the region and the world (7 days); each mean shrunk toward 0 by n/(n + 20). They are combined with SEA-HAF's
fixed-share exponential weights (eta 2, share 0.05; one set per region and lead day, updated daily on the forecasts verified
the day before) and the combined correction is limited to a factor of 2. These constants are SEA-HAF's to start with; once a
week (03 UTC run, from 14 full scored days on; the hours after the warm-up and the day still running do not count) `scripts/fit_experts.mjs` fits them (Kalman Q, R and fade, the shrinkage, eta, share
and limit) on the earlier two thirds of the scored days and keeps them only where the later third, which the fit did not see,
has a lower RMSE, at least as many hours above 35.4 caught and no larger false-alarm ratio (`data/experts-fit.json`). Causal like the Kalman replay; the first 7 days of
logs only train. Every 6 h it writes `data/experts.json` (not published) and the day sums of complete days to `experts/` on the
branch `history`. Nothing on the page uses it; it is judged on high hours caught, false alarms and RMSE before any use.

## Measured correction (days 1–3)

On the page since 28 Dec 2026 (owner). `scripts/bias_field.mjs`, every hour: each station has a Kalman-filtered log ratio of measured to model PM2.5,
((obs + 1) / (model + 1); `kalman_replay.mjs`), from the pair logs without the suspect stations and hours of `qc.mjs`. The station values are
spread over GEOS-FP's own cells with the weight (e^(−d/100 km) + 10 · e^(−d/20 km)) · (1 − (d/300 km)²), pulled to 0 where the weights are
small (+0.5) and 0 beyond 300 km. The page shows (v + 1) · e^(b · fade) − 1, fade = e^(−h/48 h) from the newest measurement, to 72 h, 0 from 84 h.
Maps, place values, Home and the ranking use the same field; "Raw model" under Map options shows the model alone. It is not used on the 9-km
grid (that grid adds sub-cell detail the field already carries near stations), and Auto stays at 28 km while the correction is on.

**Daily check** (`data/state/corr-gate.json`): a causal replay of the last 14 days, one issue a day at 12 UTC, each station judged by the field built
without it and without the stations within 1 km. The correction is on the page only while the world's RMSE is lower and its ETS above 35.4 µg/m³ no
lower; the stations of a region failing the same test, or with under 5,000 pairs, are not used, so it stays raw except within 300 km of the
next region's stations (28 Dec 2026: 204 cells of Central America south of 15° N and 299 cells outside every region were still changed that way).
If the logs cannot be read the last field stays 6 h, then the page is raw. The page itself shows the raw model, and says so, when it cannot
load the field or the field's newest measurement is over 12 h old.

Test on the logs of 17–28 Dec 2026, stations left out, raw → corrected: day 1 RMSE 31.7 → 24.5 µg/m³, high hours caught 63 → 70 %, false-alarm ratio 0.40 → 0.26;
day 2 32.2 → 27.6; day 3 32.0 → 29.0. RMSE fell in every region. ETS fell in South & Central America (off). In Africa, East Asia and Southeast Asia fewer
high hours are caught (89 → 84 %, 84 → 70 %, 40 → 38 %) for far fewer false alarms (0.53 → 0.45, 0.66 → 0.53, 0.73 → 0.68), ETS higher. Leaving out the stations
stuck at 0 (24 values in a row) changed nothing (RMSE 28.191 → 28.194, ETS equal), so there is no such rule. `--test` reruns the variants.

Rules tested on the logs of 14–29 Dec 2026 (the last one to 30 Dec) and not used (owner asked for the test, 29 Dec 2026; days 1–3, high is above 35.4 µg/m³,
places left out of the field, 13 issue days):
- *Lone stations.* Where one site gives at least 90 % of the weight and its bias is 2 or more in log (6,323 station-hours at 39 stations; stations
  that read zero themselves do not judge), the field as it is: RMSE 126.5 → 106.4 (raw → corrected), ETS 0.10 → 0.51. Limiting such a station's bias to 2, 1.5 or 1
  gives RMSE 111.4, 115.7, 119.5 and ETS 0.44, 0.31, 0.20; more shrinkage (λ 1 or 2) 107.7 and 109.8; leaving it out is the raw model.
  Leaving out stations with 1 µg/m³ or less in every report of 24 h (at least 12): beside such stations (19 judging) RMSE 18.2 → 28.5. In
  most places the neighbours of a zero-reading station read low too. A single faulty station can still bend the field around it: no
  neighbour can show that there.
- *Spike hours at every station* (more than 10 times and 100 µg/m³ above the neighbours at that hour and the station's own last 72 h):
  426 hours of 147 stations. World RMSE of the corrected values 27.213 → 27.209; where the field changes by more than 0.05 (17,797
  station-hours) 33.31 → 32.37 and ETS 0.226 → 0.233, but high hours caught 0.617 → 0.601. In 37 of the hours a neighbour read over 30 % of
  the value and in 80 the model was high too, so some are real smoke. Only stations whose own median was 1 µg/m³ or less
  (49 hours of 21 stations, among them Dunedin 4844158): no change of the field's scores.
- *Stations at 0 while the model is not* (owner asked for the test, 30 Dec 2026; logs of 14–30 Dec, 14 issue days, 0 or at most 1 µg/m³ in every report
  of the last 24 h, 48 h, 5 or 7 days, the model's mean over the same hours above 0, 10, 20 or 35.4 µg/m³; stations in a run of 24 such reports
  do not judge). World RMSE 28.500 → 28.500–28.506, ETS equal, for every variant. Where the field changes by more than 0.05, with 0 for 24 h
  and the model above 20 (19 stations, 77 judging): raw 27.4, corrected 15.1, with the rule 21.3, ETS 0.043 → 0.026; most of that is one
  site, Beijing 6385968, whose neighbour 2 km away read 17 µg/m³ on average where the model had 108 (29 as corrected). In most regions the
  field that uses the zero readings is the better one, because the model is too high there; Europe gains a little (RMSE 12.4 → 12.1, model above 10).
  0 for 5 or 7 days: no difference that the days can show. Only two stations read 0 for 5 days with the model above 20: 3400949 (Gobi) and
  4851440 (Inner Mongolia). No other station lies near enough to judge the field there, so neither the field nor the raw model can be
  checked; they are watched by hand.

## Finer grids: 28 km and 9 km (test)

The grid buttons (Auto, 55, 28, 9 km) stay; "Auto" is the default (owner, 14 Dec 2026): 55 km for the world; at zoom 5 and
closer the 9-km downscaling while its daily fit passes its leave-one-region-out test (`ds/fit.json` "used"), otherwise GEOS-FP's
own 28-km cells. Every layer is painted smooth, as on SEA-HAF: the values are interpolated bilinearly between cell centres at
every second pixel and then coloured, so band edges are curves rather than cell blocks (the values in the panel stay the cell's).

Below the 55-km world map the page can show, at zoom 5 and closer, GEOS-FP's own 0.25° × 0.3125° cells (28 km; files
`g/<run>/n/<ty>_<tx>.bin`, one per 10° tile, with a margin of one cell) or a **9-km downscaling (test)**: each model cell is
split into 3 × 3 cells, the value is the bilinear model value × a factor `exp(Σ β x)` (kept within 0.5–2), where `x` are the
cell's sub-grid anomalies (the cell minus the mean of the 7 × 7 cells around it) of

- population density, ln(1 + people per km²): GHS-POP R2023A, epoch 2020, 30″ (European Commission JRC, CC BY 4.0);
- surface elevation in km (sea 0): ETOPO 2022, 60″ (NOAA NCEI);
- night lights: VIIRS Black Marble from NASA GIBS (satellite; brightness up to 60 of 255 is the ground itself, deserts and ice, and is
  taken as no light).

`scripts/build_cov.py` (workflow "Static covariates", run once) puts them on the fine grid in `data/static/`;
`scripts/downscale.mjs` writes the anomaly tiles (`ds/x/`). `scripts/fit_downscale.mjs` fits β once a day, for local day and
night apart, by ridge regression of ln(obs + 1) − ln(model + 1) on the anomalies (one mean per station, the last 14 days of
pairs), and tests it by leaving out one region at a time (over the left-out regions: a lower RMSE than the interpolated model,
at least as many hours above 35.4 µg/m³ caught and no larger false-alarm share). Downscaling and accuracy are two parts (owner,
14 Dec 2026): the 9-km grid always shows the fitted β, so it carries the sub-grid detail; the test result is shown beside it
(`ds/fit.json`, `used`) and decides only whether "Auto" uses 9 km.

Weather at 9 km (owner, 14 Dec 2026; a test, not checked against measurements yet): with the 9-km grid chosen, temperature,
rain and wind take the ECMWF 0.25° value interpolated to each 9-km cell and adjust it to the terrain with the MicroMet
relations (Liston & Elder 2006, J. Hydrometeorol. 7, 217–234). Δz is the cell's ETOPO height minus the 0.25° cell means
interpolated to it (standing in for the model's orography): temperature − 6.5 °C/km × Δz (the lapse rate SEA-HAF uses);
rain × (1 + χΔz)/(1 − χΔz) with the monthly χ of Thornton et al. (1997), |Δz| ≤ 1.8 km (derived for mountains outside the
tropics, so the rain detail is the weakest of the three); wind speed × (1 + 0.5 Ωs + 0.5 Ωc), Ωs the slope along the wind
(up the slope > 0) and Ωc the curvature (ridges > 0), each scaled to −0.5..0.5 by their 99.9th percentiles; the direction is
kept. **Rain: off since 15 Dec 2026 (owner)**, after a test against the 6- and 12-h rain amounts of the SYNOP reports
(2,235 stations, mostly Europe and East and Southeast Asia, 00 UTC runs of 20 Nov–12 Dec 2026, lead days 1–2, 316 thousand pairs):
the elevation factor made the error on ln(R + 0.2) significantly larger (station bootstrap, 95 % +0.0004..+0.010) and the CSI
no better; where the station stands above the 0.25° cell ECMWF was already too wet (sum ratio 1.2) and the factor took it to
1.6 with more false alarms. The 9-km rain is the ECMWF value interpolated, as at 28 km; retest in a rainy season before any use.
`scripts/terrain.mjs` (called by `scripts/downscale.mjs`; made to rebuild only when `data/static` changes, but rebuilt in every
run, about 10 s, because the step runs after the data cache is saved, so `data/ds/x` and `data/ds/z` are never in it) writes the tiles
`ds/z/` (Δz, slope east and north, curvature) and `ds/z.json`; the page loads only the tiles in view at zoom 5 and closer.
SEA-HAF found the MicroMet wind adjustment changed nothing measurable at its SYNOP stations; the METAR logs (`wx/`) are where
the temperature and wind detail can be tested here. The intercept (the model's
mean bias) is never applied: the factor only spreads the model's value inside its cells.

A fourth input is under test: satellite aerosol optical depth. Once a day (`.github/workflows/aod.yml`, started by the clock
after 05 UTC) `scripts/viirs_aod.py` averages the NOAA JRR-AOD 550 nm retrievals of NOAA-20 and NOAA-21 (high and medium
quality, the granules of one UTC day, NOAA Open Data Dissemination on AWS, no key) on the fine grid into `aod/aod-YYYYMMDD.bin`
on the branch `history` (35 days; each run looks 3 days back, so a day that could not be built is tried again on the next two).
The 4-input fit uses the anomaly of the mean of the 10 days before each station-hour's UTC day
(the page's tiles: the 10 days before today), and the AOD is kept only where the 4-input fit beats the 3-input fit in the same
leave-one-region-out test (lower RMSE, at least as many high hours caught, no larger false-alarm share); `ds/fit.json` "aod"
holds that result.

## Two-layer shadow test (not published)

A two-layer post-processing of the GEOS-FP PM2.5 (owner requests, 14 Dec 2026), run only as a shadow test, so the page and its
load do not change (`scripts/held.mjs`):

- **Layer 1, speciated base.** The run's pm25 is split into four groups: dust (dusmass25), sea salt (sssmass25), inorganic
  (1.375 × so4smass, as ammonium sulphate) and carbon (the rest, never below 0), scaled so the four add up to pm25. The groups
  are re-weighted, `base = Σ w_k c_k`, with weights [carbon, inorganic, dust, sea salt] fitted in square-root space
  (Gauss-Newton, row weights 1/√(stations of the region) so no region dominates, ridge 0.5 toward 1) within physical bounds:
  *natural* (carbon and inorganic fixed at 1; dust and sea salt 0.25–1), *anthro_floor* (the default: carbon and inorganic
  1–1.75, never below the model, dust and sea salt 0.25–1) or *free*. The weights are used only while a leave-one-region-out
  test beats the raw model (pooled held-out regions: lower RMSE, no fewer hits, no larger false-alarm ratio, no lower CSI above
  35.4 µg/m³; the 24-h means are reported beside it); otherwise [1, 1, 1, 1], the raw model.
- **Layer 2, species-aware HELD** (hybrid Eulerian-Lagrangian residual decomposition). At each hourly issue time t0 the log
  innovations r = ln(obs + 2) − ln(base + 2) of the stations are spread by Gaussian kernels (a 2° bucketed index) into a local
  part (σ 100 km, fading as exp(−L/24 h)) and a transported part read at the point a back-trajectory in the forecast 10-m wind
  reaches at t0 (σ 120 km, fading as exp(−L/36 h) and with the rain along the path, exp(−0.08 mm)), blended with more weight on
  transport for longer leads and where fTrans = (dust + sea salt + 0.5 × inorganic)/pm25 is high. The adjustment is bounded to
  ±1.8 in log; the decays bring it to about a tenth by 72 h and on toward 0 over days 4–5; it stops at 120 h.

The pieces:

- `scripts/geos_global.mjs` also reads dusmass25, sssmass25 and so4smass of each run (0.5° × 0.625°, every 3 h, 5 days, in
  requests of at most 10 steps, retried, within a 12-minute budget; the requests answered are kept in `data/state/parts/<run>/`
  and the next hourly run asks only for the rest) into `data/arch/<run>/sp.bin`: one byte per group fraction (the pm25 files
  are untouched; since 15 Dec 2026 the same fractions are also published per 10° tile in `g/<run>/sp/` for the place panel).
- `scripts/held_shadow.mjs` (step "HELD shadow test", after the pairs; 5-minute limit, never fails the run) writes at the
  stations, for leads hourly to 72 h and every 3 h to 120 h, HELD with every station ("op") and leaving the station itself
  out ("lso") on the raw model, and the same on the Layer-1 base ("uni_op", "uni_lso", while Layer 1 is active)
  (`data/held/shadow-*.json.gz`, 7 days), using the ECMWF winds and rain the page already has (`data/w/`). It scores each new
  station value against the earlier snapshots it verifies (lead 1–120 h, made before the value): raw, base, op, lso, uni_op
  and uni_lso, hourly and 24-h means (the 00 UTC issues), by region and lead day 1–5, with RMSE, MAE, bias, r, and hours or
  days above 35.4 µg/m³ (hits, false-alarm ratio, CSI). The day sums go to `held/` on the history branch (35 days) and their
  total to `data/held_score.json` (not published), with the gate of rule 6. It also logs the Layer-1 training rows (the
  station values at 00/06/12/18 UTC with the run and its group fractions, `data/held/sprows-*.json.gz`, 21 days) and refits
  Layer 1 once a day on the last 14 whole days (`data/held/species.json`, also copied to `held/` on the history branch).
- `scripts/kalman_replay.mjs` (offline, owner 15 Dec 2026) replays SEA-HAF's station Kalman bias (log-ratio bias, Q 0.02,
  R 0.15, P0 0.5, restart after 48 h, fade with lead e-folding 48 h; constants copied, not fitted) from the pair logs, causally
  (a run counts as issued at 12 UTC of its day; only later hours are scored), and scores raw against corrected by lead day and
  region (bias, RMSE, hours above 35.4 caught, false-alarm ratio). The pair logs are all it needs, so nothing new is logged and
  nothing on the page changes. Run: `node scripts/kalman_replay.mjs <folder of pairs-*.csv.gz>`.
- `scripts/bias_test.mjs` and `scripts/wx_test.py` (offline, 28 Dec 2026) test the measured corrections on the logs, causally and with
  the stations left out; nothing on the page changes. PM2.5, 17–28 Dec, hours above 35.4 µg/m³, lead day 1, raw → station Kalman at the
  station: RMSE 33.8 → 23.4, caught 65 → 78 %, false-alarm ratio 0.42 → 0.26; the same biases spread to a place whose own station
  is left out: 25.9, 71 %, 0.26 (day 3: 32.2 → 28.6, 61 → 63 %, 0.42 → 0.35). A table by region and hour catches fewer high hours. Not
  better everywhere: Africa and East Asia lose high hours for far fewer false alarms. Weather, 17–28 Dec, leads 7–19 h only: temperature RMSE 2.22 → 1.87 °C
  at the stations and 2.14 between them, wind 2.01 → 1.65 and 1.89 m/s. The METAR logs hold a rain amount only when it rained, so
  false alarms of rain cannot be scored on them. Run: `node scripts/bias_test.mjs <pairs folder> [--part ens]`,
  `python3 scripts/wx_test.py <wx folder>`.
- `scripts/hindcast_held.mjs` is an offline hindcast (never touches `data/`): archived GEOS-FP 00 UTC 5-day runs (the server
  keeps about 16 days) and OpenAQ archive values (S3, no key), cached in `--work`, a box or `--global` (0.5° × 0.625°, every
  3 h). Causal lead days 1–5, hourly and 24-h, per region, for M0 (raw), P1_Nat, P1_Floor (Layer 1), P3_Eul, P3_Lag, P3_HELD,
  P3_HELD_LSO (Layer 2 on raw) and Uni_Nat, Uni_Floor (HELD leaving the station out on the Layer-1 base); Layer 1 is fitted on
  the earlier runs only. The full report goes to `<work>/report.json`.

The raw model stays the forecast on the page until the logged leave-station-out scores pass over weeks and the owner decides.

## Sources and credits

- GEOS-FP: NASA Global Modeling and Assimilation Office (GMAO), https://gmao.gsfc.nasa.gov/GMAO_products/
- OpenAQ: https://openaq.org (data under the licences of the original providers)
- Storm tracks: Joint Typhoon Warning Center (US Navy / US Air Force) and NOAA National Hurricane Center / Central Pacific
  Hurricane Center (US government works, public domain)
- Active fires: NASA FIRMS (Fire Information for Resource Management System), VIIRS 375 m NRT; LANCE FIRMS, NASA EOSDIS
- Places of the search box: GeoNames cities15000 (geonames.org, CC BY 4.0, via the geonamescache package); Thai provinces and
  districts: Royal Thai Survey Department (2022) via OCHA HDX COD-AB Thailand (CC BY-IGO)
- GHS-POP R2023A: European Commission, Joint Research Centre (CC BY 4.0); ETOPO 2022: NOAA NCEI; VIIRS Black Marble: NASA (GIBS); VIIRS
  aerosol optical depth JRR-AOD: NOAA (NOAA Open Data Dissemination on AWS)
- Base map: Esri World Light/Dark Gray Canvas (© Esri, HERE, Garmin, © OpenStreetMap contributors); "Satellite": Esri World Imagery
  (© Esri, Maxar, Earthstar Geographics) with Esri World Boundaries and Places; Leaflet
