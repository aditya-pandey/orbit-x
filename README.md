# orbit experience

Measures how work feels for groups of employees, finds what gets in their way, and runs the nudges and follow-ups that fix it. It sits beside the orbit employee app (`../one-app`). The collection, identity, nudge and loop engines come from Facet; the scoring, privacy rules and console are its own.

## Run it

First time: follow section 2 of [HANDOFF.md](HANDOFF.md), which creates the database, the workspaces and the demo data. After that:

```bash
npm run dev
```

Open http://localhost:3003/app. One App sends its signals to the same address.

## Documents

| File | For | What it covers |
|---|---|---|
| `docs/orbit-architecture.html` | Approvers | How it works, privacy, the score |
| `docs/orbit-implementation.html` | Managers | How an app joins, what it sends, where it runs, how data is kept, decisions, what is ready, the plan |
| `docs/orbit-build-guide.html` | Junior developers | Build it from an empty folder in 15 steps, each with a check and the real file |
| `docs/orbit-guide.html` | Beginners | Each change explained, with Adobe comparisons |
| `docs/test-demo.md` | Whoever runs a free trial | A link anyone can try: One App's website and orbit experience on free Render and Neon (Singapore), step by step, plus the optional APK |
| `docs/gcp.md` | Whoever moves the trial to Google Cloud | Part 1: the trial on Cloud Run (Singapore) with the same Neon database, inside the monthly ₹952 credit. Part 2: pilot-grade, always on, Cloud SQL in Mumbai. Explains each cloud idea for a junior developer |
| `docs/deploy.md` | IT and the platform developer | Put it on a server (Fly in Mumbai for the pilot), make the secrets, run go-live, point One App at it, release, back up |
| `packages/sdk/README.md` | App developers | Install the kit in a React Native or web app, mark tasks, consent, what it sends |
| `HANDOFF.md` | The next developer | Set-up, rules, what to do next |

## Finding your way

Four places, named the way analytics tools name them, in the top bar beside the logo. The pages of the place you are in are tabs just under it. Setup (Connected apps, Destinations, Access) sits behind the gear on the right of the top bar, with the workspace, Search (Cmd+K), Alerts and Help beside it. On a phone the places sit in a bar at the bottom. Light or dark: gear > Appearance (System, Light or Dark; System follows the computer and is the default). The choice is kept in this browser. One filter bar on each page (dates, location, worker type, shift, language, device), and the filters follow you between pages.

