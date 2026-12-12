# Show it working: a test copy on Render with the One App phone app

For whoever sets up a live demo: orbit experience on the internet, the One App phone app (an APK) sending to it, and the console showing each tap as it lands. Allow about two hours, most of it waiting for builds.

**This is a test, not the pilot.** It runs in Singapore, on a free database that Render deletes after 30 days. Use the made-up people One App already has (Priya Singh, Rohit Verma…), never real employees. The real pilot follows [deploy.md](deploy.md) once IT Security agrees where it runs.

If you know Adobe: Part B is setting up the Experience Platform org, Part C is creating the datastream, Part D is adding the Web SDK to the app, and Part G is watching events arrive in Assurance.

---

## What you end up with

```
 Android phone (orbit APK)
   │  taps, task timings ──────────────────────────────┐
   │  sign-in, leave, approvals                        ▼
   └──► One App server  ── leave applied, approved ──► orbit experience  ◄── you, in a browser
        one-app-bff.onrender.com                       orbit-experience.onrender.com/app
        (already there)                                (new: Part B)
```

The phone sends two kinds of signals:

- **Signals from the phone itself:** which screen is open, when a task starts and finishes, how many taps it took and how long.
- **Signals from One App's server:** what really happened in the company system, such as leave applied or a request approved, and how many hours that took.

Both arrive at orbit experience. The console shows them live.

| Part | What | Time | Cost |
|---|---|---|---|
| A | Put orbit experience's code on GitHub, make the console password | 10 min | |
| B | Create orbit experience on Render | 15 min | Starter service, about US$7 a month, billed by the second. Delete it after. |
| C | Set up the workspace, keys and demo data | 10 min | |
| D | Four small changes in One App's code | 20 min | |
| E | Connect One App's server | 10 min | |
| F | Build and install the APK | 30 min | Free EAS build |
| G | The demo | 15 min | |

Write your orbit experience address on a sticky note when you get it in step B4. This guide calls it **ORBIT_URL**, for example `https://orbit-experience.onrender.com`.

---

## A. Prepare orbit experience

**A1. Push the code to GitHub.** Render builds from GitHub, not from your laptop. orbit experience's repository is `github.com/work-deepti/orbit-X`, and most of the work is not committed yet.

```sh
cd "~/Code/Side Projects/orbit-experience"
git status                      # .env must NOT be listed; it is ignored on purpose
git add -A
git commit -m "orbit experience: console, EX index, deploy files"
git push origin main
```

**A2. Make the console password.**

```sh
npm run hash-password
```

Type a password of at least 12 characters, twice. It prints a line starting `scrypt$`: that's the **hash**. Keep the password in your password manager; you'll paste the hash in B2. The server never sees the password itself.

## B. Create orbit experience on Render

