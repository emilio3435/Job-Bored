# Command Center — Setup Guide

A beautiful, open-source job search dashboard powered by Google Sheets.

Read-only mode works out of the box — just point it at any published Google Sheet. Sign in with Google to unlock write-back: update statuses, mark jobs as applied, and add notes directly from the dashboard.

**Free automation (no maintainer-hosted discovery service):** the dashboard is static; **you** run job discovery (Apps Script, GitHub Actions, n8n, etc.) and paste your **discovery webhook URL**. See the [README](README.md#free-automation-without-maintainer-hosting) options table and **[AUTOMATION_PLAN.md](AUTOMATION_PLAN.md)**; all in-repo template paths are collected under [BYO automation templates](#byo-automation-templates) below.

**Deep link:** append `?setup=discovery` to the dashboard URL to open **Discovery drawer → Connection** focused on the discovery webhook field (see [URL Parameters](README.md#url-parameters) in the README).

**Discovery paths (not only webhooks):** [docs/DISCOVERY-PATHS.md](docs/DISCOVERY-PATHS.md) explains manual Pipeline entry, scheduled jobs (GitHub Actions, Apps Script triggers), and the optional **Run discovery** POST — with diagrams. **Apps Script:** step-by-step [integrations/apps-script/WALKTHROUGH.md](integrations/apps-script/WALKTHROUGH.md).

**Daily refresh schedule (new):** pick a time in **Discovery drawer → Automation → Schedule** and install a cross-platform scheduler (launchd / systemd / Task Scheduler) with one copy-paste command, or generate a GitHub Actions workflow file. Full walkthrough: **[docs/SETTINGS-SCHEDULE.md](docs/SETTINGS-SCHEDULE.md)** — includes a Windows-first section for PowerShell users.

## BYO automation templates

Copy-paste automation you deploy into **your** Google, GitHub, Cloudflare, or agent environment. The **Run discovery** POST shape and Pipeline rules are defined in **[AGENT_CONTRACT.md](AGENT_CONTRACT.md)**.

- **[`integrations/apps-script/`](integrations/apps-script/)** — Deploy as web app; paste the `/exec` URL into **Discovery drawer → Connection → Discovery webhook URL**. **Step-by-step:** [WALKTHROUGH.md](integrations/apps-script/WALKTHROUGH.md).
- **[`templates/github-actions/`](templates/github-actions/)** — Scheduled workflow (server-side POST; useful when the browser hits CORS).
- **[`templates/cloudflare-worker/`](templates/cloudflare-worker/)** — Optional Worker relay (CORS) to your target URL (e.g. Apps Script `/exec`).
- **[`integrations/n8n/`](integrations/n8n/)** — n8n HTTP workflow notes (BYO instance).
- **[`integrations/openclaw-command-center/`](integrations/openclaw-command-center/)** — OpenClaw / agent **`SKILL.md`** for discovery + sheet rows.

For a phased roadmap, see **[AUTOMATION_PLAN.md](AUTOMATION_PLAN.md)**. Full doc index: **[docs/README.md](docs/README.md)**.

---

## Get JobBored

JobBored runs on your computer. The hosted website can't hold your setup, so
it points you here.

- **On a Mac:** [Download JobBored for Mac](https://github.com/emilio3435/jobbored-desktop/releases/latest).
  The app carries everything it needs (no git, Node or Terminal). Open it, and
  it opens JobBored in your browser. Until the first app release is published,
  use the command below and double-click `start.command` in the JobBored folder.
- **On Windows or Linux, or to run it from source:** install git and Node.js
  24.x, then run:

  ```bash
  git clone https://github.com/emilio3435/Job-Bored.git && cd Job-Bored && ./start.sh
  ```

  `./start.sh` starts the dashboard, the scraper and the discovery worker, and
  opens JobBored when it's ready.

Open http://localhost:8080 and follow the one setup flow — step 1 signs you in with Google and creates your Sheet.

### Set up from your phone over Tailscale

With Tailscale Serve forwarding this computer's JobBored dashboard, open
`https://<this-machine>.<your-tailnet>.ts.net` on a phone signed in to Tailscale
as the **same user who owns this computer's Tailscale node**. Add that exact
HTTPS address to your Google OAuth client's authorized JavaScript origins for
the Google sign-in step. Onboarding and Settings then use this computer's local
JobBored services through Serve. Other tailnet users cannot use those setup
controls; if Tailscale is stopped on this computer, start it and reload.

## Quick Start

Use **Node.js 24.x** with npm 11.x for local scripts and the Browser Use discovery worker. The repo includes `.nvmrc` and `.node-version`. For what works on macOS / Linux / native Windows, see the **[OS support matrix](README.md#os-support)** in the README.

Packaged defaults:

- `JOBBORED_REPO` defaults to `~/Job-Bored` for installed/local automation. If
  your clone is elsewhere, export `JOBBORED_REPO=/path/to/clone`.
- Local JobBored state defaults to `~/.jobbored/`.
- Local discovery worker config/env defaults to
  `~/.jobbored/browser-use-discovery/worker-config.json` and
  `~/.jobbored/browser-use-discovery/.env`.
- Application materials default to `~/.jobbored/applications`. Cover letters
  and tailored resumes are drafted on the local scraper server using the model
  you picked at setup. Playwright is optional for PDF; without it the 3-page
  HTML master is REVIEW and the QA report notes `pdf_skipped`.

### Pick one setup path

**1. Dashboard (core OSS path)**

```bash
git clone https://github.com/emilio3435/Job-Bored.git ~/Job-Bored
cd ~/Job-Bored
npm install
npm start
```

Open http://localhost:8080 and follow the one setup flow — step 1 signs you in with Google and creates your Sheet. No manual Settings edits needed. Discovery worker can be
absent; the dashboard remains useful for reading/writing your `Pipeline`
Sheet. (`npm run web-only` serves the dashboard alone, without the scraper.)

**2. Local discovery worker**

```bash
npm run setup:discovery
npm run dev          # dashboard + scraper + local discovery worker
```

To run the worker on its own (e.g. with the dashboard hosted elsewhere), use
`npm run discovery:worker:start-local`.

Put real local keys only in
`~/.jobbored/browser-use-discovery/.env` or another ignored env file pointed to
by `BROWSER_USE_DISCOVERY_WORKER_ENV`. The worker reads
`BROWSER_USE_DISCOVERY_WORKER_CONFIG` /
`BROWSER_USE_DISCOVERY_CONFIG_PATH` for its config and
`BROWSER_USE_DISCOVERY_STATE_DB_PATH` for discovery memory and
`BROWSER_USE_DISCOVERY_RUN_STATE_DIR` for atomic run lifecycle snapshots.
The run-state directory defaults beside the state database. `npm run doctor` reports
which pieces are configured without printing secret values.

Dependency lockfiles committed by the repository are expected. `npm run doctor`
accepts the tracked Browser Use discovery lockfile and warns only when an extra,
untracked lockfile appears.

**3. Optional materials drafts (local scraper)**

Cover letters and tailored resumes are drafted on the local scraper server
using the model you picked at setup (Gemini Flash is the recommended pin).
Packages land in `~/.jobbored/applications`. Playwright is optional for PDF;
missing it skips PDF and the 3-page HTML master is REVIEW, not READY.

The older Hermes job-hunt tree is still installable if you want those scripts:

```bash
npm run setup:hermes
npm run doctor:hermes
```

This installs `integrations/hermes-job-hunt/` into `~/.hermes/job-hunt`,
creates/uses `.venv`, installs `requirements.txt`, and checks Google Python
dependencies, worker config, Sheet-read readiness when you provide
`JOBBORED_DOCTOR_GOOGLE_ACCESS_TOKEN`, and materials folders. Automated form
submit remains shelved unless Emilio explicitly asks `ASSIST APPLY <company>`.

### 1. Create a Google Client ID

Google calls it a Client ID. It takes about 10 minutes, and you only do it
once. Step 1 of the setup flow shows these same steps, each with a link.

1. [Create a project](https://console.cloud.google.com/projectcreate) in Google
   Cloud Console. Any name works.
2. [Set up the OAuth consent screen](https://console.cloud.google.com/apis/credentials/consent):
   pick **External**, name the app **JobBored**, and add your email. Under
   **Audience**, add yourself as a test user.
3. Under [**Data access**](https://console.cloud.google.com/auth/scopes), add
   the scope `https://www.googleapis.com/auth/spreadsheets`.
4. [Enable the Google Sheets API](https://console.cloud.google.com/apis/library/sheets.googleapis.com).
5. [Create an OAuth client ID](https://console.cloud.google.com/apis/credentials/oauthclient)
   with application type **Web application**. Under **Authorized JavaScript
   origins**, add `http://localhost:8080` (and your deployment URL, if you
   deploy one). Leave redirect URIs empty.
6. Click **Create** and copy the **Client ID** (it ends in
   `.apps.googleusercontent.com`).

Google treats `localhost` and `127.0.0.1` as different addresses. Add the one
in your address bar, or add both.

When you sign in, Google says **"Google hasn't verified this app"**. It's your
own app: click **Advanced → Go to JobBored (unsafe)**. If Google shows
**Error 403: access_denied**, your account isn't a test user yet (step 2).

**What JobBored asks Google for**

| Permission | Why | When |
| --- | --- | --- |
| See, edit, create and delete your Google Sheets (`…/auth/spreadsheets`) | Read and write your Pipeline sheet. Google's permission covers all your sheets; JobBored only opens the sheet it creates or the one you paste. | Always |
| Your name and email (`userinfo.email`, `userinfo.profile`) | Show who is signed in and greet you by name | Always |
| Optional: Apps Script webhook (`script.projects`, `script.deployments`, plus the [Apps Script API](https://script.google.com/home/usersettings) turned on) | Deploy the Apps Script discovery stub from the Discovery drawer | Only if you choose that path |

### 2. Create or connect your Sheet

- **Create new (recommended):** step 1 of the setup flow creates a sheet named
  "JobBored Pipeline {date}" in your Google Drive, owned by you, with only the
  `Pipeline` headers.
- **Connect existing:** in step 1, choose **Connect an existing sheet
  instead** and paste its link. It needs a tab named `Pipeline` with the
  headers below in row 1.

**Blank sheet by hand:** create a new Google Sheet, rename the first tab to
`Pipeline`, and paste these 30 headers into row 1 (columns A–AD), then connect
it as an existing sheet:

```text
Date Found	Title	Company	Location	Link	Source	Salary	Fit Score	Priority	Tags	Fit Assessment	Contact	Status	Applied Date	Notes	Follow-up Date	Talking Points	Last contact	Did they reply?	Logo URL	Search Match	Favorite	Dismissed At	Approval Status	Edit Lock	Work Mode	Scorer	Last Seen	Possible Duplicate	Summary
```

**Copy the template:** [Make a copy →](https://docs.google.com/spreadsheets/d/1pVFwPlvu3FqIhlC8YDuRpVA2v6A2fOjRX02TEiMoXRI/copy).
Google's Make a copy duplicates every row in the template, so delete any rows below the header before you connect it.

### 3. Finish setup in the dashboard

Open http://localhost:8080 and follow the one setup flow — step 1 signs you in with Google and creates your Sheet.
Paste your Client ID when it asks. JobBored keeps your Google access token in
this tab only; new tabs sign you in again quietly. Your Client ID and Sheet
link are saved in this browser, so the normal setup path needs no manual
`config.js` edits.

Your Sheet ID is the long segment in the spreadsheet URL (between `/d/` and `/edit`). You can paste **either** the full URL **or** the ID alone into the dashboard — the app extracts the ID automatically.

```
https://docs.google.com/spreadsheets/d/THIS_IS_YOUR_SHEET_ID/edit
```

The `?sheet=` URL parameter also accepts a full URL or a raw id.

### 4. Deploy

The source `index.html` contains partial includes. Before any static-host deploy,
run `node scripts/assemble-index.mjs --write` and publish the assembled document
as the deployed `index.html`, alongside the remaining static assets. Publishing
the raw checkout produces an incomplete dashboard.

- **GitHub Pages** — choose **Settings → Pages → Source: GitHub Actions**; the
  included workflow assembles and deploys the complete artifact
- **Vercel** — configure the static build to assemble first and promote
  `index.assembled.html` to the deployed `index.html`
- **Netlify** — use a build-based deploy with the same assembly/promotion step
- **Cloudflare Pages** — connect the repo and publish an assembled staging directory
- **Local** — `npm run web-only` and open `http://localhost:8080` (the dev
  server expands the `<!-- @include -->` partials; naive static servers like
  `python3 -m http.server` do not, so the dashboard renders incomplete)

For GitHub Pages-specific setup, including safe `config.js` options, GitHub Actions-generated config, OAuth origins, relay CORS, and hosted/local-worker expectations, see **[docs/GITHUB-PAGES.md](docs/GITHUB-PAGES.md)**.

> **Hosted mode is unsupported for now.** Run the dashboard and discovery worker locally. A Cloudflare relay deployed with `npm run cloudflare-relay:deploy` answers `401` to any caller without its per-dashboard `RELAY_TOKEN` bearer; only a local dashboard receives that token (from `GET /__proxy/discovery-relay-token`). See [templates/cloudflare-worker/README.md](templates/cloudflare-worker/README.md).

---

## Recommended: enable the SerpApi Google Jobs source

The discovery worker at `integrations/browser-use-discovery/` has three source lanes. The highest-quality one — `serpapi_google_jobs` — queries Google Jobs directly, which has already indexed every ATS board on the web (Greenhouse, Lever, Ashby, Workday, SmartRecruiters, iCIMS, etc.). Enabling it skips the brittle "scrape each company's career page" step and produces far more clean matches per run.

**Without SerpApi**, the worker runs but tends to produce few matches, especially for enterprise companies on Workday/iCIMS that block scrapers.

**Takes ~2 minutes. Free tier is 100 searches/month.**

1. Sign up at [serpapi.com](https://serpapi.com/users/sign_up) — 100 free searches per month (~20 daily discovery runs).
2. Copy your API key from the [SerpApi dashboard](https://serpapi.com/manage-api-key).
3. Add it to `~/.jobbored/browser-use-discovery/.env`:
   ```
   SERPAPI_API_KEY=paste-your-key-here
   ```
4. Restart the worker (`npm run discovery:worker:start-local`) so the new env var loads.

The dashboard's **Discovery drawer → Sources** sub-tab shows a live "✓ Configured" badge once it's working. If the key is unset, the lane just skips — no errors.

For $50/month you can upgrade to 5000 searches — plenty for daily refresh + multiple ad-hoc runs.

---

## URL Parameters

You can override the Sheet ID via URL parameter:

```
https://your-dashboard.com?sheet=YOUR_SHEET_ID
```

This is useful for sharing dashboard links or switching between multiple job search sheets.

---

## Features

### Reading your sheet

- **Private copy (default after “Make a copy”):** configure OAuth and **Sign in with Google**. The app loads data with the Sheets API — you do **not** need to publish the sheet to the web.
- **Without OAuth:** the sheet must be **published** or shared so anyone with the link can **view** it, so the unauthenticated CSV/gviz endpoints work.

### Read-Only dashboard (no sign-in required, if sheet is public)

- View all jobs in your pipeline
- Stage filters (Inbox default, Applied, Interviewing, Negotiating), priority, and search
- Sort by fit score, date, company, or priority
- View computed Daily Brief (from Pipeline only)
- Auto-refreshes every 5 minutes

### Write-Back (requires Google sign-in)

- Update job status with one click
- **Mark Applied** opens a confirmation for the applied date, source, optional receipt/checklist note, and follow-up date. The Sheet write starts only after confirmation and offers a short Undo window.
- Inline notes editing
- **Last contact** and **Did they reply?** (columns R–S when present in the sheet)
- Optimistic updates with toast notifications

### Run discovery (optional, no sign-in required)

- **Run discovery** sends a POST to `discoveryWebhookUrl` in `config.js` so your agent (Hermes, n8n, Apps Script, etc.) can start **another** search pass.
- Each request includes `schemaVersion` **1**, a new `variationKey`, and optional `discoveryProfile` from **Discovery drawer → Search** (target roles, locations, keywords — stored in IndexedDB on this device). The shared payload builder also adds a non-secret profile snapshot and deterministic search plan when current resume/preferences/schedule context is available.
- Immediately before the POST, the drawer renders the effective roles, locations, sources, and company filters from that canonical payload. An unknown-only company allowlist fails closed unless unrestricted fallback was explicitly approved.
- Local worker runs may include a transient `googleAccessToken` for that run only. It lets the user-owned worker write to the Sheet without storing OAuth credentials; it is stripped from persisted config/state and must not be logged raw.
- The Browser Use discovery worker writes run summaries to a `DiscoveryRuns` tab when configured. The dashboard reads that tab for run history; missing `DiscoveryRuns` is fine until the first logged run.
- The dashboard-managed **Apps Script deploy is only a stub** for webhook verification and `[CC test]` smoke tests. It does **not** discover real jobs unless you replace that code with real logic or point the dashboard at another discovery engine.
- If your real discovery engine runs locally, the recommended path is the discovery wizard's one-click **Tailscale** setup (**Discovery drawer → "Set it up for me"** — stable HTTPS URL, no rotation). The ngrok fallback is **JobBored → Cloudflare Worker → ngrok URL → local worker webhook**: start with `npm run discovery:bootstrap-local`, then use **Discovery drawer → Connection → Local worker + ngrok** to review the autofilled public target and **Cloudflare relay** to deploy the Worker and paste the Worker URL back into **Discovery drawer → Connection → Discovery webhook URL**.
- Your endpoint must allow **CORS** from your dashboard origin. See the JSON example under **&ldquo;Run discovery&rdquo; webhook** below, the **[webhook receiver checklist](AGENT_CONTRACT.md#webhook-receiver-checklist-copy-paste)** in [AGENT_CONTRACT.md](AGENT_CONTRACT.md), and [docs/CONTRACT-CHANGELOG.md](docs/CONTRACT-CHANGELOG.md) when the contract changes.

#### Public URL: 3 ways

The bootstrap exposes your local worker through one of three transports. Pick with `--tunnel` (or let `auto` choose): `npm run discovery:bootstrap-local -- --tunnel <kind>`.

- **`cloudflare-quick`** *(zero-signup default)* — an anonymous `cloudflared` tunnel that prints a `https://<random>.trycloudflare.com` URL. No account, no domain. Install `cloudflared` ([downloads](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/)) and `auto` picks this. The URL **rotates** on every restart, so the keepalive resyncs the relay's `TARGET_URL` automatically.
- **`cloudflare-named`** *(stable)* — a **stable** hostname bound to **your own Cloudflare domain** through a `cloudflared` *named* tunnel that you set up yourself ([guide](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/)). Bootstrap only **reads** the config — it never creates the tunnel. Set `BROWSER_USE_DISCOVERY_TUNNEL_HOSTNAME` (your stable hostname, e.g. `discovery.example.com`) and, for the autostart, `BROWSER_USE_DISCOVERY_TUNNEL_NAME` (the tunnel's name) in `integrations/browser-use-discovery/.env` or the environment. A stable URL never rotates, so the keepalive **skips** resync entirely.
- **`ngrok`** *(fallback)* — the original path. Needs an [ngrok authtoken](https://dashboard.ngrok.com/get-started/your-authtoken); rotates on the free tier, so the keepalive resyncs like the quick tunnel.

`auto` selects in priority order: **named** (if a hostname is configured) → **quick** (if `cloudflared` is installed) → **ngrok**.

**Keep the tunnel up across reboots** (Cloudflare transports): `npm run discovery:tunnel:autostart:install` registers a per-user launchd (macOS) / systemd-user (Linux) service that restarts `cloudflared` on crash and at login, reusing whichever transport the last bootstrap settled on. Pair it with `npm run discovery:worker:autostart:install` so both the worker and its tunnel survive a reboot. Check with `npm run discovery:tunnel:autostart:status`; remove with `npm run discovery:tunnel:autostart:uninstall`.

### Resume Updater & Cover Letter Writer (optional)

- **First visit:** step 3 of the setup flow asks for your resume (upload a PDF or `.docx`, or paste the text) and drafts your fit profile from it; step 4 has you confirm that profile. You add **one resume**; writing samples, tone and phrases to avoid are in **Profile** after setup.
- **Profile** (header button) stores that single resume, writing samples, and full preferences in **IndexedDB** in this browser. Replacing the resume overwrites the previous file. Nothing is written to your Google Sheet. If you already had resume data from an older version of the app, you are not forced through onboarding again.
- Open a job card’s **Details** to use **Draft cover letter** or **Tailor resume**. The app combines the Pipeline row with your resume and samples, then calls your chosen provider. Your chosen AI provider receives resume, profile, and job context for that request. OAuth access tokens live in tab-scoped `sessionStorage`, not process memory-only.
- In **Profile → AI draft preferences**, choose **Cover letter layout** and **Résumé layout** to steer structure (paragraphs vs bullets, section order, and similar). Those choices are saved in IndexedDB and are merged into the model’s system prompt as “Template requirements,” and appear on webhook payloads as `template`.
- **Preview appearance** (Profile, and **Appearance** in the draft modal) only changes how the generated text is styled on screen and in **Print / PDF** — fonts, spacing, and accent colors. It does **not** change the model output or webhook JSON (no `visualThemeId` on the generation payload). Layout templates above still control what the model writes.
- **Generic AI providers**: use any configured provider. Gemini Flash is the recommended pin from setup/Settings; Local, OpenRouter, OpenAI, Anthropic, and Webhook are alternatives. Drafts run on the local scraper server with the model you picked at setup.
- **OpenRouter (free tier)**: paste a free key from [https://openrouter.ai/keys](https://openrouter.ai/keys) into `resumeOpenRouterApiKey` (or Settings) — no paid plan needed. The free model `openai/gpt-oss-120b:free` is an option, not the default writer. OpenRouter is CORS-friendly from the browser.
- **Local**: set `resumeProvider` to `"local"` for a fully offline path. Defaults: `resumeLocalBaseUrl: "http://127.0.0.1:11434/v1"` (Ollama), `resumeLocalModel: "gemma4:e2b"`. Settings also offers `gemma4:e2b-mlx` (Apple Silicon, text-only). `resumeLocalApiKey` is optional — Ollama ignores it; it is only sent as `Authorization` when set. Pull the model first (e.g. `ollama pull gemma4:e2b`) or use the in-app **Download model** control in Settings → Resume.
- **Gemini**: set `resumeProvider` to `"gemini"` and add an API key from [Google AI Studio](https://aistudio.google.com/app/apikey) as `resumeGeminiApiKey`. Do not commit real keys to a public repository.
- **OpenAI**: set `resumeProvider` to `"openai"` and add `resumeOpenAIApiKey`. **This dashboard runs in the browser** — OpenAI’s API does **not** allow direct `fetch` from web pages (CORS), so cover letter / resume generation will fail with a network error. Use **OpenRouter**, **Gemini**, **Local**, or **Webhook** and call OpenAI from your own server.
- **Anthropic (Claude)**: same **CORS** limitation as OpenAI for in-browser apps. Use **OpenRouter**, **Gemini**, **Local**, or **Webhook** unless you proxy requests server-side.
- **Webhook**: set `resumeProvider` to `"webhook"` and `resumeGenerationWebhookUrl` to your HTTPS endpoint. Your server runs the LLM and returns the draft text.
- **ATS scorecard transport**: set `atsScoringMode` to `"server"` (default) to call `POST /api/ats-scorecard` on your local/deployed server, or set `"webhook"` + `atsScoringWebhookUrl` to send the ATS payload to your endpoint.
- **Permanent ATS env setup (server mode)**: server now auto-loads `server/.env` via `dotenv`. Use `server/ats-env.example` as a template (copy to `server/.env`) so ATS provider keys persist across terminal sessions and `npm run dev` restarts. OpenRouter/OpenAI-compatible settings cover generic scorecards; Gemini is needed only when you explicitly choose Gemini for that generic provider path.

The local scraper server drafts materials with the model you picked at setup; Gemini Flash is the recommended pin. OpenRouter and Local remain generic AI paths for browser drafts, inline discovery ideas, posting summaries, scorecards, and plain JSON scoring tasks. Keep Gemini Google-tool lanes optional: **URL Context** for reading a job page through Google's fetcher and **Grounded Search** for Google Search-grounded discovery. Without those Gemini Google tools, discovery still runs through SerpApi Google Jobs and your configured ATS connectors (Browser Use Cloud is the separate Add-from-URL extraction fallback, not a discovery lane).

See `config.example.js` for all keys. For the POST body your webhook receives, see [Resume generation webhook](#resume-generation-webhook) below.

#### Materials model config (`~/.jobbored/llm.json`)

The local server keeps the model you picked at setup in `~/.jobbored/llm.json` (mode `0600`; `JOBBORED_LLM_CONFIG_PATH` overrides the path). Settings writes `provider`, `model`, `apiKey`, and `baseUrl`. The file can also hold an optional `fallback` block, which you edit by hand. Settings never shows it, but a Settings save keeps it.

```json
{
  "provider": "gemini",
  "model": "gemini-flash",
  "apiKey": "…",
  "baseUrl": "",
  "fallback": {
    "enabled": false,
    "stages": {
      "jd.extract":    { "provider": "gemini", "model": "gemini-2.5-pro" },
      "claims.select": { "provider": "openrouter", "model": "…", "apiKey": "…" },
      "draft":         { "provider": "openai_compatible", "model": "…", "baseUrl": "http://127.0.0.1:11434/v1" },
      "*":             { "provider": "gemini", "model": "gemini-2.5-pro" }
    }
  }
}
```

- **Off by default.** Without a `fallback` block, or with `"enabled": false`, a stage whose model call fails falls back to its rule-based output, as it always has.
- **When it triggers.** With `"enabled": true`, a materials stage (`jd.extract`, `claims.select`, `draft`) switches to its fallback model once the primary has failed twice. Retries count as failures: a reply cut off at the output limit, invalid JSON, or a 429/5xx that persists after backoff. A single non-retryable error, such as a 401 bad key, does not trigger the switch. `"*"` covers any stage that has no entry of its own.
- **Keys.** A target may omit `apiKey` when it uses the same provider as the primary, and it then reuses the primary key. `baseUrl` is optional.
- **Logged.** Each switch is logged on the server as `[materials] stage=… switching to fallback <provider>/<model>`, and the stage's entry in the package's `run.json` records `call.fallback` with `{ provider, model, reason }`. Keys are never logged or recorded.

Every model stage in `run.json` carries a `call` record with `provider`, `model`, `attempts`, the last `finishReason`, `usage` (prompt, output, and thinking tokens), and, when the stage degraded, an `errorCode` plus a plain-language `degradedReason`, for example "output cut off at 8192 tokens (MAX_TOKENS) after 2 attempts". The server never serves a degraded or QA-failed package from cache. The cache key also includes the provider and model, so switching models re-drafts the package.

### Job posting scraper (Cheerio, optional)

The **Skills, keywords & requirements** column can pull real text from the job URL. In the app, open **Settings → Setup guide** for a step-by-step panel, **Test connection**, and copy buttons.

**Plug and play (recommended):** from the **repository root** (where the main `package.json` lives):

```bash
npm install
npm start
```

- The first command installs root tooling **and** runs `npm install` inside `server/` automatically (`postinstall`).
- `npm start` runs **both** the static dashboard (**http://localhost:8080**) and the Cheerio API (**http://127.0.0.1:3847**) in one terminal. Leave it running while you use the app.

Leave **`jobPostingScrapeUrl`** empty in `config.js` when you open the app on **`http://localhost`** — it defaults to **`http://127.0.0.1:3847`** so **Fetch posting** works with `npm start` without pasting a URL. You can still set an explicit URL in Settings.

**Scraper only:** `cd server && npm install && npm start` (API only, same port — see `server/index.mjs`).

1. On a job card, use **Fetch posting**. The server fetches the page, parses **JSON-LD `JobPosting`** when present, then falls back to common description selectors and bullet lists. It merges **skills** into the chip row and shows **description** + **requirements** excerpts.
2. If your selected AI provider is configured, the app also asks it for **fit angle**, **talking points**, and **extra keywords** from the scraped text plus your resume from Profile. OpenRouter and Local cover this generic summary path; Gemini URL Context is only an optional Google-tool fallback when the local scraper cannot read the page.

**Limits:** Some employers (e.g. LinkedIn) block server-side fetches or return login walls; those URLs may fail. Transient connection, empty-body, and 5xx failures are retried once. **GitHub Pages** serves the UI over **HTTPS**; the browser will not allow it to call **`http://127.0.0.1`** on your machine. For Fetch posting from Pages, **deploy** the scraper (see **`DEPLOY-SCRAPER.md`**) and paste its **HTTPS** URL in Settings, or use the dashboard locally with `npm start`.

---

## Template Sheet Columns

The **Pipeline** sheet has **30 columns (A–AD)**, matching the starter sheet the
dashboard creates. A–Q hold the core job record; R–AD add tracking, agent
safety, score-provenance and summary fields.

| Column | Header          | Description                                                                                                                                                      |
| ------ | --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A      | Date Found      | When the role was discovered (date)                                                                                                                              |
| B      | Title           | Job title                                                                                                                                                        |
| C      | Company         | Company name                                                                                                                                                     |
| D      | Location        | Job location or "Remote"                                                                                                                                         |
| E      | Link            | URL to the job posting                                                                                                                                           |
| F      | Source          | Where the role was found (LinkedIn, etc.)                                                                                                                        |
| G      | Salary          | Compensation info if available                                                                                                                                   |
| H      | Fit Score       | 1–10 score for role fit                                                                                                                                          |
| I      | Priority        | 🔥 (hot), ⚡ (high), — (normal), ↓ (low)                                                                                                                         |
| J      | Tags            | Comma-separated tags (e.g., "AI, Remote, Startup")                                                                                                               |
| K      | Fit Assessment  | AI-generated assessment of why the role fits                                                                                                                     |
| L      | Contact         | Recruiter or hiring manager contact                                                                                                                              |
| M      | Status          | Pipeline status (see below)                                                                                                                                      |
| N      | Applied Date    | Date application was submitted                                                                                                                                   |
| O      | Notes           | Your personal notes                                                                                                                                              |
| P      | Follow-up Date  | When to follow up                                                                                                                                                |
| Q      | Talking Points  | Key points for interviews/outreach                                                                                                                               |
| R      | Last contact    | Optional. When you last heard from them (date or short note). Shown as &ldquo;Last contact&rdquo; in the app.                                                    |
| S      | Did they reply? | Optional. `Yes` / `No` / `Unknown` — use **Unknown** for &ldquo;not sure&rdquo; in the UI.                                                                       |
| T      | Logo URL        | Optional. Company logo image URL. Discovery agents auto-populate this via Google Favicons. The dashboard derives a fallback from the job Link domain when empty. |
| U      | Search Match    | Optional. 0–10 search-targeting score from discovery's job matcher.                                                                                   |
| V      | Favorite        | Optional. Manual star used as a personal priority marker.                                                                                              |
| W      | Dismissed At    | Optional. Timestamp recorded when a role is dismissed from the board.                                                                                  |
| X      | Approval Status | Apply-gate approval marker; an agent may submit only after this is `Approved`.                                                                          |
| Y      | Edit Lock       | Optional. Comma-separated identity fields edited in the app; discovery preserves those values.                                                         |
| Z      | Work Mode       | Optional. `remote`, `hybrid`, or `onsite`; blank means unknown. Discovery fills an empty cell. |
| AA     | Scorer          | Optional. Which scorer produced the Fit Score: `llm:<model>`, `heuristic`, or `prefilter`. A non-LLM score replaces a filled Fit Score only when its existing Scorer is explicitly `heuristic`; blank provenance is protected. |
| AB     | Last Seen       | Optional. The last day discovery found the posting live; an Expired row seen again shows up in Review to reopen. |
| AC     | Possible Duplicate | Optional. The Link of a row this one resembles (same company, title and location) with no matching URL or job id. Clear it to dismiss the flag. |
| AD     | Summary         | Optional. One line (at most 160 characters) from the job description. Discovery fills an empty cell. |

### Status Values

| Status       | Meaning                           |
| ------------ | --------------------------------- |
| New          | Just discovered, not yet reviewed |
| Researching  | Looking into the company/role     |
| Applied      | Application submitted             |
| Phone Screen | Initial phone/recruiter call      |
| Interviewing | In active interview process       |
| Offer        | Received an offer                 |
| Rejected     | Application was rejected          |
| Passed       | You decided to pass on this role  |
| Expired      | Posting is confirmed closed       |

### Additional Sheets

Other tabs in the workbook are ignored. The dashboard only reads the **Pipeline** tab.

---

## Daily Brief (computed in the dashboard)

The **Daily Brief** (next to the KPI strip) is built in your browser from your **Pipeline** tab. Dates use **your device’s local calendar**.

**Default pipeline view** is **Inbox**: roles that are still early-stage (**New**, **Researching**, or blank status). Use the stage pills (**Applied**, **Interviewing**, **Negotiating**) to focus on downstream work; there is no “All” view.

| Section (in the UI)    | What it uses                                                                                                                                                                 |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Today’s top picks**  | Rows whose **Date found** is **today** (local), ranked by fit score, then priority, then company.                                                                            |
| **At a glance**        | Total roles, how many you marked **applied this week** (week starts Monday, local), and a count per status.                                                                  |
| **Follow-ups**         | Rows where **Follow-up date** is before today, or in the **next 48 hours**.                                                                                                  |
| **Waiting on a reply** | Still in **Applied** or **Phone screen**, and **Did they reply?** is not **Yes** — either it’s **No**, or you applied at least **7 days** ago and we still don’t have a yes. |
| **Outreach**           | You’re still in **Applied** with no interview yet, and it’s been more than **14 days** since **Applied date** — time to follow up or move on.                                |

The app **does not read your email**. To auto-fill **Last contact** / **Did they reply?**, use automation (below) or edit those fields on each card after you sign in.

### &ldquo;Run discovery&rdquo; webhook

When `discoveryWebhookUrl` is set, the dashboard **POST**s JSON (schema **v1**):

```json
{
  "event": "command-center.discovery",
  "schemaVersion": 1,
  "sheetId": "YOUR_SHEET_ID",
  "variationKey": "hex-random-string",
  "requestedAt": "2026-04-08T12:00:00.000Z",
  "trigger": "manual",
  "discoveryProfile": {
    "targetRoles": "",
    "locations": "",
    "remotePolicy": "",
    "seniority": "",
    "keywordsInclude": "",
    "keywordsExclude": "",
    "maxLeadsPerRun": "",
    "profileSnapshot": {
      "snapshotVersion": 1,
      "profileHash": "non-secret-hash",
      "resumeTextLength": 0
    },
    "searchPlan": {
      "planVersion": 1,
      "generatedAt": "2026-04-08T12:00:00.000Z",
      "seed": "daily-seed",
      "query": {
        "targetRoles": "",
        "locations": "",
        "keywordsInclude": ""
      }
    }
  }
}
```

`discoveryProfile` comes from **Discovery drawer → Search** preferences (stored in IndexedDB on this device). The snapshot and search plan do not include raw resume text; they let the worker record and apply the specific rotated query bundle that powered the run. Empty strings mean no preference. Older automations can ignore `schemaVersion` and `discoveryProfile` if they only need `event`, `sheetId`, `variationKey`, and `requestedAt`.

Your handler should start a job that searches with a **different** query or angle than the last run (use `variationKey` as a seed). Respond with **2xx** so the user sees a success toast.

Async workers can respond with `kind:"accepted_async"`, `runId`, `statusPath`, and `pollAfterMs`. Browser clients should preserve the returned `statusPath` exactly when polling. Hosted Browser Use workers may append `?statusToken=...` to authorize `GET /runs/:runId`; do not strip that query string or log it raw.

Full contract: [AGENT_CONTRACT.md](AGENT_CONTRACT.md). **Receiver checklist** (CORS, OPTIONS, 2xx): [Webhook receiver checklist](AGENT_CONTRACT.md#webhook-receiver-checklist-copy-paste). **Change history:** [docs/CONTRACT-CHANGELOG.md](docs/CONTRACT-CHANGELOG.md).

### Resume generation webhook

When `resumeProvider` is `"webhook"` and `resumeGenerationWebhookUrl` is set, each **Draft cover letter** or **Tailor resume** action **POST**s JSON like:

```json
{
  "event": "command-center.resume-generation",
  "feature": "cover_letter",
  "job": {
    "title": "…",
    "company": "…",
    "fit": 8,
    "fitAssessment": "…",
    "talkingPoints": "…",
    "notes": "…",
    "url": "…",
    "tags": "…",
    "location": "…",
    "salary": "…",
    "status": "…",
    "source": "…",
    "contact": "…"
  },
  "profile": {
    "resumeText": "…",
    "resumeSourceText": "…",
    "candidateProfileText": "…",
    "linkedinProfileText": "…",
    "additionalContextText": "…",
    "sourceMeta": {
      "resumeUpdatedAt": "2026-04-08T11:35:00.000Z",
      "linkedinUpdatedAt": "2026-04-09T09:12:00.000Z",
      "additionalContextUpdatedAt": "2026-04-09T09:30:00.000Z"
    },
    "writingSampleExcerpts": [{ "title": "…", "text": "…" }],
    "preferences": {
      "tone": "warm",
      "defaultMaxWords": 350,
      "industriesToEmphasize": "…",
      "wordsToAvoid": "…",
      "voiceNotes": "…",
      "profileMergePreference": "merge",
      "coverLetterTemplateId": "cover_classic_paragraphs",
      "resumeTemplateId": "resume_traditional_sections"
    }
  },
  "instructions": { "maxWords": 350 },
  "template": {
    "id": "cover_classic_paragraphs",
    "label": "Classic paragraphs",
    "promptInstructions": "…",
    "description": "…"
  },
  "meta": { "sheetId": "…", "generatedAt": "2026-04-08T12:00:00.000Z" }
}
```

Respond with **200** and a JSON body `{ "text": "…" }` (or plain text). The dashboard shows the returned text in a modal with **Copy**.

### ATS scorecard webhook/server contract

When a draft is generated or refined, the dashboard can POST:

```json
{
  "event": "command-center.ats-scorecard",
  "schemaVersion": 1,
  "feature": "cover_letter",
  "docText": "...generated draft...",
  "job": {
    "title": "...",
    "company": "...",
    "url": "...",
    "fitAssessment": "...",
    "talkingPoints": "...",
    "notes": "...",
    "postingEnrichment": {
      "description": "...",
      "requirements": ["..."],
      "skills": ["..."],
      "mustHaves": ["..."],
      "responsibilities": ["..."],
      "toolsAndStack": ["..."]
    }
  },
  "profile": {
    "candidateProfileText": "...",
    "resumeSourceText": "...",
    "linkedinProfileText": "...",
    "additionalContextText": "..."
  },
  "instructions": { "userNotes": "...", "refinementFeedback": "..." },
  "meta": { "sheetId": "...", "generatedAt": "2026-04-09T10:00:00.000Z" }
}
```

Return JSON matching `schemas/ats-scorecard-response.v1.schema.json` (includes `overallScore`, dimensions, strengths, gaps, evidence, rewrites, confidence, and model). The local server sets `overallScore` to the rounded mean of the five dimensions (`overallScoreSource: "dimensions"`), keeps only evidence whose snippet is in `docText`, and adds the optional `docHash` and `runId`. Full schemas and fixtures are in `schemas/` and `examples/`.

---

## Email automation (optional)

| Approach                              | What it does                                                                                                                                                                         |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Google Apps Script**                | Time-driven script uses GmailApp to find threads (e.g. by company domain) and writes **Last heard from** / **Response?** into the Pipeline sheet. Stays in Google&rsquo;s ecosystem. |
| **n8n / Zapier / Make**               | Trigger on new email or label; update Sheet via Sheets API or webhook.                                                                                                               |
| **Small backend** (Cloud Run, Worker) | Gmail API with a service account or user OAuth; updates Sheet. More control, more ops.                                                                                               |

The dashboard only **reads** the Sheet; any automation should **update cells** R/S (or status/notes) so the Daily Brief stays accurate.

---

## Connecting Hermes AI

Command Center is designed to work with the Hermes AI agent, which:

- Discovers new roles matching your criteria
- Fills in fit scores and assessments
- Writes rows into the **Pipeline** sheet

Wire **Run discovery** by exposing an HTTPS endpoint (or Google Apps Script web app) that accepts the POST body above (including `discoveryProfile` if you want to bias searches) and kicks off Hermes with `variationKey` so each run isn’t identical. The dashboard reads whatever your agent writes to the sheet; you can still edit rows by hand.

---

## File Structure

```
command-center/
├── index.html              # Main dashboard
├── style.css               # All styles
├── app.js                  # Data fetching, rendering, write-back logic
├── document-templates.js   # Cover letter / résumé layout registry (prompt instructions)
├── visual-themes.js        # Preview/print visual theme presets (not sent to LLM)
├── user-content-store.js   # IndexedDB: resumes, samples, preferences
├── resume-ingest.js        # PDF/DOCX/text extraction
├── resume-bundle.js        # Context bundle for generation
├── resume-generate.js      # OpenRouter (free default) / Local (Ollama) / Gemini / OpenAI / Anthropic / webhook calls
├── config.js               # User configuration (edit this)
├── AGENT_CONTRACT.md       # Webhook + Pipeline contract for automation
└── SETUP.md                # This file
```

---

## License

MIT — use it however you like.
