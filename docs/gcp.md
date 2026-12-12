# Moving the trial to Google Cloud

For whoever moves the orbit experience trial from Render to Google Cloud. A junior developer can follow it: each step says what to do, then what it means.

Two set-ups, depending on the money:

| | **Part 1: Lean trial** (start here) | **Part 2: Pilot-grade** (later) |
|---|---|---|
| Server | Cloud Run, Singapore. Starts when someone visits and stops after about 15 quiet minutes | Cloud Run, Mumbai. Always on |
| Database | The Neon database you already have (Singapore, free) | Cloud SQL Postgres 18, Mumbai |
| First visit after a quiet spell | About 3–5 seconds (Render free: about 60) | Instant |
| Pages once awake | About 10× faster than Render free | The same |
| Data stays in India | No (Singapore) | Yes |
| Cost a month | About ₹0–100, inside the ₹952 monthly Developer Program credit | About ₹6,500–7,000 |
| Time to set up | 30 minutes | 1 hour more |

**Still made-up people only** (Priya Singh, Rohit Verma…) until IT Security agrees to real employee signals. See [deploy.md](deploy.md).

Both parts deploy the same `Dockerfile`, the same database design and the same `IDENTITY_SECRET`. Moving from Part 1 to Part 2 means copying the database and changing one address.

---

## The ideas you need

**A container (Docker image)** is the server packed with everything it needs: Node, the code and its four libraries. `Dockerfile` is the recipe. The same image runs on your Mac, Render, Cloud Run or MSIL's cloud. That is why changing host never changes the code. Adobe never shows you this layer.

**Cloud Run** runs a container for you. You give it the image; it gives you an HTTPS address, starts copies when requests arrive and stops them when none come. You never see a machine. That model is called *serverless*.

**Instances, minimum and maximum.**
- An *instance* is one running copy of the container.
- **Minimum 0** means none run when nobody visits, and you pay nothing. The next visitor waits while one starts. That wait is a *cold start*.
- **Minimum 1** keeps one warm all the time.
- **Maximum 1** is how orbit experience must run. Its rate limits, journey engine and refresh timers live in one process's memory, so two copies would do some work twice.

**Billing per request vs per instance.**
- **Per request** (Part 1): the instance gets the processor only while it answers a request. Between requests it is paused, and so are its timers.
- **Per instance** (Part 2, `--no-cpu-throttling`): the processor is always on, so timers keep running.
- orbit experience works in both modes. In per-request mode, a report first finishes any data refresh still waiting (`refreshIfWaiting` in `src/profiles.ts`), so numbers are never stale.
- Journeys and webhook deliveries (Actions) only move while someone is using it. That's fine for a trial, not for a pilot.

**Regions.** A region is a group of Google data centres in one city: `asia-southeast1` is Singapore, `asia-south1` is Mumbai.
- Keep the server and its database in the **same** region. A page makes several database queries, and each crossing between cities adds about 30–60 ms.
- Part 1 uses Singapore because Neon is there.

**Secrets.** Passwords and keys never go in code or in commands others can see.
- **Secret Manager** stores them encrypted, and Cloud Run hands them to the server as environment variables when it starts.
- Only the server's own Google account is allowed to read them.

**Service accounts and IAM.**
- A *service account* is a Google account for a program, not a person.
- Cloud Run runs as the project's default one: `PROJECT_NUMBER-compute@developer.gserviceaccount.com`.
- **IAM** (Identity and Access Management) decides what each account may do, through *roles*. We grant the server only the roles it needs; that rule is called *least privilege*.

**Cloud Build and Artifact Registry.**
- `gcloud run deploy --source .` uploads this folder. **Cloud Build** follows the `Dockerfile` to make the image.
- **Artifact Registry** stores the image.
- Cloud Run then runs it. On Render, this all happened behind one button.

**Credits.** Credits pay the bill before your card does. This account has two:
- **Welcome credit, ₹28,569.** One-off. It usually ends 90 days after sign-up; see **Billing → Credits** and open its row for the date.
- **Google Developer Program premium benefit, ₹952.** Renews every month until Nov 2027.