| Place | Question | Views |
|---|---|---|
| Overview | How are we doing, and where do I go next? | Flow ring (the share of moments that flowed); one 12-week line with tabs for Flow, Delivery, Ease and the measures (Avg. steps is ACT, Avg. time is ACTT), one value shown at a time; a FLOW strip showing where moments were lost; every task as a light card (Flow, 12-week line, what to look at, a change only when it is real; click for every number); a map of every section with one live finding each (Overview, `public/app/today.js`) |
| Analytics | Which journeys and tasks are hard, and for whom? | Scorecard (every employee journey), Compare groups (Profiles), Usage (Pulse: tasks a day as columns with a 7-day average, weekends shaded and today drawn lighter, or one line per device; busiest times by weekday and hour with totals for each hour and day, quiet night hours left out and counted underneath), Traffic (people, visits, views and the typical visit; views a day by device; busiest times; most viewed screens with entries and exits; people by device, worker type and location; anything about fewer than 10 people blanked or folded into "more screens"), Explore (a Freeform-style table: drag dimensions, metrics and segments; break down one row or all rows; chart above; ready-made and saved views; copy link; CSV), People (one employee's profile, only with profile access). One journey: measures against targets, drop-off by step, breakdown by any group |
| Actions | What should we improve, and is it working? | Improvements (Friction), Personalization (was Nudges; Adobe Target), Journeys (was Loops; Adobe Journey Optimizer), Audiences (was Cohorts; Adobe audiences) |
| Data | Is the data arriving, joined and trusted? | Signals, Graph, Trust |
| Settings (gear, top bar) | How is it set up? | Connected apps, Destinations, Access |

The design system (colours, type, controls, charts and the rules for using them) is a live page at `/app/design`, under Help.

**Improvements** lists opportunities by Flow gain: the points Flow would rise if every moment that missed only that promise had kept it. Pick one and the panel beside it shows the cause; "Create a nudge" or "Track a process change" starts tracking. Tracking compares the measure in the 28 days before with the latest 28 days since (`src/ex/fixes.ts`): "Improved" or "Got worse" only when the change is bigger than chance, and "Collecting data: 17 of 30" until there is enough.

**Names.** The method's seven dimensions are shown as Steps (effort), Success rate (completion), Turnaround (speed), Error rate (reliability), App switches (continuity), Satisfaction (sentiment) and Group gap (inclusion), always in their own units with the target beside them. The key names in code and the API stay the method's.

**Filters** are read by `src/ex/scope.ts`: `?days=7|28|84` or `?from=&to=` (7 to 84 days, in the workspace's time zone), plus any of `location`, `persona`, `shift`, `grade`, `language`, `channel`. A combination that leaves, or leaves out, fewer than 10 people comes back hidden.

The look follows `../one-app/docs/orbit-design-system.html`. Shared parts: `filters.js` (the bar), `measures.js` (the six measures and their chart), `table.js` (the sortable table), `tasks.js` (task cards and a task's measures against targets), `charts.js`, and `why.js` (the opportunity panel).

## Workspaces

| Sandbox | What it holds |
|---|---|
| `msil/prod` (Live) | Real signals from One App |
| `msil/dev` (Development) | Yours to break. Issue its own keys in Setup |
| `msil/demo` (Demo) | Synthetic data only, labelled on every page |

```bash
npm run workspace -- sandbox msil/demo                        # add a sandbox
npm run configure -- packs/msil-orbit.json --space msil/demo  # signals, groups, nudges, loops
npm run ex -- method methods/msil.json --space msil/demo      # publish the scoring method (first time; then edit it in Data, Method)
npm run ex -- demo --space msil/demo                          # make the synthetic data
npm run ex -- score --space msil/demo                         # print Flow, Delivery, Ease and losses
```

## Rules that must not break

- **Groups only, except People.** `src/ex/guard.ts` refuses every route about one person and blanks counts under 10. The one exception is People (`/api/ex/people`): users a platform admin gives profile access (Data, Access) can open one employee's profile, and every profile opened goes in the audit log.
- **Employee IDs are never stored.** `src/identity.ts` turns each ID into a pseudonym (HMAC-SHA-256 with `IDENTITY_SECRET`) the moment it arrives. Someone with profile access types an ID; the server works out the same pseudonym and finds the profile.
- **No data is no score.** Never a zero, never a default. A check with no reading is left out of that moment, never counted as a miss.
- **A published method never changes.** Edit `methods/msil.json`, raise its version, publish again.
- **A write key belongs to one sandbox.** A key found in two is refused in both.
- **Two ambers.** `#F7A21B` only in the logo, `#FCBE62` only for "now".

## What an app sends

| Signal | Scores |
|---|---|
| `task.started`, `task.completed` (`clicks`, `ms`), `task.abandoned` (`atStep`) | Steps, success rate |
| `task.completed` with `switches` | App switches |
| `request.resolved` (`outcome`, `hours`) | Turnaround, success rate |
| `error.shown` with `taskRunId` | Error rate |
| `pulse.answered` with `taskRunId` | Satisfaction |

Every signal about one attempt carries the same `taskRunId`.

## See it live: One App to orbit experience

1. Run orbit experience (`npm run dev`) and One App (`npm run dev` in `../one-app`). Start One App from a terminal with no web proxy set, or with `NO_PROXY=localhost,127.0.0.1`: its server's calls to port 3003 otherwise go to the proxy and are lost.
2. In One App (http://localhost:5173), turn on "Help improve orbit" in Me, then sign in as anyone and do something, such as apply for leave.
3. In orbit experience (http://localhost:3003/app), choose the **Live** workspace, open Journeys, People, and type that person's employee ID (Priya Singh is 108812). The profile fills in within about 2 seconds of each tap.
4. Groups pages (Overview, Analytics) stay empty in Live until 10 people have used the app: that is the privacy rule, not a fault. The Demo workspace shows them with made-up data; its people have employee IDs 500001 to 501400.

## Put it on a server

`docs/deploy.md` has every step. In short: one container (`Dockerfile`, `fly.toml` for Mumbai) and one Postgres in Mumbai, four secrets, then

```sh
node scripts/go-live.ts --url https://<its address> --web-origin https://<One App web address>
```

which makes the MSIL workspace, issues production keys (the pack's dev keys never work there) and prints the exact settings to paste into One App's server, web and phone builds. One App needs settings only, no code.

## Check it

```bash
npm test         # scoring and privacy rules, no server needed
npm run smoke    # the whole server, in its own workspace (includes a send through the app kit)
npm run sdk:test # the app kit in packages/sdk: type check and its own tests
```

## Logo

`brand/build_logo.py` draws every logo file from one drawing. The mark is an x for experience: two of the orbit app's rings meeting, with the person at the tip. `brand/build_tools.py` draws the twelve tool marks (one for every view in the menus): the marigold dot is always the person, at half past one, and the shape beside it is what the tool does for them.
