# Moving the trial to Google Cloud (Mumbai)

For whoever moves the orbit experience trial from Render + Neon to Google Cloud. The result is the same link-anyone-can-try trial, only fast:
- it never sleeps;
- it has about ten times the processor;
- the server and database both sit in Mumbai, so the data stays in India.

It takes about an hour, a third of it waiting.

**Still made-up people only** (Priya Singh, Rohit Verma…) until IT Security agrees to real employee signals. See [deploy.md](deploy.md).

Nothing in orbit experience changes: it is the same `Dockerfile`, the same database and the same `IDENTITY_SECRET`. The data is copied across, so One App keeps its keys and only needs the new address.

---

## What you end up with

```
 tester's browser
   │
   ├─► One App website        https://one-app-web.onrender.com           (unchanged)
   │      │
   │      ├─► One App server  https://one-app-bff.onrender.com            (unchanged)
   │      ▼        ▼
   └──────► orbit experience  https://orbit-experience-….a.run.app        (Cloud Run, Mumbai)
                   │  private socket, no open port
                   ▼
              Cloud SQL Postgres 18 (Mumbai), daily backups
```

| Part | Google service | Setting that matters |
|---|---|---|
| orbit experience | Cloud Run, `asia-south1` | **Min 1 instance**: never sleeps. **CPU always on** (`--no-cpu-throttling`, which Google bills per instance): the timers and the open `LISTEN` connection keep working between visits. **Max 1 instance**: no timer runs twice |
| Its database | Cloud SQL for PostgreSQL 18, `db-g1-small` | Never sleeps. Daily backups, kept 7 days. Allows 50 connections; the server uses about 10 |
| Secrets | Secret Manager, stored in Mumbai only | Never typed into a command or shown on screen |

**Cost:** about US$75–85 a month, paid from credits:
- Cloud Run, always on: about $45–55;
- Cloud SQL: about $26–30.

New-account credits usually expire after 90 days, so set a budget alert (step 9).

Keep a note open. You'll fill in two things:

| Name in this guide | What it is | Example |
|---|---|---|
| **PROJECT_ID** | Your Google Cloud project's ID (not its name) | `orbit-trial-482910` |
| **ORBIT_URL** | The new address, printed in step 7 | `https://orbit-experience-abc123xyz-el.a.run.app` |

**Every command runs in Terminal, in the orbit-experience folder.** Start there:

```bash
cd "/Users/macbook/Code/Side Projects/orbit-experience"
```

Each step reads what it needs from files, so a new Terminal window is fine.

---

## 1. Install Google's tools, 10 minutes

```bash
brew install --cask gcloud-cli
brew install cloud-sql-proxy libpq
```

- `gcloud` is Google Cloud's command line.
- `cloud-sql-proxy` is a private tunnel from this Mac to the database.
- `libpq` brings `pg_dump` and `psql` version 19. The `pg_dump` already on this Mac is version 16, which can't copy from Neon's Postgres 18.

Close Terminal, open it again, `cd` back to the folder, then:

```bash
gcloud init
```

1. A browser opens. Sign in with the Google account that has the credits.
2. Back in Terminal, pick the project with the credits. If you have none yet, choose to create one, for example `orbit-trial`.
3. If it asks for a default region or zone, skip it.

Then:

```bash
gcloud auth application-default login
gcloud config set run/region asia-south1
gcloud config get project
```

- The first line opens the browser once more. It lets the tunnel act as you.
- The last line prints **PROJECT_ID**. Write it down.

## 2. Switch on the services, 3 minutes

```bash
gcloud services enable run.googleapis.com sqladmin.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com secretmanager.googleapis.com
```

Then give the server's own Google account the three permissions it needs:
- build the image;
- reach the database;
- read the secrets.