Part 1 fits inside the monthly ₹952. Part 2 would use the welcome credit for about three months, then cost about ₹6,000 a month on the card.

---

## Before you start

You need:
- a Google Cloud project with billing linked to the account that holds the credits (here: `orbit-x`, ID `orbit-x-517516`);
- the tools on your Mac:

  ```bash
  brew install --cask gcloud-cli
  brew install cloud-sql-proxy libpq
  ```

  `cloud-sql-proxy` and `libpq` are only needed for Part 2.

Every command runs in Terminal, in the orbit-experience folder:

```bash
cd "/Users/macbook/Code/Side Projects/orbit-experience"
```

Each step reads what it needs from files, so a new Terminal window is fine.

---

# Part 1: Lean trial

## 1. Sign in and choose the project, 5 minutes

```bash
gcloud init
```

1. Choose to sign in with a new account, and use the Google account that has the credits in the browser.
2. Pick the project **orbit-x-517516**. Don't create another one.
3. If it asks for a default region or zone, say no.

Then:

```bash
gcloud auth application-default login
gcloud config set run/region asia-southeast1
gcloud billing projects describe orbit-x-517516 --format='value(billingEnabled,billingAccountName)'
```

The last command must print `True` and a billing account. If it prints `False`, open **Billing → Account management** in the console and link the project.

*What happened:*
- `gcloud init` signed **you** in, so commands act as you.
- `application-default login` signs in **programs** on this Mac, such as the database tunnel in Part 2.
- `config set` saves the default region, so you don't type it each time.

## 2. Switch on the services and give the server its permissions, 3 minutes

```bash
gcloud services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com secretmanager.googleapis.com

PROJECT_ID=$(gcloud config get project)
SA="$(gcloud projects describe "$PROJECT_ID" --format='value(projectNumber)')-compute@developer.gserviceaccount.com"
for ROLE in roles/run.builder roles/secretmanager.secretAccessor; do
  gcloud projects add-iam-policy-binding "$PROJECT_ID" --member="serviceAccount:$SA" --role="$ROLE" --condition=None --quiet > /dev/null && echo "granted $ROLE"
done
```

You should see two `granted` lines.

