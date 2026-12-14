# Handoff: orbit experience

Last updated: 13 December 2026. Read this whole file before changing anything. It takes about ten minutes.

## 1. What this is

orbit experience measures how easy work is for **groups** of employees. It collects signals from employee apps, scores each journey (leave, pay, travel…) from 0 to 100, says why a score is low, and checks whether a fix helped.

Three projects are involved:

| Project | What it is | Where |
|---|---|---|
| **orbit experience** (this repo) | Collects, scores, shows, sends messages. Port 3003 | Here |
| **One App**, shown to users as "orbit" | The employee app that sends signals. Web 5173, server (BFF) 4000 | Repo `ex-oneapp`, usually checked out beside this one as `../one-app` |
| **Facet** | The customer data platform this engine was copied from. About 78% of the server and SQL code is still the same | Separate project. **Never edit it from here** |

For the full picture with a clickable map, open `docs/orbit-architecture.html` in a browser. `docs/orbit-guide.html` explains the same thing for a beginner. `docs/orbit-implementation.html` explains to managers how an app joins, where it runs, how data is kept, what is ready and the plan to a pilot. `docs/orbit-build-guide.html` takes a junior developer from an empty folder to the whole platform in 15 steps. `README.md` covers the console, the workspaces and the rules.

**Stage:** working prototype. Not hosted, no real employees, no security review, no load test. The owner is using `docs/orbit-architecture.html` to get approval for a pilot.

## 2. Set it up from nothing

Needs Node 24 or newer, and Docker. Tested from a clean copy on 10 December 2026.

```bash
npm ci
cp .env.example .env
npm run db:up
until docker compose exec db pg_isready -U cdp; do sleep 1; done
npm run migrate

# The MSIL workspace: live, then the demo with made-up data
npm run workspace -- create msil "Maruti Suzuki India" --time-zone Asia/Kolkata --allow-test --origin http://localhost:5173 --origin http://127.0.0.1:5173 --origin http://localhost:3003
npm run configure -- packs/msil-orbit.json --space msil/prod
npm run ex -- method methods/msil.json --space msil/prod
npm run workspace -- sandbox msil/demo
npm run configure -- packs/msil-orbit.json --space msil/demo
npm run ex -- method methods/msil.json --space msil/demo
npm run ex -- demo --space msil/demo

# The workspace the end-to-end checks use
npm run workspace -- create smoke "Smoke tests" --keep-starter --dev-keys --allow-test --origin http://localhost:3001 --conversion booking.button_clicked --conversion-label Bookings --time-zone Asia/Kolkata
npm run workspace -- individual-access smoke on
```

Then run `npm run dev`, open http://localhost:3003/app and choose the **Demo** workspace. Flow should be about 61%, with Delivery about 75% and Ease about 85%.

Things that look wrong but aren't:
- "its key already belongs to msil/prod" appears when the demo is configured. That is the rule that one key belongs to one sandbox.
- With no `ADMIN_PASSWORD_HASH`, the local console is open and you are the admin. In production the server refuses to start without it and `SESSION_SECRET`.

**On the owner's own Mac, skip the setup.** The database already exists inside Facet's container, `martechstack-db-1`, on port 5433. `npm run db:up` from this folder would clash with it. Never remove that container or its volume: it also holds Facet's data.

Signals and scores live in the database, not in this repo. A fresh setup has only demo data.

## 3. Check your work

```bash
npx tsc --noEmit   # types
npm test           # 32 tests: scoring, filters and privacy rules, no server needed
npm run smoke      # 180 checks; needs npm run dev running in another terminal
```

All three passed on 10 December 2026, also from a clean copy. One smoke check (the audit log entry for a people download) failed once and passed afterwards. It looks like a timing race.

For any change to the console, look at it in a browser, at phone width as well.

## 4. Rules that must not break

The owner decided these. Ask before changing any of them.

1. **Groups only, except People.** No screen or console API may show one person, or a count from 1 to 9. `src/ex/guard.ts` enforces it for everything. Add new routes and people-count field names there, with a test. The one exception, decided by the owner on 11 December 2026: People (`/api/ex/people`, `src/ex/people.ts`) opens one employee's profile for users a platform admin has given profile access (Data, Access, "Can open profiles"; `memberships.profile_access`). Platform admins always have it. Every profile opened is written to the audit log (at most once per user, profile and 10 minutes). Aggregates in Explore and every other page stay groups only.
   - **Employee IDs are never stored.** `src/identity.ts` turns every ID that arrives (in `/collect`, `/collect/server`, `/api/decide`, `/api/experiment`) into `emp_` plus 24 hex characters: HMAC-SHA-256 of the workspace and the ID, keyed with `IDENTITY_SECRET`. Test IDs (`TEST-`, `PF-9`) stay as they are. A lookup by ID is a POST (`/api/ex/people/find`) so the ID never appears in an address or a log. Never change `IDENTITY_SECRET` once real data exists: every profile would split in two.
2. **Missing data is never a score.** No zeros, no defaults, no guesses. The measure drops out and the evidence figure falls.
3. **No names, emails, typed text or amounts** in any signal.
4. **The score follows the EX-Next concept** (section 6). Weights and targets live in `methods/msil.json`. A published version never changes: raise `version` and publish again.
5. **Signals are added, never edited.** They are deleted only by retention and by a person's request (`src/privacy.ts`).
6. **Migrations are add-only.** Never edit one that has been applied. The next is `migrations/028_…sql` (and `migrations/control/005_…sql`).
7. **Few dependencies.** Four packages: `fastify`, `@fastify/static`, `pg`, `dotenv`. No framework or bundler. The console's security policy blocks inline scripts and styles; setting `el.style` from JavaScript is fine.