```bash
PROJECT_ID=$(gcloud config get project)
SA="$(gcloud projects describe "$PROJECT_ID" --format='value(projectNumber)')-compute@developer.gserviceaccount.com"
for ROLE in roles/run.builder roles/cloudsql.client roles/secretmanager.secretAccessor; do
  gcloud projects add-iam-policy-binding "$PROJECT_ID" --member="serviceAccount:$SA" --role="$ROLE" --condition=None --quiet > /dev/null && echo "granted $ROLE"
done
```

You should see three `granted` lines.

## 3. Create the database, 15 minutes (mostly waiting)

```bash
gcloud sql instances create orbit-db \
  --database-version=POSTGRES_18 --edition=ENTERPRISE --tier=db-g1-small \
  --region=asia-south1 --storage-type=SSD --storage-size=10GB --storage-auto-increase \
  --backup-start-time=20:30 --retained-backups-count=7 --deletion-protection
```

- It ends with a table showing `orbit-db` as `RUNNABLE`.
- Backups run at 02:00 India time (20:30 UTC).
- `--deletion-protection` stops anyone deleting it by accident.

## 4. Make the orbit user and the empty database, 5 minutes

Make `.env.gcp`. It is this Mac's settings for the new database, and git ignores it. It holds:
- a new random database password;
- the laptop address, through the tunnel on port 5434;
- the **same** `IDENTITY_SECRET` as the trial.

```bash
DB_PASSWORD=$(openssl rand -hex 24)
IDENTITY_SECRET=$(grep '^IDENTITY_SECRET=' .env.trial | cut -d= -f2-)
printf 'DB_PASSWORD=%s\nDATABASE_URL=postgresql://orbit:%s@127.0.0.1:5434/orbit\nIDENTITY_SECRET=%s\n' "$DB_PASSWORD" "$DB_PASSWORD" "$IDENTITY_SECRET" > .env.gcp
git check-ignore .env.gcp
```

The last line must print `.env.gcp`. If it prints nothing, stop and ask.

Create the user:

```bash
gcloud sql users create orbit --instance=orbit-db --password="$(grep '^DB_PASSWORD=' .env.gcp | cut -d= -f2-)"
```

**Open the tunnel.** Open a second Terminal tab (⌘T), `cd` to the folder, and run:

```bash
cloud-sql-proxy --port 5434 "$(gcloud sql instances describe orbit-db --format='value(connectionName)')"
```

- Wait for `The proxy has started successfully and is ready for new connections!`.
- Leave this tab running. Go back to the first tab.

Now create the database. Because the `orbit` user creates it, `orbit` owns it, which the server needs:

```bash
DB_PASSWORD=$(grep '^DB_PASSWORD=' .env.gcp | cut -d= -f2-)
/opt/homebrew/opt/libpq/bin/psql "postgresql://orbit:$DB_PASSWORD@127.0.0.1:5434/postgres" -c 'CREATE DATABASE orbit'
```

It prints `CREATE DATABASE`.

## 5. Copy the data from Neon, 5 minutes

This copies everything:
- the workspace and its Live, Dev and Demo areas;
- the app keys, so One App's keys keep working;
- the allowed website;
- all signals, about 175 MB.

**Before you start:** no one should use the trial during the copy. A signal sent while it runs stays on Neon.

```bash
NEON_URL=$(grep '^DATABASE_URL=' .env.trial | cut -d= -f2-)
GCP_URL=$(grep '^DATABASE_URL=' .env.gcp | cut -d= -f2-)
/opt/homebrew/opt/libpq/bin/pg_dump --no-owner --no-privileges "$NEON_URL" \
  | /opt/homebrew/opt/libpq/bin/psql "$GCP_URL" -v ON_ERROR_STOP=1 --quiet --single-transaction --output=/dev/null \
  && echo "COPY DONE"
```

- It takes about a minute and ends with `COPY DONE`.
- It runs as one transaction: if anything fails, nothing is copied, and you can run it again.

Check that both sides match:

