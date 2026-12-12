# Deploying orbit experience

For the developer or IT engineer who puts orbit experience on a server and connects One App to it. You need a terminal, the [Fly CLI](https://fly.io/docs/flyctl/install/) (or another container host) and access to a Postgres database.

orbit experience is **one container and one Postgres database**. The container serves the console, receives signals from apps (`/collect`) and answers One App's server. The database keeps everything: one schema per workspace sandbox (`ws_msil_prod`, `ws_msil_dev`…) plus a `control` schema for workspaces, users and keys.

If you know Adobe: the container is the Edge Network plus the Experience Platform UI, the database is the data lake, and `go-live` is creating the production datastream and copying its ID into the app.

---

## 1. Choose where it runs

Employee data should stay in India (DPDP Act). Where it runs for real is IT Security's decision. Until then, this guide sets up a **pilot**:

| Part | Pilot choice | Why |
|---|---|---|
| Container | Fly.io, region `bom` (Mumbai), `fly.toml` in this repo | One App's server is already set up for Fly in `bom` |
| Database | A managed Postgres in Mumbai: AWS RDS (`ap-south-1`), Azure Database for PostgreSQL (Central India) or Google Cloud SQL (`asia-south1`) | Fly's own managed Postgres does not run in Mumbai |

Use whichever cloud MSIL IT already has an account with. `Dockerfile` runs on any container host, so moving later means pointing a new host at the same database.

`render.yaml` (a free Render service in Singapore, with a free Neon database in Singapore) is for a free trial with made-up people only. Don't send real employee signals to it. The step-by-step for that trial is [test-demo.md](test-demo.md). To make the trial fast, [gcp.md](gcp.md) moves it to Google Cloud Run: Part 1 keeps Neon and costs almost nothing; Part 2 runs always on in Mumbai with Cloud SQL, which also suits the pilot if MSIL IT chooses Google.

## 2. Make the database

- One empty database (for example `orbit_experience`) and one user that **owns** it. The app creates schemas as workspaces are added, so the user needs `CREATE` on the database.
- Use the database's **direct** address, not a connection pooler in transaction mode. The server keeps one connection open with `LISTEN` to hear when keys and signal types change, and poolers break that.
- Require SSL. Add `?sslmode=require` to the address.
- Switch on daily backups and point-in-time restore, kept for at least 7 days.
- Only the orbit experience server should be able to reach it. On RDS or Azure, that means a security group or firewall rule that lets in the server's outbound address and nothing else. IT sets this up.

You end with one address, for example:

```
postgres://orbit:<password>@orbit-db.xxxx.ap-south-1.rds.amazonaws.com:5432/orbit_experience?sslmode=require
```

## 3. Make the secrets

| Secret | How to make it | Notes |
|---|---|---|
| `DATABASE_URL` | From step 2 | |
| `ADMIN_USER` | Choose one, e.g. `admin` | The first console login. Company sign-in (SSO) is not built yet. |
| `ADMIN_PASSWORD_HASH` | `npm run hash-password` on your laptop, then type the password | Store the password in the team's password manager. Only the hash goes to the server. |
| `SESSION_SECRET` | `openssl rand -hex 32` | Signs login cookies. Changing it signs everyone out, nothing worse. |
| `IDENTITY_SECRET` | `openssl rand -hex 32` | Turns employee IDs into pseudonyms. **Set once, never change, never lose.** A new value splits every employee's history in two. Put a copy in the key safe before you set it. |

The server refuses to start in production without `ADMIN_PASSWORD_HASH`, `SESSION_SECRET` and `IDENTITY_SECRET`.

## 4. Put it on Fly

From this repository:

```sh
fly auth login
fly apps create orbit-experience          # pick another name if it's taken, and change "app" in fly.toml to match

fly secrets set --stage \
  DATABASE_URL='postgres://…?sslmode=require' \
  ADMIN_USER=admin \
  ADMIN_PASSWORD_HASH='scrypt$…' \
  SESSION_SECRET="$(openssl rand -hex 32)" \
  IDENTITY_SECRET='<the value you put in the key safe>'

fly deploy --ha=false                     # one machine, on purpose (see "Limits")
fly scale count 1
curl https://orbit-experience.fly.dev/healthz     # {"ok":true}
```

On start, the container applies every pending migration, then serves. A failed migration stops the start, so a half-migrated database never serves traffic.

Open `https://orbit-experience.fly.dev/app` and sign in with `ADMIN_USER` and your password.

## 5. Go live for One App

### 5a. Set up the workspace and keys

Run this once. It creates the `msil` workspace, loads the MSIL pack and scoring method, and issues **new random keys**. The pack's own keys (`orbit_msil_web_dev`…) are predictable dev keys and never work in production.

```sh
fly ssh console -C "sh -c 'cd /app && node scripts/go-live.ts \
  --url https://orbit-experience.fly.dev \
  --web-origin https://<One App web address>'"
```

It prints a block of settings. **Copy it into the team's password manager straight away**: the keys are shown only once, and only their hashes are stored.

Running it again is safe. It adds what is missing and keeps keys that already work. `--new-keys` replaces all of them, for example after a leak. To replace a single key, use Settings, Connected apps, ⋯, New key instead.

### 5b. Point One App at it

Mostly settings. One App needs one code fix first: its phone app never sends anything, even after the person agrees (step D1 of [test-demo.md](test-demo.md)). One App's own changes for task timing must also be committed and pushed, or Turnaround and Avg. time stay empty.

**One App server (`apps/bff`)**

- In One App's `fly.toml` (and `render.yaml`), change `ADAPTER_EXPERIENCE = "noop"` to `"http"`.
- Then:

```sh
fly secrets set -a one-app-bff \
  EXPERIENCE_URL=https://orbit-experience.fly.dev \
  EXPERIENCE_SERVER_KEY=orb_server_…
```

**One App website (`apps/web`)**

- Set `VITE_EXPERIENCE_URL=https://orbit-experience.fly.dev/collect` and `VITE_EXPERIENCE_KEY=orb_web_…` where the site is built.
- Then rebuild and deploy it. These values are fixed into the site when it is built. Without them, a deployed site sends nothing.

**One App phone app (`apps/mobile`)**

- Set `EXPO_PUBLIC_EXPERIENCE_URL=https://orbit-experience.fly.dev` and `EXPO_PUBLIC_EXPERIENCE_KEY=orb_mobile_…` in the EAS environment.
- Then make a new build or publish an update. Without them, the app guesses the address from the BFF's, and that guess only works on a laptop.

### 5c. Check it

1. Use One App for a minute: open the home screen and start and finish a task.
2. In the console, choose **Live** and open **Data → Signals**. Under **Each app**, orbit Web, orbit Mobile and orbit BFF should say **Sending**. The **Arriving now** feed shows each signal as it lands.

If an app still says **Nothing yet**, see "When something is wrong" below.

## 6. Release a new version

```sh
git pull
npm test
fly deploy
```

Migrations are add-only (a rule of this project), so older code still runs against a newer database. To go back, run `fly releases --image`, then `fly deploy --image <the previous image>`.

## 7. Backups and restore

The database provider's daily backups and point-in-time restore are the main safety net. For a copy you hold yourself:

```sh
pg_dump --format=custom --no-owner "$DATABASE_URL" > orbit-$(date +%F).dump
```

To restore:

1. Make a new empty database.
2. Restore into it: `pg_restore --no-owner -d "$NEW_DATABASE_URL" orbit-YYYY-MM-DD.dump`.
3. Point `DATABASE_URL` at it and redeploy.

A restore only works with the **same `IDENTITY_SECRET`**. Practise a restore once before the pilot starts.

## 8. Limits today

- **One machine only.** Rate limits, the journey engine and the profile refresh timers live in memory. Two machines would count and send twice. `fly.toml` keeps exactly one, always on.
- **Signals can be lost during downtime.** One App's current telemetry has no queue on the phone. Moving One App to `@orbit-experience/sdk` (`packages/sdk`) fixes this.
- **One shared admin password.** Company sign-in, an independent security review and a load test are still to do (HANDOFF section 8).

## 9. When something is wrong

| You see | Likely cause | Fix |
|---|---|---|
| Server won't start: "ADMIN_PASSWORD_HASH and SESSION_SECRET must be set" | A secret is missing | `fly secrets list`, then set the missing one |
| App says **Nothing yet** | One App still has `ADAPTER_EXPERIENCE=noop`, or the web or phone build was made before the settings were added | Check 5b, then rebuild |
| Browser console: blocked by CORS | One App's web address isn't allowed | Settings → Connected apps → Allowed websites, or run go-live again with `--web-origin` |
| `INVALID_SOURCE_KEY` | Wrong or replaced key, or a dev key | Use the key go-live printed, or issue a new one |
| `TEST_TRAFFIC_BLOCKED` | A test event sent to production | Expected. Send tests to `msil/dev` |
| Server can't reach the database | Firewall or security group | Allow the Fly app's outbound address, and check `?sslmode=require` |
