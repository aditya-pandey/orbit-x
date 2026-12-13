# Free trial: a link anyone can try

For whoever sets up a free trial: One App's website and orbit experience on the internet, so you can send two or three people a link, they try One App once, and their signals fill orbit experience. Everything here is free. It takes about an hour, most of it waiting for builds.

**Use only One App's made-up people** (Priya Singh, Rohit Verma…), never real employees. The free services run in Singapore; the real pilot runs in Mumbai and follows [deploy.md](deploy.md).

**Nothing here is thrown away later.**
- This is the same container, database design and set-up script the pilot uses.
- Moving up means copying the database to a Mumbai Postgres (`pg_dump`, then `pg_restore`), keeping the same `IDENTITY_SECRET`, and deploying the same `Dockerfile` there.

---

## What you end up with

```
 tester's browser
   │
   ├─► One App website        https://one-app-web.onrender.com     (new, step 6)
   │      │
   │      ├─► One App server  https://one-app-bff.onrender.com      (already there)
   │      │        │ leave applied, approved…
   │      ▼        ▼
   └──────► orbit experience  https://orbit-experience.onrender.com (new, step 4)
                   │
                   ▼
              Neon Postgres (Singapore, free)                        (new, step 1)
```

| Part | Where | Free limits that matter |
|---|---|---|
| orbit experience | Render, free web service | Sleeps after 15 quiet minutes. The next visit wakes it in about a minute. |
| Its database | Neon, free | 1 GB. A thousand signals use under 1 MB, and the demo data about 85 MB. Doesn't expire. |
| One App website | Render, free static site | Never sleeps |
| One App server | Render, free (as now) | Sleeps like orbit experience. With no disk, it **forgets its own data** (leave requests and so on) each time it sleeps. orbit experience keeps every signal. |

Keep a note open as you go. You'll fill in four things:

| Name in this guide | What it is | Example |
|---|---|---|
| **NEON_URL** | The database address | `postgresql://neondb_owner:…@ep-…ap-southeast-1.aws.neon.tech/neondb?sslmode=require&channel_binding=require` |
| **ORBIT_URL** | orbit experience's address | `https://orbit-experience.onrender.com` |
| **WEB_URL** | One App website's address | `https://one-app-web.onrender.com` |
| The keys | Printed in step 7 | `orb_server_…`, `orb_web_…` |

---

## 1. Make the database (Neon), 5 minutes