How the console should feel, learned from the owner's feedback:
- Charts first, words as labels. An early version was rejected as "too much text".
- Four places only: Overview, Analytics, Actions, Data. Ten equal apps was "too many" and confusing.
- Dark mode (12 Dec 2026, owner: "Provide dark and light mode feature"). Gear > Appearance: System (default), Light, Dark, saved in localStorage `ox-theme`. `theme-boot.js` is a plain blocking script in every page's `<head>` that sets `<html data-theme>` before anything draws (no white flash; allowed by the CSP because it is a file). `orbit.css` has every colour as a token with a dark value in `:root[data-theme="dark"]`; 85 raw colours were turned into tokens (`--line`, `--track`, `--accent` for filled buttons, ramps). Dark text all clears 4.5:1. Chart colours drawn by script are swapped by `theme.js` (light colour to dark partner, and back), which also swaps brand marks to their reversed versions; a MutationObserver applies it to anything drawn later. Dark app colours were chosen with the dataviz validator against #14172C: web #5076EA, phone #16B09B, kiosk #B6522D, NEEV #B93C8C, server #A69C13 (all pairs pass). Score and amount cells use their own dark stops in `charts.js`. A new hard-coded colour in CSS or JS will be light-only: add a token, or a pair in `theme.js`.
- Signals: "Each app" replaced the "Signals a day" chart and "What they are" (12 Dec 2026, owner agreed). One row per connected app: sparkline, signals, status (Sending, Quiet, Nothing yet) with the last day underneath. Later the same day (owner: "I do not want to scroll so down to see the live arriving now"): the four tiles went (their numbers are in the card's heading), and the feed sits first, beside Each app (w7 and w5; stacked under 1180px). The feed says "Signed in (the employee ID stays private)" and "Viewed the home screen" instead of "Identified as undefined" and "Viewed /". The chart had Usage's weekday shape and could not show which app had stopped. The common signal kinds are one line under the table.
- Going live (12 Dec 2026, owner said yes to Fly in Mumbai as the pilot host until IT Security decides). `docs/deploy.md` is the guide. `Dockerfile` (node:24-slim, runtime packages only, runs as `node`, `npm start`), `.dockerignore`, `fly.toml` (`bom`, one machine always on, `/healthz`). Fly's managed Postgres doesn't run in Mumbai, so the database is a Mumbai Postgres from AWS, Azure or Google. `scripts/go-live.ts` (`npm run go-live`, plain node so it runs in the image): makes the workspace, allows One App's site, applies the pack **without its dev keys** (packs may now leave `writeKey` out, which keeps an existing key), publishes the method, issues random keys for apps without one, removes the unused generic prod apps, and prints One App's settings. Safe to run again; `--new-keys` replaces all. Checked 12 Dec on throwaway databases (dropped afterwards): fresh run, second run (keys kept), image build, start, health, go-live inside the container, new key accepted about a second after issue (the server reloads keys on a Postgres notice), dev key refused, other websites refused.
- Free trial (12 Dec 2026). `docs/test-demo.md`: a link anyone can try. orbit experience on Render's free plan (`render.yaml`: Docker, Singapore, free, `IDENTITY_SECRET` and `DATABASE_URL` pasted in) with a free Neon Postgres in Singapore (direct address, 1 GB, no expiry); One App's website as a free Render static site (`npm ci && npm run build -w @one/web`, publish `apps/web/dist`, rewrite `/*` to `/index.html`; checked in a scratch copy). go-live and the Demo-area commands run from the laptop with `ENV_FILE=.env.trial` (checked against a throwaway database: demo pseudonyms match the shared secret). Earlier the same day: the Starter + Render Postgres version, with go-live and the Demo commands in Render's Shell, the One App changes, the APK build and a demo script. Checked in the image on a throwaway database (dropped): go-live, then `workspace.ts sandbox msil/demo`, `configure.ts` pack, `ex.ts method`, `ex.ts demo` all run with plain node; the data takes 83 MB of the free 1 GB. **Found in One App:** the phone app never called `setMobileTelemetryConsent`, so an installed APK sent nothing. Fixed in One App since: `postEvent` now reads the saved "Help improve orbit" choice. The phone also never sends ratings or app switches, so sentiment and continuity stay blank for phone tasks.
- Navigation along the top (12 Dec 2026, owner: "left navigation should be fit at top"). The four places are a `nav.places` in the top bar beside the logo (white pill for the current one; marks hide under 1060px); the workspace pill moved to the right with search, alerts, help and the gear (its name hides under 1420px); the "/ Analytics" trail is gone, since the place is highlighted. `--rail` is 0 and the `.rail` element now only shows at 860px and below, as the bottom bar on phones. The bar's edges line up with the 1500px page. The view tabs, gear and Settings place are unchanged. The bullets below describe the left rail as it was before this.
- Navigation (12 Dec 2026, replaces the 11 Dec opening sidebar, which the owner disliked: "it shows 4 options, but then you expand… so many options"). An 80 px indigo rail (`--indigo-band`, full height, flush left; only the rail is indigo) with the four places, which never expands. The views of the place you are in are tabs at the top of the page (`.view-tabs`, underlined, built in `shell.js` from `PLACES`). Setup pages moved out of Data into a `setup: true` place, Settings, opened from the gear in the top bar (Connected apps, Destinations, Access); they get the same tabs when you are on one. The Overview map shows only the rail places. `orbit-nav` in `localStorage` is cleared on load; the `nav-open` styles and the rail view transitions were removed.
- Traffic (12 Dec 2026, asked by the owner: "views, users etc." beside tasks). Analytics → Traffic (`traffic.html`, `traffic.js`, `GET /api/ex/traffic`, `src/ex/traffic.ts`): people, visits (a sitting, ending after 30 quiet minutes, per person and app), views, typical visit (median, first to last screen), came back (2+ days); views a day by device (`dailyChart`), busiest times (`weekGrid`, visits), most viewed screens (views, people, entries, exits; top 15 with 10+ people, the rest folded into one line whose views show only if together they cover 10+ people), by device, worker type and location (`hideSmall`). Same filters and rules as Usage: `scope.ts` helpers now take any `Grouped` row, not only task runs. Loads 168 days of visits per sandbox, kept 30 s; at full MSIL scale this wants a daily summary table. The Demo generator now also makes screen views (each task's screen, often after Home, plus look-around visits), added last so the task data is unchanged; rerun `ex.ts demo` to get them. New mark `tool-traffic` (an eye) in `brand/build_tools.py`.
- Explore chart by kind of number (12 Dec 2026, asked by the owner: "beautiful yet simple, like the EX ring"). `chart()` in `explore.js` picks by unit: score and percent are `rings()` (one ring per row, filled to its value out of 100; a score under 50 is coral like the Overview dial); Tasks is `shareRing()` (one ring of shares, biggest darkest, top 6 plus "Everything else", which also holds hidden small rows; key beside it); People is `rings()` of each row's share of everyone (rows overlap, so no shared ring); minutes, steps and hours stay `rankedBars` (no top); weeks stay `trend`. Both new pieces live in `charts.js` and on `/app/design`. `--share-0..5` and `--share-else` are set separately for light and dark in `orbit.css`. The native metric `<select>` is now a `.segmented` control.
- Google Cloud (12 Dec 2026, asked by the owner: Render free was slow; they have GCP credits: a one-off ₹28,569 welcome credit, usually 90 days, and ₹952 a month from the Google Developer Program premium plan until Nov 2027). `docs/gcp.md` has two parts. Part 1 (lean, inside ₹952 a month): Cloud Run `asia-southeast1` next to the existing Neon, billed per request, min 0, max 1, 1 vCPU, 1 GiB, `--cpu-boost`; same database, so One App keeps its keys and only changes address. Part 2 (pilot-grade, about ₹6,500–7,000 a month): Cloud Run `asia-south1`, `--no-cpu-throttling`, min 1, plus Cloud SQL Postgres 18 `db-g1-small` (50 connections; the server holds about 10), data copied with `pg_dump` 19 into `psql --single-transaction` (rehearsed on a throwaway Postgres 18 with a non-superuser owner; the server started on the copy unchanged). Per-request billing pauses the processor between requests, so the 2-second profile refresh timer may not fire until the next visit: a `preHandler` in `server.ts` now runs `refreshIfWaiting()` (`profiles.ts`) before report reads. The smoke test's rebuild wait first pauses 500 ms, because `refreshed_at` uses the database clock (Docker can be a few ms behind) and the refresh now happens at once. `.gcloudignore` keeps `.env*` out of source uploads. Secrets live in Secret Manager next to the server. **Live (12–13 Dec 2026):** Part 1 runs as service `orbit-experience` in project `orbit-x-517516`. One App's website and server on Render point at it, checked end to end: Priya's leave arrived as browser `/collect` (201, with CORS preflight 204) and server `/collect/server` (201). Render's orbit-experience is suspended (503), not deleted. Cold start after 15 idle minutes is about 4 s; warm requests about 0.2 s. One App's `render.yaml` and `apps/mobile/eas.json` point at Cloud Run too (One App `7360a5b`). The installed APK `6b9ad1d7` was built with the old Render address, so it reports nothing until the next APK. **Before that build:** `eas.json` has no `EXPO_PUBLIC_EXPERIENCE_KEY`, so the phone falls back to `orbit_msil_mobile_dev`, which the hosted database doesn't know. Live's orbit Mobile source has never received a signal. Add the Live mobile key from go-live (in `eas.json` or as an EAS environment variable) before building.
- Status against a target (12 Dec 2026, from the owner's screenshot: Turnaround 6.6 days against 4 said "Good"). A measure's status now comes from `targetState()` in `ex.js`: "On target" only when its score is 100 (score.ts gives 100 exactly at the target), "Off target" from 50, "Far off target" below; the old Good/Fair/Poor stays for task and journey scores only. The status has a tooltip with now, target and the 0–100 position. Task cards say "Look at" whenever any measure misses its target. Group gap reads "No gap", not "None". Shared fixes: tooltips wrap inside their box (`.tip` was `nowrap` with a 260 px cap) and a table's last-column header aligns with its right-aligned values.
- Tooltips are indigo liquid glass (12 Dec 2026, asked by the owner instead of solid indigo, then "indigo liquid glass"): `.tip` uses `--tip-bg` (an indigo tint, 72–82% so white text passes 4.5:1 over a white page in light and over coral rings in dark), `backdrop-filter: blur(22px) saturate(190%)`, a light rim (`--tip-rim`) and an inset top highlight (`--tip-shadow`), set separately for light and dark; white text (`--tip-ink`, `--tip-muted`). Solid `--tip-solid` when blur isn't supported or Reduce transparency is on; system colours in forced-colours mode.
- Day charts (11 Dec 2026, asked by the owner; Signals dropped its chart on 12 Dec): Usage and Signals used `dailyChart` (`charts.js`): Total (columns, 7-day average from day 7, weekends shaded, today lighter) or one line per device or app, same axis, named at the right end. `weekGrid` leaves out quiet night hours while together they hold under 1% of tasks and says how many underneath; totals per hour (top) and per day (right); the busiest cell is ringed. `columnsByDay` was removed, and so was a stray `.column:hover path` rule that dimmed every chart on hover.
- Motion (11 Dec 2026, asked by the owner: "Apple design… smooth or subtle animations"): all in the Motion section at the end of `public/app/orbit.css`, with one curve family (`--ease`, `--ease-out`). A page's first content rises 8 px in turn (`html[data-enter]`, set in `shell.js`, cleared by `filters.js` after the first draw); later filter changes only fade (`#content[data-motion="fade"]`). Charts animate once, on first draw (`entering()` and `delay()` in `console.js`, used in `charts.js` and `ex.js`): bars grow, lines draw (`pathLength: 1`), the week grid sweeps, the score ring blooms. A redraw after a resize doesn't animate. The tooltip fades (`.tip.is-on`, not `hidden`). Opening or folding the tab underline grows in when a tab is chosen. (The sidebar's view transitions went with the opening sidebar on 12 Dec.) Without view transitions the toggle is instant. Every animation uses fill-mode `backwards`, so no block keeps a transform that would trap the `position: fixed` menus in Explore. `prefers-reduced-motion` turns all of it off (checked). A thin moving line under the top bar shows only when loading takes over 0.3 s.
- Top bar (12 Dec 2026, asked by the owner after showing Adobe Journey Optimizer's bar: "something that Adobe does or Facet has, but in a different way"). Left: the path to the page, starting with the sandbox badge and workspace (`[Demo] Maruti Suzuki India / Analytics`), so the workspace switcher is the first step of the path rather than a separate control (Adobe keeps them apart). Right: Search (with Recent pages first, kept in `localStorage` as `orbit-recent`), Alerts, Help. Alerts (`public/app/alerts.js`) are about the experience, not the system: a journey or the EX Index that moved more than normal variation, a tracked change that improved or got worse, an app that sent nothing this week, refused signals. They are worked out in the browser from `/api/ex/index`, `/api/ex/fixes` and `/api/ex/signals` after the page has drawn, kept 5 minutes in `sessionStorage`, and the red count is what this browser hasn't seen. Phones under 430 px show only the logo symbol. No app switcher: there is one product, and the seven tools are already on the rail and its tabs.
- Phones (13 Dec 2026, owner: "orbit-X looks absolute dogshit on mobile view. Fix all those issues"). Audited all pages and pop-ups at 412 and 360 px, light and dark, with a simulated avatar. The "Phones" block at the end of `orbit.css` (`max-width: 620px`): top bar never wraps (workspace pill ellipsis, fixed 36 px buttons); top-bar menus and the alerts panel become full-width panels 10 px from each edge (`.topbar .menu { position: static }`, list `left/right: 10px`); a page header with a description puts it on its own line; Explore's toolbar is a 2×2 grid (not a scrolling row: `overflow-x: auto` would clip the Views and Save view pop-ups); segmented pickers scroll inside themselves; table name cells one line with an ellipsis subtitle; smaller heat cells; Explore box hints `min-width: 0`. `journeys.js` marks the 12-week trend `extra` (hidden ≤720). `shell.js` `showCurrentView()` centres the current tab by setting the tab row's `scrollLeft` (not `scrollIntoView`, which can move the page), again after restricted tabs are added. `charts.js` `network()` now uses `responsive()`: under 560 px wide it draws a 440×460 orbit with smaller circles; counts on lines to the centre sit in the middle of the gap between the two circles (all widths). `ex.js` `dial()`: adjacent unmeasured journeys merge into one dashed `.dial-none` band (prepended, `pointer-events: none`), each journey keeps its own link and hit area. `.net-tag` uses `var(--surface)` (was white in dark mode). Desktop checked at 1440: unchanged apart from the band and the count positions.
- UX audit (12 Dec 2026, asked by the owner: "look like a proper experience platform… a proper well designed modern enterprise application"). Changes to the frame every page shares: (1) top bar with a trail and a search (`public/app/jump.js`; button, Cmd/Ctrl+K or "/") that jumps to any page, journey or task with the filters kept; (2) one header shape: title and its buttons on one line, tabs, then the filters on their own line (`shell.js` moves `.filters` out of `.page-header`); (3) every number tile has a context line (`tile({ note })` in `charts.js`), e.g. "205 a day", "5,007 of 5,741 tasks"; (4) empty places use `emptyState()` from `console.js` (icon, what belongs here, next step); (5) Connected apps and Access list what exists first, with the create form below and a header button that scrolls to it (`data-jump-to`); (6) Signals' feed scrolls inside its card under a sticky header; Access folds a long key list ("× 30", "Show all 37"); Trust's tick grid fits its card; (7) one card inset (20px) and title size (16px) for old and new pages; (8) sign-in page has an indigo side panel with the three privacy promises. Styles are in the "application frame" section at the end of `orbit.css`.
- Own controls (12 Dec 2026, asked by the owner: "Do not let devices or browsers have their own default dropdowns"). `public/app/controls.js` (imported by `shell.js`) replaces every `<select>` and `<input type=date>`, including ones added later (a body MutationObserver), with a `button.ox-select` trigger and a listbox or calendar popup on `body`. The native control stays in the DOM, hidden (`data-ox`), and still holds the value; `value`/`selectedIndex` are wrapped per element so code that sets them updates the label, and choosing fires `input` and `change`. Keyboard: arrows, Home/End, type-ahead, Enter, Esc; the calendar starts weeks on Monday and keeps `min`/`max`. Styles: "Dropdowns and date picker" in `orbit.css`. Checkboxes and radios are still native (styled with `accent-color`).
- Design system (12 Dec 2026): `/app/design` (`design.html`, `design.js`, `design.css`), linked from Help and search. Live: colours and sizes are read from `orbit.css` with `getComputedStyle`, components are drawn with the real helpers (`tile`, `card`, `scoreGrid`, `rankedBars`, `emptyState`…). It sits outside the four places (`ASIDE` in `shell.js`: crumbs say Help, no tabs). Two tool marks were added so every view has one: Explore (two axes and points) and People (a viewfinder whose last corner is the person), in `brand/build_tools.py`.
- Type and Explore (12 Dec 2026, owner: "slightly thinner text in the whole platform… slightly modern UI, better fonts", and Explore was "such a bad experience"):
  - Fonts: Geist for everything (headings, numbers, text) and Geist Mono for code, from Google Fonts, on all 18 console pages. Inter, Manrope and JetBrains Mono are gone (Facet uses Inter and JetBrains Mono, so this also keeps the two apart).
  - Every weight in `orbit.css`, `workbench.css` and `design.css` went one step lighter (600→500, 700→600, 800→700); `b, strong` are 600.
  - Dropdown width is now the select's natural width (its longest option, measured once, at most 280px) with no percentage cap: the percentage made the Chart picker on Explore spill over "Hide chart".
  - The shared card rules moved back above all components in `orbit.css` (they had ended up below and overrode the Explore zones' grid and the Components panel's padding).
  - Explore: Views, Save view, Copy link and Download CSV sit in the title row (`#actions`); the four zones are one low strip with Metrics widest; zone names are shorter ("Breakdown"); the Components headings are sentence case.
- UI fixes from the design-system review (12 Dec 2026, owner: "fix the open issues"):
  - One card look: `.block` (from `card()`) and `.card` (with `.card-head`/`.card-body`, for edge-to-edge tables) share one rule set and an `--inset` (20px, 16px on phones) that edge-to-edge parts also use.
  - One empty state: `blank()` in `filters.js` now draws `emptyState(..., { page: true })`; `.blank` is gone; `.empty` is only a single line inside a table or list.
  - Contracts have one home: the Contracts tab was removed from Signals (it copied Settings > Connected apps > Contracts); `/app/signals#schemas` forwards there, and Refused links to it.
  - Custom dates open in a panel under the Dates filter ("Choose dates…"), so the bar stays one row; the range in use shows as the Dates value.
  - Overview task cards pick 5 + 5 over 4 + 4 + 2 when cards can narrow to 212px (`fit()` in `tasks.js`).
  - App cards: one button plus ⋯ (`moreMenu()` in `controls.js`, floats over the page) holding New key and Switch off.
  - Signals: the feed's filters sit on their own row; "Check now" shows only while paused (the feed checks every 4 seconds).
  - Synthetic data: shown as "Demo · synthetic" inside the workspace pill at every width (the separate tag is gone).
  - App colours re-checked as a set with the dataviz palette validator (every pair): kiosk is orange `#E0702A` (was violet, too close to web indigo), server is olive `#7A6A12` (was cyan, nearly the phone teal).
  - Trust: the weights bar has seven distinct shades and a matching key; the readiness column is "Evidence" with "%" on each value.
  - Smaller: ranked bars stack the name above the bar in narrow cards; tiles put a sparkline beside the number; dropdown triggers can't outgrow their box (`--ox-width`); the end labels of a split daily chart stay inside the plot; unused `bullet()` removed.
- Overview less number-heavy (11 Dec 2026, asked by the owner): the ring stays; the seven measures became name-only tabs over one line; task cards say what to look at in words; Top opportunities folded into the Improvements line of a section map. The map lists every view of `PLACES` (exported from `shell.js`) with one live sentence each. It must not become Facet's grid of equal module tiles with big numbers.
- Dates on Personalization too (results for the dates picked; the bar follows you). Journeys counts stay "since it went live" and Audiences "who is in it now", so they take no dates.
- Standard Adobe names (11 Dec 2026, asked by the owner): Nudges became Personalization, Loops became Journeys, Cohorts became Audiences. To free the word "Journeys", the analytics place became Analytics, its first view Scorecard ("Employee journeys"), Groups became Compare groups and Activity became Usage. Only labels changed: URLs, API routes, tables and code names (nudges, loops, cohorts, groups) stay as they were.
- Standard analytics words, real units, targets beside values (11 Dec 2026). The owner found "right first time", "one place", "how it felt" and 0-100 squares hard to read, and asked for filters like a standard analytics tool, and for the look to be as intuitive as Facet's. Don't bring back the coloured grid of scores on Overview, the number strips, scatter plots or question headings.
- Tasks on Overview are cards, not a table (11 Dec 2026). The owner found the table had too many columns and no trend. Each card shows the score, its change, a 12-week line and the one measure furthest from target; clicking it opens every measure against its target.
- Simple but not sparse. It must still feel like a data platform.
- Keep the ring that shows Flow on Overview.
- No navy block across the top. The look follows One App's `docs/orbit-design-system.html`. Orange `#F7A21B` is only for the logo's dot.
- It must not look like Facet, and Facet's product names (Collect, CDP, Decide…) must not appear in the console.

## 5. Where things are

| Path | What it holds |
|---|---|
| `src/server.ts` | Start here: the order of the safety layers, then every page and route |
| `src/routes/collect.ts` | The doors signals come through |
| `src/space-routing.ts`, `src/spaces.ts`, `src/db.ts` | Which workspace a request belongs to. Each sandbox is its own database schema, for example `ws_msil_prod` |
| `src/ex/score.ts` | The scoring maths, with no database. Read this to understand the index |
| `src/ex/scope.ts` | Dates and filters from the address, and the rule that hides a filter mix describing fewer than 10 people |
| `src/ex/report.ts`, `insight.ts`, `fixes.ts` | What the pages ask for: index, journeys, friction, groups, before and after |
| `src/ex/guard.ts` | The groups-only rule |
| `src/ex/method.ts`, `methods/msil.json` | The published method: journeys, tasks, targets, weights |
| `src/ex/demo.ts` | Makes the demo data |
| `packs/msil-orbit.json` | MSIL's signal types, app keys, groups, nudges and loops. One App keeps a copy at `config/experience/msil-pack.json`; keep the two the same |
| `src/routes/ex.ts` | The `/api/ex/*` routes |
| `public/app/` | The console. Shared parts: `shell.js` (menu), `filters.js` (filter bar, kept in the address), `measures.js` (the six measures and their chart), `table.js` (sortable table), `tasks.js` (task cards, and one task's measures against targets), `charts.js`, `ex.js` (words, ring, line chart), `why.js` (the opportunity panel) |
| `public/sdk/v1/orbit.js` | The script other websites can add |
| `brand/*.py` | Draw the logo files. Edit these, not the SVGs |

Most of the rest of `src/` came from Facet: profiles, segments (groups), offers (nudges), journeys (loops), destinations, imports. **Watch the names:** in the code and database, `offers` are nudges, `segments` are cohorts, and the `journeys` table holds loops. The employee journeys that get scored are in the method file.

To ask the API for the demo: `curl -H 'X-Orbit-Space: msil/demo' 'localhost:3003/api/ex/index?days=28'`

## 6. How the score works

The score is **Flow**, method 2.0 (13 Dec 2026, `src/ex/score.ts`, `methods/msil.json`). It is orbit's own framework. It replaced the EX Index (method 1.0, seven weighted measures, with a cap), which came from the EX-Next programme concept. The owner said that concept was a direction, not a rulebook. The concept deck is `docs/flow-concept.html` and `.pdf`.

**Flow = the share of moments that flowed.** A moment is one person doing one task, from the first tap until it is done or left. An unfinished try followed by another start of the same task by the same person within `retryHours` (24) is the same moment, and it is not first time right.

A moment flows when it passes every letter of FLOW that was measured, and the person didn't rate it unhappy:

| Letter | Question | Checks (key, measure) |
|---|---|---|
| **F** First time right | Did it work in one go? | Finished, not sent back, not tried again (`finished`, completion); no error shown (`noError`, reliability) |
| **L** Light | Was it easy to do? | Steps within the promise (`steps`, effort); app switches within the promise (`oneApp`, continuity) |
| **O** On time | Did it take long? | Time on task within the promise (`time`, time); turnaround within the promise (`turnaround`, speed) |
| **W** Without help | Could they do it alone? | No IT or HR ticket within 2 days (`noTicket`). **Not measured yet**: needs the ticket systems linked |
| The person's word | | Not rated unhappy (`notUnhappy`, sentiment). It overrides the numbers |

- **Promises.** Each task promises numbers in the method file (`promise: {steps, minutes, hours, switches}`). A check is used only if its task promises it. View payslip has no turnaround, for example. Today's promises are provisional: halfway between each task's old target and its worst value. Journey owners should approve them after 12 weeks of real use.
- **Missing data is never a miss.** A check counts against a moment only when it was measured and missed. Over a promise is a miss even if the task wasn't finished. Within a promise counts only once it is finished.
- **Losses add up.** A moment that misses several letters is lost once, at the first one, read left to right (F, L, O, W, then the person's word). The FLOW strip on Overview shows this, like an Adobe fallout report.
- **Two KPIs.** Delivery is the share of moments that passed F and O (like OTIF in a factory). Ease is the share that passed L and W (like Customer Effort Score).
- **Every moment counts once.** There are no weights. A journey pools its tasks' moments. Flow pools every journey.
- **Ranges and privacy.** Each share has a Wilson 95% range. Anything under 10 people is hidden, and anything under 30 moments is "thin" and shows no number.
- **Floor.** A critical journey under `floor` (60%) is flagged on its own. It no longer caps the overall score.
- **Group gap** is shown beside the score, not inside it: the weakest group whose range sits wholly below everyone's.
- **Flow gain** on Improvements = 100 × (moments that missed only that check) ÷ all moments. If those moments had kept the promise, they would have flowed, so the gain is exact.
- There are 14 journeys and 11 tasks. Journeys with no tasks yet have empty `transactions`. A sandbox still on method 1.x shows "no method" until 2.0 is published there with `npm run ex -- method methods/msil.json --space <workspace>/<sandbox>`.

## 7. How One App connects

| Call | From | Carries |
|---|---|---|
| `POST /collect` | Web and phone app, only with consent | `screen.viewed`, `task.started`, `task.completed`, `task.abandoned`, `error.shown`, `pulse.answered` |
| `POST /collect/server` | One App's server, secret key | `request.resolved`, `profile.updated`, `leave.*`, `meeting.*`, `request.committed` |
| `GET /api/decide` | One App's server | Asks which nudge to show |
| `GET /api/experiment` | One App's server | Which half of a test a person is in |

Every signal about one attempt carries the same `taskRunId`. In One App, see `packages/telemetry/`, `apps/bff/src/adapters/experience.ts`, `apps/bff/src/experience/task-runs.ts` and `docs/experience-integration.md`. `ADAPTER_EXPERIENCE=noop` turns the server link off.

**One App's half was not committed on 10 December 2026.** Task timing, `taskRunId` and `request.resolved` are changes in the owner's local copy. If `packages/telemetry/src/task.ts` is missing from your copy, ask the owner to push before working on that side. That copy also contains the owner's own unrelated edits, so never reset, stash or overwrite it.

## 8. What to do next

**Built on 14 December 2026**

- **Method editor** (Data, Method: `public/app/method.js`, `/app/method`). Owners edit journeys, tasks, promises, the floor and retry hours. Edits sit in a draft on the browser (`localStorage` key `orbit-method-draft:<workspace>/<sandbox>`). "Review and publish" lists every change and needs a note. The server gives the next number (2.0 → 2.1, `nextVersion`) and refuses with 409 if the live version moved since the draft began (`publishEdit` with `base`, under a table lock). Versions can be made live again (`POST /api/ex/method/restore`); 1.x versions can't, as they have no promises. Who published is in the audit log. Viewers and editors see it read-only.
- **Unmapped tasks alert.** `GET /api/ex/unmapped?days=` lists tasks in `ex_instances` that the live method doesn't list (runs, people, last seen, apps). The bell warns (7 days), Method shows them first with "Add to a journey" (28 days), and Overview's map line counts them.
- **Stricter method checks** (`methodProblem`): task keys and journey ids are plain lower case, names are required, journey ids are unique, and promises have upper bounds (`PROMISE_MAX`). Tests: `test/method.test.ts`.
- **Command line vs console.** `npm run ex -- method <file>` now refuses a version older than the newest published one, so the file can't quietly undo a console change. Use "Download" on Method to bring the file up to date, or make the old version live from Method. The CLI's note is "from <file>".
- `smoke/dev` now has method 2.0 live and a test 2.1 in its history (from trying the editor).
- **"From a tap to a fix" deck** (`docs/orbit-how-it-works.html` and `.pdf`, 16 slides): how a task done in One App becomes a moment in orbit-X, following Apply for leave through set up, describe (schemas), capture, measure and fix. Written for beginners, with tiny real snippets. It makes no comparisons to other products and gives no status. Reprint it the same way as the FLOW deck.

- **Words that explain themselves.** `TERMS`, `term()` and `explain()` in `ex.js` give Flow, FLOW, Delivery, Ease, moment, promise and Flow gain one wording each. A small "i" sits after the word and a tooltip opens on hover or focus. They are used on Overview, the measures card, table headings (`term:` on a column in `table.js`) and the centre of the ring.
- **First-visit tour** (`public/app/tour.js`): 8 steps on Overview, with a spotlight and "try it" tasks that tick when done. It is shown once per browser (`localStorage` key `ox-tour`) and again from Help, "Take the tour" (`/app?tour=1`). Esc ends it and the arrow keys move.
- The FLOW tiles and the ring's names no longer underline on hover.

**Built on 13 December 2026**

- **Flow replaced the EX Index** (method 2.0; see section 6). Server: `src/ex/score.ts` (moments, checks, losses, Wilson ranges), `src/ex/report.ts` (`scoreAll`, `kpis`, losses-based `findFriction`, readiness per check), `methods/msil.json` (promises per task). Console: the ring reads "61% flowed"; Overview has a "Where moments were lost" FLOW strip; measures add Delivery and Ease; a task's page lists each check against its promise; Trust explains Flow and lists every promise. Tests: `test/score.test.ts` (20 Flow tests).
- **Still on method 1.0:** local `msil/prod`, and the hosted trial (Cloud Run with Neon, both sandboxes). Deploy the new code and publish method 2.0 to each sandbox together, or the console shows "no method" there.
- **W (Without help)** isn't measured until IT and HR ticket systems send a signal that links a ticket to a moment.

**Built on 11 December 2026**

- **People** (Journeys, People): one employee's profile for those with profile access. Look up by employee ID. Shows work attributes, apps, screens used most, each task against everyone, recent attempts, cohorts, loops, nudges, and signals as they arrive (refreshes every 4 seconds).
- **Explore** (Analytics, Explore; `src/ex/explore.ts`, `public/app/explore.js`), rebuilt on 11 December 2026 to work like an Adobe Freeform table:
  - Components grouped Who / What / When (dimensions), Volume / Experience (metrics, with ACT and ACTT tags), and saved segments. Drag or click.
  - Each row has its own totals. Break down one row (the + beside it, or drop a dimension on it) or every row ("Break down every row by"); the parts sit under the row.
  - A chart above the table follows it (a line for weeks, bars otherwise); pick its metric or hide it. In-cell bars, and a share of the row above beside counts. Click a header to sort; drop a metric on a header to move it there.
  - Views menu: six ready-made views and views saved by the team (`ex_views`, migration 027, `GET/POST/DELETE /api/ex/views`; a view is its page address). Copy link. Download CSV.
  - Privacy: rows under 10 people show nothing, and `protect()` hides the next smallest rows until what is hidden holds 10 people, so a total minus the rows shown can't give a small group away (runs with no value count as hidden). Tested in `test/explore.test.ts`.
  - Measures from 5 to 29 readings show as grey italic hints ("few readings"); below 5 they are blank. 30 or more is a result. The score pages keep the strict 30.
  - Segments are saved filters in `ex_segments` (migration 026); filters that leave or leave out fewer than 10 people are refused.
- **Identity:** employee ID, pseudonymised, is the profile key (see rule 1). The demo's made-up people have IDs 500001 to 501400.
- **Not yet done:** the 85 signals stored in `msil/prod` on 10 December still hold plain employee IDs (102410, 104233, 106615) from before pseudonyms. They show as separate old profiles. The owner has not yet decided whether to rewrite those IDs as pseudonyms (rule 5 says signals are never edited).
- **Not only One App.** Keep everything app-specific in the pack and the method file, so another app or division can use the platform without code changes.
- **Explanations.** The owner wants each change explained against the whole architecture, at beginner-developer level, with Adobe comparisons, in chat and in `docs/orbit-guide.html`.

**From 11 December 2026 the work is implementation only:** making it something an app team can install and MSIL IT can host. No new console features unless the owner asks. Order:

1. ~~Package the kit~~ Done 11 Dec: `packages/sdk` (`@orbit-experience/sdk` 0.1.0, private, no dependencies). One core (`src/client.ts`: consent, device code, saved queue, batches of 50, retry with growing waits, per-signal answers), `src/task.ts` (on-screen clock), `src/privacy.ts`, and entries `/react-native` (AppState), `/web` (localStorage, `?k=` plain-text requests) and `/react` (`useTaskSlot`, `useScreen`). Task names are a type the app passes in. Checks: `npm run sdk:test` (16), `test/sdk-contract.test.ts` in root `npm test`, and a live send in `npm run smoke`. `npm run sdk:pack` writes the `.tgz`. **Next:** switch One App's `apps/mobile/src/lib/experience.ts` to it (snippet in `packages/sdk/README.md`; One App needs `@react-native-async-storage/async-storage`), try it on a real Android phone and iPhone (item 9), then add it to an app that isn't One App. That fixes item 7.
2. ~~Write `docs/deploy.md` and fix `docker-compose.yml`~~ Done 12 Dec (items 1 and 2 below).
3. Hosting in India once IT Security decides, then single sign-on, load test and security review (items 10 to 13).

Keep `docs/orbit-implementation.html` (managers) and `docs/orbit-build-guide.html` (developers) true as each piece lands: the status table and the plan in the first, the "Not done yet" notes in the second.

**Small, safe, start here (this repo)**
1. ~~Make setup work without the extra `createdb` step~~ Done 12 Dec: `docker-compose.yml` creates `orbit_experience`.
2. ~~Write `docs/deploy.md`~~ Done 12 Dec, with `Dockerfile`, `fly.toml` (Mumbai) and `scripts/go-live.ts`.
3. In `packs/msil-orbit.json`, `request.committed` refuses a decision that took more than 24 hours (`msToDecide` maximum 86400000). Raise it, update One App's copy, and add a check.
4. In `src/journeys.ts`, push and in-app steps are described as "a text" in both the step wording and the activity log. Name the real channel.
5. Test the whole path once: open a low score, write a nudge from it, publish, and confirm the before and after starts. Each part works; the full path has not been run end to end.

**In One App (other repo)**

6. `leave.decided` always says one day of earned leave (`apps/bff/src/experience/inbox.ts`). Send the real values, or stop sending it. The score doesn't use it.
7. Signals are lost if this platform is down. Fixed by switching to `@orbit-experience/sdk` (see the order above).
8. Nothing sends `switches`, so "App switches" is empty for real data.
9. The phone app's signals have passed type checks only. Try them on a real phone.

**Before a pilot (larger)**

- Privacy review of filters: combined filters and custom dates are checked so no view covers, or leaves out, fewer than 10 people, but comparing two date ranges can still differ by a few people's tasks. Ask the privacy reviewer whether custom dates should stay.

10. Company single sign-on. Today it is a username and password.
11. A load test. Rate limits, loops and refresh timers live in memory, so it must run as **one** server for now.
12. Real email, text or push sending. Today those steps are only simulated.
13. An independent security review.

## 9. Waiting for the owner: ask, don't decide

| Question | What we suggested |
|---|---|
| Should One App stop sending the type of leave, and visits to the Health page? Both can reveal health information, and the score uses neither. | Yes, remove both |
| Flow: should a moment the person rated unhappy fail, whatever the numbers say ("the person's word wins")? On the demo it decides 240 of 5,868 moments. | Yes, and prove Flow from outside with the pulse question and eNPS |
| Flow: are FLOW and the two KPIs (Delivery, Ease) the names to take to approvers? | Yes. See `docs/flow-concept.html` |
| Server signals are sent without checking consent. Is that allowed? | HR and Legal decide |
| Where is the pilot hosted? The trial runs on Google Cloud in Singapore with made-up people; the pilot set-up is ready for Mumbai (Google Cloud, or Fly.io with a Mumbai Postgres). | IT Security decides |
| Who approves each task's promises? | Journey owners, after 12 weeks |

## 10. Keep these safe

- `.env` is git-ignored. Never commit it.
- Keys such as `orbit_msil_server_dev` in `packs/msil-orbit.json` are for local use and are visible to anyone who can read this repo. Issue new ones in the console (Data, Connected apps) before hosting anything.
- Keep the repo private: it names a real company and describes its systems.
- The two HTML documents also exist as private published pages. Editing the files here does not update those pages. If you change how the platform works, update `docs/orbit-architecture.html` too, because approvers read it.

## 11. Working with the owner

- Use plain words and short answers. Explain a technical word the first time.
- Ask before assuming, especially about anything in sections 4 and 9.
- Commit and push only when asked.
- Say honestly what was tested and what wasn't.

When you finish a piece of work, update this file: the date at the top, section 8, and section 9 if a question was answered.