```bash
for URL in "$NEON_URL" "$GCP_URL"; do
  /opt/homebrew/opt/libpq/bin/psql "$URL" -tA -c "select (select count(*) from ws_msil_prod.events) || ' live, ' || (select count(*) from ws_msil_demo.events) || ' demo signals'"
done
```

The two lines must be the same.

## 6. Store the secrets, 5 minutes

Four secrets go into Secret Manager, kept in Mumbai only. None is typed or shown.

1. **The database address the server uses.** It uses the private socket, not the tunnel:

   ```bash
   DB_PASSWORD=$(grep '^DB_PASSWORD=' .env.gcp | cut -d= -f2-)
   CONN=$(gcloud sql instances describe orbit-db --format='value(connectionName)')
   printf %s "postgresql://orbit:${DB_PASSWORD}@/orbit?host=/cloudsql/${CONN}" | gcloud secrets create orbit-database-url --replication-policy=user-managed --locations=asia-south1 --data-file=-
   ```

2. **The identity secret.** It must be the same one, or the pseudonyms stop matching:

   ```bash
   grep '^IDENTITY_SECRET=' .env.gcp | cut -d= -f2- | tr -d '\n' | gcloud secrets create orbit-identity-secret --replication-policy=user-managed --locations=asia-south1 --data-file=-
   ```

3. **A new session secret.** Everyone signs in again once:

   ```bash
   openssl rand -hex 32 | tr -d '\n' | gcloud secrets create orbit-session-secret --replication-policy=user-managed --locations=asia-south1 --data-file=-
   ```

4. **The console password.** It stays the same as now.
   - In Render, open **orbit-experience** → **Environment**.
   - Next to `ADMIN_PASSWORD_HASH`, click the eye, then copy the value.
   - Then run this. It reads the copied value from the clipboard, so it never appears on screen:

   ```bash
   pbpaste | tr -d '\n' | gcloud secrets create orbit-admin-password-hash --replication-policy=user-managed --locations=asia-south1 --data-file=-
   ```

   If you'd rather have a new password: run `npm run hash-password`, copy the line it prints, then run the same `pbpaste` command.

Each command prints `Created version [1] of the secret […]`.

## 7. Deploy orbit experience, 10 minutes

```bash
CONN=$(gcloud sql instances describe orbit-db --format='value(connectionName)')
gcloud run deploy orbit-experience \
  --source . --region asia-south1 --allow-unauthenticated \
  --cpu 1 --memory 1Gi --no-cpu-throttling --cpu-boost \
  --min-instances 1 --max-instances 1 --execution-environment gen2 \
  --add-cloudsql-instances "$CONN" \
  --set-env-vars NODE_ENV=production,HOST=0.0.0.0,TRUST_PROXY=true,COOKIE_SECURE=true,ADMIN_USER=admin,RATE_LIMIT_COLLECT=300,RATE_LIMIT_DECIDE=120 \
  --set-secrets DATABASE_URL=orbit-database-url:latest,IDENTITY_SECRET=orbit-identity-secret:latest,SESSION_SECRET=orbit-session-secret:latest,ADMIN_PASSWORD_HASH=orbit-admin-password-hash:latest
```

- If it asks to create an Artifact Registry repository, answer **Y**.
- It uploads the folder (without `.env` files, see `.gcloudignore`), builds the `Dockerfile` in Google Cloud Build, then starts it.
- It ends with `Service URL: https://orbit-experience-….run.app`. That is **ORBIT_URL**.
- `PORT` is not set: Cloud Run gives the server port 8080 itself.

Check it:
1. Open `ORBIT_URL/healthz`. It shows `{"ok":true}`.
2. Open `ORBIT_URL/app` and sign in as `admin`, with the same password as before.
3. Choose **Demo**. Overview shows the EX ring at once, with no one-minute wait.

**Later updates:** after you push to orbit-x, run this one line from the folder:

```bash
gcloud run deploy orbit-experience --source . --region asia-south1
```

It keeps every setting above.