1. Go to [neon.com](https://neon.com) and sign up with GitHub. No card is needed.
2. Create a project:
   - name: `orbit-x-trial`;
   - region: **AWS Asia Pacific (Singapore)**;
   - Postgres version: the default.
3. Click **Connect**. Switch **Connection pooling off**, so the host has no `-pooler` in it, then copy the address. That's **NEON_URL**.

   It must be the direct address. orbit experience keeps one connection open to hear about new keys, and a pooled connection breaks that.

## 2. Make your secrets, 5 minutes

In a terminal, in the orbit experience folder:

```sh
cd "$HOME/Code/Side Projects/orbit-experience"
npm run hash-password        # type a console password (12+ characters) twice; it prints scrypt$…
openssl rand -hex 32         # prints 64 letters and digits: this is your IDENTITY_SECRET
```

Put the password, the `scrypt$…` line and the `IDENTITY_SECRET` in your password manager.

Then make a file called `.env.trial` in the same folder, holding exactly two lines:

```
DATABASE_URL=NEON_URL
IDENTITY_SECRET=the 64 characters from openssl
```

Git ignores `.env.*` files, so this never goes to GitHub. Your laptop uses it in step 7 to set up the same database the server uses.

## 3. Put orbit experience on GitHub, 2 minutes

Render builds from GitHub.

```sh
git status                   # .env and .env.trial must NOT be listed
git add -A
git commit -m "orbit experience: console, EX index, deploy files"
git push origin main
```

## 4. Create orbit experience on Render, 10 minutes

1. In the [Render dashboard](https://dashboard.render.com), click **New** → **Blueprint**.
2. Pick the `aditya-pandey/orbit-x` repository and branch `main`.
   - If you can't see it, click **Configure GitHub** and give Render access to it.
3. Render reads `render.yaml` and asks for three values:

   | Key | Paste |
   |---|---|
   | `ADMIN_PASSWORD_HASH` | the `scrypt$…` line |
   | `IDENTITY_SECRET` | the 64 characters, the **same** as in `.env.trial` |
   | `DATABASE_URL` | NEON_URL |

   Click **Apply**.
4. Wait about 5 minutes. The **Logs** show `applied control …` lines, then the server starting.
5. The address at the top of the service page is **ORBIT_URL**. Check it:
   - `ORBIT_URL/healthz` says `{"ok":true}`;
   - at `ORBIT_URL/app`, you can sign in as `admin` with your password.

## 5. Get One App ready, 10 minutes

In `$HOME/Code/Side Projects/one-app`:

1. **Stop Render switching One App's server back to "send nothing".** In `render.yaml`, change:

   ```yaml
         - key: ADAPTER_EXPERIENCE
           value: noop
   ```

   to:

   ```yaml
         - key: ADAPTER_EXPERIENCE
           value: http
         - key: EXPERIENCE_URL
           value: ORBIT_URL
         - key: EXPERIENCE_SERVER_KEY
           sync: false
   ```

2. **Commit and push everything.** This includes the task-timing work that is still only on your laptop; without it, approvals never report how long they took.

   ```sh
   npm run typecheck && npm test
   git add -A                 # or name files, if inspiration/ shouldn't go to GitHub
   git commit -m "experience: connect to orbit experience trial"
   git push
   ```

The website needs no code change. Its settings come in step 8.

## 6. Create One App's website on Render, 5 minutes

1. In Render, click **New** → **Static Site**, then pick One App's repository (`aditya-pandey/ex-oneapp`).
2. Fill in:

   | Field | Value |
   |---|---|
   | Name | `one-app-web` |
   | Branch | `main` |
   | Build command | `npm ci && npm run build -w @one/web` |
   | Publish directory | `apps/web/dist` |

3. Click **Create Static Site**.
   - This first build won't reach anything yet, because its settings come in step 8. That's fine.
   - Its address is **WEB_URL**.
4. Open **Redirects/Rewrites** and add one rule, so a page link like `WEB_URL/leave` works when opened directly:
   - Source `/*`
   - Destination `/index.html`
   - Action **Rewrite**

## 7. Set up the workspace, keys and demo data, 10 minutes

On your laptop, in the orbit experience folder:

```sh
ENV_FILE=.env.trial node scripts/go-live.ts --url ORBIT_URL --web-origin WEB_URL
```

It creates the Maruti Suzuki workspace, allows the website to send to it, loads the signal types and the scoring method, and prints a block headed **Paste into One App**.

**Copy that block into your password manager now.** The keys are shown only once. Running it again is safe and keeps them.

Then fill the **Demo** area with twelve weeks of made-up data, so the score pages have something to show. Run these one at a time; the last takes a few minutes over the internet:

```sh
ENV_FILE=.env.trial node scripts/workspace.ts sandbox msil/demo
ENV_FILE=.env.trial node scripts/configure.ts packs/msil-orbit.json --space msil/demo
ENV_FILE=.env.trial node scripts/ex.ts method methods/msil.json --space msil/demo
ENV_FILE=.env.trial node scripts/ex.ts demo --space msil/demo
```

## 8. Connect One App, 10 minutes

**One App's server:**

1. In Render, open **one-app-bff** → **Environment**, and set:

   | Key | Value |
   |---|---|
   | `ADAPTER_EXPERIENCE` | `http` |
   | `EXPERIENCE_URL` | ORBIT_URL |
   | `EXPERIENCE_SERVER_KEY` | the `orb_server_…` key |

2. Click **Save, rebuild and deploy**.

If Render offers to sync the Blueprint instead, accept it and paste the same key.

**One App's website:**

1. In Render, open **one-app-web** → **Environment**, and add:

   | Key | Value |
   |---|---|
   | `VITE_API_URL` | `https://one-app-bff.onrender.com` |
   | `VITE_EXPERIENCE_URL` | ORBIT_URL followed by `/collect` |
   | `VITE_EXPERIENCE_KEY` | the `orb_web_…` key |

2. Click **Manual Deploy** → **Clear build cache & deploy**.

These values are fixed into the site when it is built, so every later change needs another deploy.

## 9. Try it yourself, then send the link

1. Wake everything: open `https://one-app-bff.onrender.com/healthz` and `ORBIT_URL/healthz`, and wait until both answer.
2. In one tab, open `ORBIT_URL/app`. Choose **Live**, then **Data → Signals**.
3. In another tab, open **WEB_URL**:
   - pick **Priya Singh**;
   - say **Allow** to "Help improve orbit" (nothing is sent without it);
   - apply for leave.
4. Within seconds, **Arriving now** shows:
   - the screens;
   - `Started task "apply_leave"`;
   - `Completed "apply_leave" in … clicks (…s)`;
   - the server's `leave.applied`.

   Under **Each app**, orbit Web and orbit BFF say **Sending**.

Then send this to your testers:

> Please try orbit, our new employee app: **WEB_URL**
> The first load can take a minute. Pick any person, allow "Help improve orbit", and try two things: apply for leave, and look at a payslip or book a meeting.
> It uses made-up people, so nothing is real.

**To see the Live Overview fill up:**
- it needs **10 different people who each tried a task**;
- with three testers, ask each to sign out and do one task as three or four different people;
- until then, the empty page says how many so far;
- scores per task need 30 attempts each, so the **Demo** area is where to show the full score pages.

## When something doesn't show

| You see | Likely cause | Fix |
|---|---|---|
| The website loads, but nothing arrives | "Help improve orbit" wasn't allowed, or the site was built before step 8 | Allow it (also under **Me**). Otherwise redeploy the site with **Clear build cache**. |
| Browser console says blocked by CORS | WEB_URL isn't allowed | Run step 7's first command again with the exact WEB_URL, with no `/` on the end |
| Website can't sign in | One App's server is asleep | Open its `/healthz`, wait a minute, try again |
| orbit BFF says **Nothing yet** | One App's server still has `noop`, or it was deployed before step 8 | Check its Environment, and redeploy |
| orbit experience won't start: "IDENTITY_SECRET must be set" | A value is missing in step 4 | Environment tab: add it, the same value as `.env.trial` |
| Step 7 says it can't connect | NEON_URL is the pooled one, or Neon's project is asleep | Use the direct address, then run it again; Neon wakes in a second |

## Optional: the phone app

The website is the easiest way to share. If you also want the APK to send signals:

1. **Consent bug: already fixed in One App.** The phone used to send nothing even after the person said yes. `postEvent` in `apps/mobile/src/lib/experience.ts` now reads the saved choice.
2. **Point the build at orbit experience.** In `apps/mobile/eas.json`, under `build.preview.env`:
   - `"EXPO_PUBLIC_EXPERIENCE_URL": "ORBIT_URL"`, the bare address with no `/collect` (already set to the Cloud Run address);
   - `"EXPO_PUBLIC_EXPERIENCE_KEY": "orb_mobile_…"`, the Live mobile key from go-live. **Not set yet.** Without it the phone sends a laptop-only key that the hosted orbit rejects. You can also keep it out of the file as an EAS environment variable (`npx eas-cli env:create`); the APK carries it either way.
3. **Commit, push, then build:**

   ```sh
   cd apps/mobile && npx eas-cli login && npm run build:apk
   ```

   Install the APK from the link it gives you. Don't use `npm run ota` for this test: an update built on your laptop leaves those two values out.

## What the apps measure

Each task attempt has one ID from start to finish:

| Signal | When | What it carries |
|---|---|---|
| `task.started` | The task's page opens, or its form is first touched | Which task |
| `task.completed` | It succeeds | Taps and fields used in the task, and time from start to finish (up to 1 hour) |
| `task.abandoned` | The person leaves or cancels | Taps, time, and the step where they stopped |
| `error.shown` | An error appears | A short code, never the message |
| `request.resolved` | A manager decides (sent by One App's server) | Outcome, and hours from request to decision |
| `pulse.answered` | The person rates a task (website only, for now) | Helpful or not |
| `screen.viewed` | Every page | The page's path |

Scrolling isn't counted. Three tasks have no One App screen yet: withdraw PF, regularise attendance, onboarding step.

## After the trial

- To keep it: carry on. Nothing expires.
- To make it fast: move it to Google Cloud with [gcp.md](gcp.md). Part 1 keeps this Neon database and fits the monthly Developer Program credit; Part 2 is always on, with the data in Mumbai. One App only gets the new address.
- To stop it: delete **orbit-experience** and **one-app-web** in Render, delete the Neon project, and set One App's server back to `noop`.
- To move up to the pilot: follow [deploy.md](deploy.md). Copy the data over only if it's worth keeping, which for made-up people it usually isn't.