*What happened:*
- Google Cloud has hundreds of services. Each is switched off until a project turns it on (an *API* is a service's front door).
- Then the server's service account got two roles: building the image (`run.builder`) and reading secrets (`secretAccessor`). Nothing more.

## 3. Store the four secrets, 5 minutes

Secrets live next to the server, in Singapore. None is typed or shown.

1. **The database address.** The same Neon address the trial uses now:

   ```bash
   grep '^DATABASE_URL=' .env.trial | cut -d= -f2- | tr -d '\n' | gcloud secrets create orbit-database-url --replication-policy=user-managed --locations=asia-southeast1 --data-file=-
   ```

2. **The identity secret.** It must be the same, or pseudonyms stop matching:

   ```bash
   grep '^IDENTITY_SECRET=' .env.trial | cut -d= -f2- | tr -d '\n' | gcloud secrets create orbit-identity-secret --replication-policy=user-managed --locations=asia-southeast1 --data-file=-
   ```

3. **A new session secret.** Everyone signs in again once:

   ```bash
   openssl rand -hex 32 | tr -d '\n' | gcloud secrets create orbit-session-secret --replication-policy=user-managed --locations=asia-southeast1 --data-file=-
   ```

4. **The console password**, kept the same:
   - In Render, open **orbit-experience** → **Environment**.
   - Next to `ADMIN_PASSWORD_HASH`, click the eye and copy the value.
   - Then run this. It reads the clipboard, so the value never appears on screen:

   ```bash
   pbpaste | tr -d '\n' | gcloud secrets create orbit-admin-password-hash --replication-policy=user-managed --locations=asia-southeast1 --data-file=-
   ```

   For a new password instead: run `npm run hash-password`, copy what it prints, then run the same line.

Each prints `Created version [1] of the secret […]`.

*What happened:*
- The `|` (pipe) passes one command's output straight into the next, so the secret goes from the file into Google without being printed.
- Secrets have *versions*. To change one later, add a new version and redeploy; old versions stay until you delete them.

## 4. Deploy, 10 minutes

```bash
gcloud run deploy orbit-experience \
  --source . --region asia-southeast1 --allow-unauthenticated \
  --cpu 1 --memory 1Gi --cpu-boost \
  --min-instances 0 --max-instances 1 \
  --set-env-vars NODE_ENV=production,HOST=0.0.0.0,TRUST_PROXY=true,COOKIE_SECURE=true,ADMIN_USER=admin,RATE_LIMIT_COLLECT=300,RATE_LIMIT_DECIDE=120 \
  --set-secrets DATABASE_URL=orbit-database-url:latest,IDENTITY_SECRET=orbit-identity-secret:latest,SESSION_SECRET=orbit-session-secret:latest,ADMIN_PASSWORD_HASH=orbit-admin-password-hash:latest
```

- If it asks to create an Artifact Registry repository, answer **Y**.
- It ends with `Service URL: https://orbit-experience-….run.app`. That is **ORBIT_URL**; write it down.

*What the flags mean:*
- `--allow-unauthenticated`: anyone may reach the address. orbit experience has its own sign-in, and `/collect` checks app keys.
- `--cpu 1 --memory 1Gi`: one processor and 1 GB while running. Render free gave about a tenth of a processor.
- `--cpu-boost`: extra processor while starting, so cold starts are shorter.
- `--min-instances 0 --max-instances 1`: nothing runs when idle, and never more than one copy.
- `--set-env-vars`: the plain settings. `TRUST_PROXY=true` because Google's front door passes on the visitor's address.
- `--set-secrets`: the four secrets from step 3, given to the server as environment variables.
- `PORT` isn't set: Cloud Run tells the server to use 8080, and the server reads `PORT`.
- `.gcloudignore` keeps `.env` files out of the upload.

Check it:
1. `ORBIT_URL/health` shows `{"ok":true}`. Not `/healthz`: Cloud Run keeps paths ending in "z" for itself and answers 404.
2. `ORBIT_URL/app`: sign in as `admin` with the same password as before.
3. Choose **Demo**: Overview shows the EX ring.

Wait 20 minutes, open it again, and time the cold start.

## 5. Point One App at the new address, 10 minutes

The keys stay the same, because the database is the same. Only the address changes.

1. In Render, open **one-app-bff** → **Environment**.
   - Set `EXPERIENCE_URL` to **ORBIT_URL**.
   - Click **Save, rebuild and deploy**.
2. In Render, open **one-app-web** → **Environment**.
   - Set `VITE_EXPERIENCE_URL` to **ORBIT_URL** followed by `/collect`.
   - Save, then **Manual Deploy** → **Clear build cache & deploy**.
3. When both finish, test it:
   - open `ORBIT_URL/app` → **Live** → **Data → Signals** in one tab;
   - in another tab, apply for leave as Priya on the One App website;
   - the signals arrive within seconds.

*Why the website needs a rebuild:* a website is built into fixed files. Settings named `VITE_…` are written into those files at build time, so changing one means building again. The server reads its settings when it starts, so a restart is enough.

## 6. Switch off Render's copy, and guard the credits, 5 minutes

1. In Render, open **orbit-experience** → **Settings** → **Suspend Web Service**. One App's two services stay.
2. Set a budget:
   - In the console, open **Billing** → **Budgets & alerts** → **Create budget**.
   - Pick project **orbit-x**, set **₹950** a month, and keep the emails at 50%, 90% and 100%.

*Why:* a budget doesn't stop spending; it emails you. Cloud bills grow quietly, so every project gets one on day one.

## Day to day

- **After you push to orbit-x**, deploy with one line. It keeps every setting:

  ```bash
  gcloud run deploy orbit-experience --source . --region asia-southeast1
  ```

- **Before a demo**, keep it warm so nobody sees a cold start:

  ```bash
  gcloud run services update orbit-experience --region asia-southeast1 --min-instances 1
  ```

  Afterwards, set it back with `--min-instances 0`. A warm instance costs a little for every hour it waits, paid from the credits.

- **See what it is doing:**

  ```bash
  gcloud run services logs read orbit-experience --region asia-southeast1 --limit 50
  ```

- **Laptop commands** still use Neon directly, exactly as before:

  ```bash
  ENV_FILE=.env.trial node scripts/ex.ts demo --space msil/demo
  ```

## When something doesn't work

| What you see | Why | What to do |
|---|---|---|
| Deploy fails with `PERMISSION_DENIED` while building | Step 2's roles take a few minutes to apply | Wait 2 minutes, then deploy again |
| The revision is not ready, or the container failed to start | Usually a secret it can't read, or a wrong value | Read the logs (Day to day); a missing role means step 2 again |
| `--allow-unauthenticated` is refused | An organisation policy | This project has no organisation; check the console says **No organization** |
| The first page takes 10 seconds or more | Cloud Run and Neon both woke from sleep | Normal after a quiet spell; use the demo command before showing it |
| Signals stop after step 5 | The website was built before the change | Repeat **Clear build cache & deploy** on one-app-web |

---

# Part 2: Pilot-grade (Mumbai, always on, Cloud SQL)

**When to do this:**
- the trial needs to be instant all the time;
- or the data must stay in India;
- or you want journeys and webhooks to run without visitors.

It costs about ₹6,500–7,000 a month: Cloud Run always on, about $45–55, plus Cloud SQL `db-g1-small`, about $26–30. The welcome credit covers about three months while it lasts.

The copy below was rehearsed against a throwaway Postgres 18. Every row arrived, and the server started on the copy unchanged.

*New ideas here:*
- **Cloud SQL** is a database Google runs for you: backups, patches and restarts are its job.
- **Cloud SQL Auth Proxy** is a private tunnel from your Mac to it. It uses your Google sign-in instead of an open port.
- **A Unix socket** is how Cloud Run reaches Cloud SQL: a file path (`/cloudsql/…`) instead of a network address.

**A. Turn on the database service and permission:**

```bash
gcloud services enable sqladmin.googleapis.com
PROJECT_ID=$(gcloud config get project)
SA="$(gcloud projects describe "$PROJECT_ID" --format='value(projectNumber)')-compute@developer.gserviceaccount.com"
gcloud projects add-iam-policy-binding "$PROJECT_ID" --member="serviceAccount:$SA" --role=roles/cloudsql.client --condition=None --quiet > /dev/null && echo granted
```

**B. Create the database** (about 10 minutes of waiting):

```bash
gcloud sql instances create orbit-db \
  --database-version=POSTGRES_18 --edition=ENTERPRISE --tier=db-g1-small \
  --region=asia-south1 --storage-type=SSD --storage-size=10GB --storage-auto-increase \
  --backup-start-time=20:30 --retained-backups-count=7 --deletion-protection
```

- `db-g1-small` allows 50 connections; the server holds about 10. The cheaper `db-f1-micro` allows only 25.
- Backups run at 02:00 India time.

**C. Make the user and `.env.gcp`** (this Mac's settings for the new database; git ignores it):

```bash
DB_PASSWORD=$(openssl rand -hex 24)
IDENTITY_SECRET=$(grep '^IDENTITY_SECRET=' .env.trial | cut -d= -f2-)
printf 'DB_PASSWORD=%s\nDATABASE_URL=postgresql://orbit:%s@127.0.0.1:5434/orbit\nIDENTITY_SECRET=%s\n' "$DB_PASSWORD" "$DB_PASSWORD" "$IDENTITY_SECRET" > .env.gcp
git check-ignore .env.gcp
gcloud sql users create orbit --instance=orbit-db --password="$DB_PASSWORD"
```

`git check-ignore` must print `.env.gcp`.

**D. Open the tunnel** in a second Terminal tab, and leave it running:

```bash
cd "/Users/macbook/Code/Side Projects/orbit-experience"
cloud-sql-proxy --port 5434 "$(gcloud sql instances describe orbit-db --format='value(connectionName)')"
```

Back in the first tab, create the database, so that `orbit` owns it:

```bash
DB_PASSWORD=$(grep '^DB_PASSWORD=' .env.gcp | cut -d= -f2-)
/opt/homebrew/opt/libpq/bin/psql "postgresql://orbit:$DB_PASSWORD@127.0.0.1:5434/postgres" -c 'CREATE DATABASE orbit'
```

**E. Copy everything from Neon.** Keep testers away while it runs:

```bash
NEON_URL=$(grep '^DATABASE_URL=' .env.trial | cut -d= -f2-)
GCP_URL=$(grep '^DATABASE_URL=' .env.gcp | cut -d= -f2-)
/opt/homebrew/opt/libpq/bin/pg_dump --no-owner --no-privileges "$NEON_URL" \
  | /opt/homebrew/opt/libpq/bin/psql "$GCP_URL" -v ON_ERROR_STOP=1 --quiet --single-transaction --output=/dev/null \
  && echo "COPY DONE"
for URL in "$NEON_URL" "$GCP_URL"; do
  /opt/homebrew/opt/libpq/bin/psql "$URL" -tA -c "select (select count(*) from ws_msil_prod.events) || ' live, ' || (select count(*) from ws_msil_demo.events) || ' demo signals'"
done
```

- The two count lines must match.
- `--single-transaction` means all or nothing: if anything fails, nothing is copied, and you can run it again.
- Use the full path to `pg_dump`: the Mac's own version 16 can't read Neon's Postgres 18.

**F. Secrets in Mumbai, then deploy a Mumbai service:**

```bash
DB_PASSWORD=$(grep '^DB_PASSWORD=' .env.gcp | cut -d= -f2-)
CONN=$(gcloud sql instances describe orbit-db --format='value(connectionName)')
printf %s "postgresql://orbit:${DB_PASSWORD}@/orbit?host=/cloudsql/${CONN}" | gcloud secrets create orbit-database-url-mumbai --replication-policy=user-managed --locations=asia-south1 --data-file=-
gcloud run deploy orbit-experience \
  --source . --region asia-south1 --allow-unauthenticated \
  --cpu 1 --memory 1Gi --no-cpu-throttling --cpu-boost \
  --min-instances 1 --max-instances 1 --execution-environment gen2 \
  --add-cloudsql-instances "$CONN" \
  --set-env-vars NODE_ENV=production,HOST=0.0.0.0,TRUST_PROXY=true,COOKIE_SECURE=true,ADMIN_USER=admin,RATE_LIMIT_COLLECT=300,RATE_LIMIT_DECIDE=120 \
  --set-secrets DATABASE_URL=orbit-database-url-mumbai:latest,IDENTITY_SECRET=orbit-identity-secret:latest,SESSION_SECRET=orbit-session-secret:latest,ADMIN_PASSWORD_HASH=orbit-admin-password-hash:latest
```

- `--no-cpu-throttling` (billed per instance) plus `--min-instances 1` keeps the processor on, so timers and the open database connection keep working.
- The other three secrets are read from Singapore; that's allowed.

**G. Switch over:**
1. Point One App at the new Mumbai address (Part 1, step 5).
2. Delete the Singapore service:

   ```bash
   gcloud run services delete orbit-experience --region asia-southeast1
   ```

3. Keep Neon for a week, then delete it.
4. Laptop commands now use the tunnel and `ENV_FILE=.env.gcp`.

**To pause Part 2 between pilots** (a stopped database costs only its storage):

```bash
gcloud run services update orbit-experience --region asia-south1 --min-instances 0
gcloud sql instances patch orbit-db --activation-policy NEVER
```

**To start it again:**

```bash
gcloud sql instances patch orbit-db --activation-policy ALWAYS
gcloud run services update orbit-experience --region asia-south1 --min-instances 1
```

---

**Security, in one line each:**
- Secrets live in Secret Manager. Only the server's service account can read them.
- Part 2's database has no open address. Only Cloud Run and the tunnel reach it, and both need a Google sign-in.
- Part 1's data stays in Singapore, as on Render. Part 2's stays in India.
- One App's own server and website still run on Render, outside India.