To deploy on every push instead, as Render did:
1. In the Google Cloud console, open **Cloud Run** → **orbit-experience** → **Set up continuous deployment**.
2. Choose GitHub and `aditya-pandey/orbit-x`, branch `^main$`, build type **Dockerfile**.

## 8. Point One App at the new address, 10 minutes

The keys stay the same: only the address changes.

1. In Render, open **one-app-bff** → **Environment**.
   - Set `EXPERIENCE_URL` to **ORBIT_URL**.
   - Click **Save, rebuild and deploy**.
2. In Render, open **one-app-web** → **Environment**.
   - Set `VITE_EXPERIENCE_URL` to **ORBIT_URL** followed by `/collect`.
   - Save, then **Manual Deploy** → **Clear build cache & deploy**. The address is fixed into the website when it is built.
3. When both deploys finish, test it:
   - open `ORBIT_URL/app` → **Live** → **Data → Signals** in one tab;
   - in another tab, open the One App website and apply for leave as Priya.
   - The screens, the task and `leave.applied` arrive within seconds.

## 9. Switch off the old trial, and guard the credits, 5 minutes

1. In Render, open **orbit-experience** → **Settings** → **Suspend Web Service**. One App's two services stay on.
2. Keep Neon for a week as a backup, then delete its project.
3. Set a budget:
   - In the Google Cloud console, open **Billing** → **Budgets & alerts** → **Create budget**.
   - Pick this project and set an amount, for example ₹8,000 a month.
   - Keep the emails at 50%, 90% and 100%.

**To pause it** (for example between demos):

```bash
gcloud run services update orbit-experience --region asia-south1 --min-instances 0
gcloud sql instances patch orbit-db --activation-policy NEVER
```

- The server then sleeps like Render did, but wakes in seconds.
- A stopped database costs only its storage.

To start it again:

```bash
gcloud sql instances patch orbit-db --activation-policy ALWAYS
gcloud run services update orbit-experience --region asia-south1 --min-instances 1
```

## Running laptop commands against it

1. Open the tunnel (step 4, second tab).
2. Use `.env.gcp` in place of `.env.trial`. For example, to remake the Demo data:

   ```bash
   ENV_FILE=.env.gcp node scripts/ex.ts demo --space msil/demo
   ```

## When something doesn't work

| What you see | Why | What to do |
|---|---|---|
| Step 7 fails with `PERMISSION_DENIED` while building | The permissions from step 2 take a few minutes to apply | Wait 2 minutes, then run step 7 again |
| Step 7 says the revision is not ready, or the container failed to start | Usually a secret it can't read, or a wrong database address | Run `gcloud run services logs read orbit-experience --region asia-south1 --limit 50` and look at the last lines |
| The tunnel says it can't find default credentials | Step 1's second sign-in was skipped | Run `gcloud auth application-default login` |
| Step 5 says `server version mismatch` | The old `pg_dump` 16 ran | Use the full path `/opt/homebrew/opt/libpq/bin/pg_dump`, as written |
| Step 5 says something `already exists` | The database isn't empty, from an earlier attempt | In the first tab, run `psql … /postgres -c 'DROP DATABASE orbit'`, then `CREATE DATABASE orbit` (as in step 4), then step 5 again |
| Step 3 refuses `POSTGRES_18` | Not offered in that region yet | The error lists what is offered. Use the newest one; Postgres 17 also takes this copy |
| `--allow-unauthenticated` is refused | An organisation policy (common on work accounts) | Use a project in a personal account, or ask the organisation's admin |
| Signals stop after step 8 | The website was built before the change | Repeat **Clear build cache & deploy** on one-app-web |

**Security, in one line each:**
- The database has no open address. Only Cloud Run and the tunnel can reach it, and both need a Google sign-in.
- Secrets live in Secret Manager in Mumbai.
- orbit experience's data stays in India. One App's own server and website still run on Render, outside India.