**B1.** In the [Render dashboard](https://dashboard.render.com), click **New** → **Blueprint**.

**B2.** Connect the `work-deepti/orbit-X` repository, and pick branch `main`.

- If you can't see it, click **Configure GitHub** and give Render access to that repository.
- It lives under the `work-deepti` account, which may not be the GitHub account Render already uses.

**B3.** Render reads `render.yaml` and lists two things:

- **orbit-experience**, a web service;
- **orbit-experience-db**, a Postgres database.

It asks for one value, `ADMIN_PASSWORD_HASH`: paste the `scrypt$…` line from A2. Click **Apply**.

**B4.** Wait about five minutes.

- Render makes the database first, then builds the container.
- In the service's **Logs** you'll see lines like `applied control …`, then the server starting.
- The address is at the top of the service page. That's your **ORBIT_URL**. If the name was taken, Render adds a few letters to it, so use exactly what it shows.

**B5. Check it.**

- Open `ORBIT_URL/healthz`. It should say `{"ok":true}`.
- Open `ORBIT_URL/app` and sign in as `admin` with your password from A2.
- The console is empty for now; that's expected.

**B6.** In the service's **Environment** tab, copy `IDENTITY_SECRET` into your password manager. It only matters if you ever move this data, but it can't be recovered later.

## C. Set up the workspace, keys and demo data

**C1.** On the service page, open the **Shell** tab. It's on paid plans only, which is one reason `render.yaml` uses Starter. Run:

```sh
cd /app && node scripts/go-live.ts --url ORBIT_URL
```

Replace `ORBIT_URL` with yours, with no `/app` on the end. It creates the Maruti Suzuki workspace, loads the signal types and the scoring method, and issues new keys. It ends with a block headed **Paste into One App**.

**C2. Copy that whole block into your password manager now.** The keys are shown only once. You need three of them:

| Line | Used in |
|---|---|
| `EXPERIENCE_SERVER_KEY=orb_server_…` | E1, One App's server |
| `EXPO_PUBLIC_EXPERIENCE_URL=…` | D2, the phone app |
| `EXPO_PUBLIC_EXPERIENCE_KEY=orb_mobile_…` | D2, the phone app |

**C3. Fill the Demo area with twelve weeks of made-up data,** so the score pages have something to show. In the same Shell, run these four commands one at a time:

```sh
node scripts/workspace.ts sandbox msil/demo
node scripts/configure.ts packs/msil-orbit.json --space msil/demo
node scripts/ex.ts method methods/msil.json --space msil/demo
node scripts/ex.ts demo --space msil/demo
```

The last one takes a minute or two and ends with a list of journeys and scores.

- Refresh the console and switch from **Live** to **Demo**.
- Today, Journeys and Explore now have charts.
- **Live** stays empty until the phone sends something.

## D. Change One App's code

Do these in `~/Code/Side Projects/one-app`.

**D1. Let the phone actually send (required).** Today the phone app never sends anything, even after the person says yes to "Help improve orbit". It remembers the answer but never tells the sending code. Without this fix, the APK sends nothing.

In `apps/mobile/src/lib/experience.ts`, add a second import under the first:

```ts
import { session } from "./api.ts";
import { prefsStore } from "./prefs.ts";
```

Further down, in `postEvent`, change one line:

```ts
// before
  if (!consent) return;
// after
  if (!consent && !prefsStore.get().analyticsConsent) return;
```

Now the phone sends only when the person has turned on "Help improve orbit" (on first launch, or under **Me**), and stops when they turn it off.

**D2. Point the APK at orbit experience.** In `apps/mobile/eas.json`, find the `preview` build. Add two lines to its `env`, using the values from C2:

```json
"env": {
  "EXPO_PUBLIC_API_URL": "https://one-app-bff.onrender.com",
  "EXPO_PUBLIC_EXPERIENCE_URL": "ORBIT_URL",
  "EXPO_PUBLIC_EXPERIENCE_KEY": "orb_mobile_…"
}
```

`EXPO_PUBLIC_EXPERIENCE_URL` is the bare address, with no `/collect`; the app adds that itself. Without this line, the phone guesses the address from One App's server and gets it wrong.

The mobile key can only *send* signals, and anyone can read it from inside an APK anyway, so it's fine in this file for a test. For the pilot, put it in EAS environment variables instead, and issue a fresh key.

**D3. Stop Render from switching the server back to "send nothing".** In One App's `render.yaml`, change:

```yaml
# before
      - key: ADAPTER_EXPERIENCE
        value: noop
# after
      - key: ADAPTER_EXPERIENCE
        value: http
      - key: EXPERIENCE_URL
        value: ORBIT_URL
      - key: EXPERIENCE_SERVER_KEY
        sync: false
```

Leave One App's `fly.toml` alone; it's for the pilot, not this test.

**D4. Check, then commit and push everything.** This includes the 35 task-timing changes that are still only on your laptop:

```sh
npm run typecheck
npm test
git add -A
git commit -m "experience: send phone signals after consent; point test build at orbit experience"
git push
```

`git add -A` also picks up the `inspiration/` folder. If that shouldn't go to GitHub, add the other files by name instead.

The push matters for two reasons:

- One App's server on Render rebuilds from GitHub, and the server half of task timing (`task-runs.ts`) isn't there yet. Without it, approvals never report their **Turnaround** in hours.
- The APK in F is built from these files too.

## E. Connect One App's server

**E1.** In Render, open **one-app-bff** → **Environment**, and set:

| Key | Value |
|---|---|
| `ADAPTER_EXPERIENCE` | `http` |
| `EXPERIENCE_URL` | ORBIT_URL |
| `EXPERIENCE_SERVER_KEY` | the `orb_server_…` key from C2 |

Click **Save, rebuild and deploy**.

If Render instead offers to sync the Blueprint (because of D3), accept it. It asks for `EXPERIENCE_SERVER_KEY`; paste the same key.

**E2.** When the deploy finishes, open `https://one-app-bff.onrender.com/healthz`. It should say ok.

## F. Build and install the APK

**F1.**

```sh
cd apps/mobile
npx eas-cli login        # the Expo account that owns the project (aditya-pandey)
npm run build:apk        # = eas build -p android --profile preview
```

It uploads the project and builds in Expo's cloud, which takes 15 to 25 minutes. It ends with a link and a QR code.

**F2.** On the Android phone, open the link and download the APK.

- When Android asks, allow installs from your browser.
- If an older orbit build is installed, this one installs over it.

**F3.** Don't use `npm run ota` (`eas update`) for this test.

- An update is built on your laptop, and it would leave out the two addresses from D2. The phone would go back to sending nothing.
- To change anything, build a new APK.

## G. The demo

**Two minutes before:**

- Open `https://one-app-bff.onrender.com/healthz` in a browser. One App's server is on Render's free plan, which sleeps after 15 quiet minutes and takes up to a minute to wake.
- Open the console at `ORBIT_URL/app`. Choose **Live**, then **Data → Signals**. Keep it on the screen you're sharing.

**G1. Sign in on the phone** as **Priya Singh** (Employee · Plant).

- On the first-launch screens, turn on **Help improve orbit**.
- If you skipped it, it's under **Me** → **Help improve orbit**.
- Nothing is sent until this is on. That's the consent rule doing its job.

**G2. Apply for leave:** choose dates, the type and a reason, then **Send**.

In the console, **Arriving now** shows, within a few seconds:

- `Viewed /leave-apply`
- `Started task "apply_leave"`
- `Completed "apply_leave" in 6 clicks (41.3s)`, with your own numbers
- the server's own `leave.applied`

Under **Each app**, orbit Mobile and orbit BFF change to **Sending**.

**G3. Show a drop-off.** Open **Book a meeting**, tap one suggestion, then go back. The feed shows `Dropped off "book_meeting" at describe_meeting`. This is how orbit sees where people give up.

**G4. Show turnaround.** Sign out, then sign in as **Rohit Verma** (Manager), Priya's manager. In **Inbox**, approve her leave. The feed shows the approval, then `Done after … hours`: the time from her request to his decision. Here that's a few minutes, so close to 0; with real requests it's what **Turnaround** measures.

**G5. Show a person.** Open **People** and pick the top name under recently active.

- Their profile shows the screens they used, each task they tried compared with everyone else, and their signals as they arrive.
- It's stored under a pseudonym; the staff ID never reaches the database.

**G6. Show what it becomes.** Switch to **Demo**, then open Today and Journeys.

- These are the same pages, filled with twelve weeks of made-up data.
- With only your test taps, Live shows no scores. That's deliberate:
  - a task needs **30 attempts** before it gets a score;
  - a group needs **10 people** before it is shown, so nobody can be singled out.

## What the phone measures

Each task has one ID from start to finish, so the steps of one attempt stay together.

| Signal | When | What it carries | Feeds |
|---|---|---|---|
| `task.started` | The task's screen opens, or the person first touches the form | Which task | Completion |
| `task.completed` | The task succeeds | **Taps**: each button or field used in the task. **Time** from start to finish, up to 1 hour. | Effort, completion |
| `task.abandoned` | The person leaves, or presses cancel | Taps, time, and **the step where they stopped** | Completion, "where people stop" |
| `error.shown` | An error appears during a task | A short error code only, never the message | Reliability |
| `request.resolved` | A manager decides (sent by One App's server) | Outcome, and **hours** from request to decision | Speed (Turnaround) |
| `screen.viewed` | Every screen | The screen's path | Journeys, People |
| `pulse.answered` | The person rates a task | Helpful or not, 1 to 5 | Sentiment |

Taps and time are counted **only inside a task**, not across the whole app. Scrolling isn't counted.

Seven tasks are measured on the phone today:

- view payslip, apply leave, approve a request, book a meeting, invite a visitor, claim an expense, raise a case.

Three have no One App screen yet:

- withdraw PF, regularise attendance, onboarding step.

Two signals the score uses are not sent by the phone yet. Their parts of the score stay blank, and the score says so rather than guessing:

- **Ratings (`pulse.answered`)** are asked only on the website, so phone sentiment stays blank.
- **App switches**, meaning leaving for another app mid-task, are never reported, so continuity stays blank.

## When something doesn't show

| You see | Likely cause | Fix |
|---|---|---|
| Nothing at all from the phone | "Help improve orbit" is off, or the APK was built before D1 and D2 | Turn it on under **Me**. Otherwise rebuild (F). |
| Phone signals arrive, but orbit BFF says **Nothing yet** | One App's server still has `noop`, or it was deployed before E1 | Check E1, and the deploy's logs |
| Phone can't sign in | One App's server is asleep | Open its `/healthz`, wait a minute, try again |
| The **Logs** of orbit experience show `INVALID_SOURCE_KEY` | A key was copied wrong | Settings → Connected apps → ⋯ → **New key**, then redo D2 and F (phone) or E1 (server) |
| Shell says `could not find msil/demo` | C3's commands ran out of order | Run them again, in order |
| The service never becomes healthy | `ADMIN_PASSWORD_HASH` is missing or was cut short | Environment tab: paste the whole `scrypt$…` line again |

## After the test

- In Render, open **orbit-experience** → **Settings** → **Delete**, and do the same for **orbit-experience-db**. The database deletes itself after 30 days in any case.
- Put One App's server back to `noop`, or leave it pointing at the next set-up.
- For the real pilot (Mumbai, backups, IT Security's sign-off), follow [deploy.md](deploy.md).
