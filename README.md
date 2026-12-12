# JobBored

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/brand/lockup-stacked-dark.svg" />
    <img src="assets/brand/lockup-stacked-light.svg" alt="JobBored" width="260" />
  </picture>
</p>

A personal, open‑source job‑hunt dashboard for developers. Sheet‑native —
your Google Sheet is the database. BYO API keys. 100% local‑first browser
app with an optional local discovery worker. Not a hosted SaaS.

> **Hosted mode is unsupported for now.** Run the dashboard and discovery worker locally; the Cloudflare relay requires a per-dashboard `RELAY_TOKEN` bearer (see [templates/cloudflare-worker/README.md](templates/cloudflare-worker/README.md)).
>
> The API server (`server/`) does deploy to Render or Docker on its own: `render.yaml` mints `JOBBORED_API_TOKEN` and takes `COMMAND_CENTER_ALLOWED_ORIGINS` as an unsynced value — set it to your dashboard origin or browsers get no CORS auth headers. The image needs no `integrations/` sibling (the profile schema ships vendored; logo resolution answers `501 logos_unavailable` without the Hermes checkout).

![License](https://img.shields.io/badge/license-MIT-blue) ![No Backend](https://img.shields.io/badge/backend-none-green) ![Vanilla JS](https://img.shields.io/badge/vanilla-JS-yellow) ![Node](https://img.shields.io/badge/node-24.x-339933) [![CI](https://github.com/emilio3435/Job-Bored/actions/workflows/ci.yml/badge.svg)](https://github.com/emilio3435/Job-Bored/actions/workflows/ci.yml) [![Release](https://img.shields.io/github/v/release/emilio3435/Job-Bored)](https://github.com/emilio3435/Job-Bored/releases/latest)

> Maintainer note: actively dogfooded and currently paused (Emilio got a job).
> Public MIT OSS — contributions welcome, but no support/SLA is provided.
>
> **New here?** Jump to **[Quick start](#quick-start)**.
> **Want to contribute?** See **[CONTRIBUTING.md](CONTRIBUTING.md)**.
> **Found a bug?** Open an [issue with the bug template](https://github.com/emilio3435/Job-Bored/issues/new/choose).

## Quick start

JobBored is a local-first job-search dashboard: track your pipeline in your own
Google Sheet, draft tailored resumes/cover letters, and optionally run automated
job discovery.

**Get JobBored**

JobBored runs on your computer; the hosted website only points you here.

- **Mac:** [Download JobBored for Mac](https://github.com/emilio3435/jobbored-desktop/releases/latest)
  (until the first app release is published, use the command below).
- **Windows, Linux, or from source:**
  `git clone https://github.com/emilio3435/Job-Bored.git && cd Job-Bored && ./start.sh`
  (on a Mac, double-click `start.command` instead).

Full details: [SETUP.md → Get JobBored](SETUP.md#get-jobbored).

**Prerequisites**

- **Node.js 24.x** and **npm 11.x** (see `.nvmrc` / `.node-version`). With nvm:
  `nvm use` from the repo root.
- **Python 3** (only for the optional Hermes materials workflow — macOS, Linux,
  or Windows via WSL; see [OS support](#os-support)).
- **macOS:** [Homebrew](https://brew.sh) makes installing Node/Python easy.

**Get running**

```bash
npm install   # installs dashboard + server deps
npm start     # dashboard + job scraper → http://localhost:8080
```

Open http://localhost:8080 and follow the one setup flow — step 1 signs you in with Google and creates your Sheet.
It walks you through making a Google Client ID if you don't have one. No manual
Settings edits needed.

Two variants of the start command:

- `npm run dev` — adds the **local discovery worker** (recommended before you
  set up discovery, so the wizard's "Set it up for me" path has a worker to
  talk to).
- `npm run web-only` — zero-install dashboard path on a fresh clone; no scraper,
  worker, or dependency install required.

**Want it reachable from your phone or another device?** Expose the discovery
worker with Tailscale (recommended), ngrok, or Cloudflare — see
**[docs/SELF-HOSTING.md](docs/SELF-HOSTING.md)**.

Advanced config keys (discovery webhook URL/secret, scraper URLs) are listed in
[Manual / advanced configuration](#manual--advanced-configuration) below — the
wizard covers the common path without them.

For the full walkthrough (Sheet setup, OAuth, deployment paths, Hermes), keep
reading below.

## OS support

| Capability | macOS | Linux | Windows (native) |
| --- | --- | --- | --- |
| Dashboard + scraper (`npm start`) | ✅ | ✅ | ✅ via the cross-OS npm spawn shim (`scripts/lib/spawn-npm.mjs`) — code-reviewed on win32; WSL remains the most battle-tested path |
| Local discovery worker | ✅ | ✅ | ✅ |
| Scheduled daily refresh | ✅ launchd | ✅ systemd user timer (crontab fallback) | ✅ Task Scheduler — [walkthrough](docs/SETTINGS-SCHEDULE.md#windows-walkthrough) |
| Worker/tunnel autostart at boot | ✅ launchd | ✅ systemd-user units | ❌ not supported |
| Restart dev stack (`npm run restart`) | ✅ stops only JobBored-owned listeners | ✅ via lsof (stops nothing, honestly, without it) | ✅ via netstat |
| Tailscale transport | ✅ | ✅ | ✅ |
| Hermes materials workflow (Python) | ✅ | ✅ | WSL only |

The same installers cover macOS and Linux: `npm run
discovery:worker:autostart:install` and `npm run
discovery:tunnel:autostart:install` write launchd agents on macOS and
systemd-user units on Linux. On Linux, install `lsof` so the dev server can
recover stale ports automatically.

## Features

- **Pipeline tracker** — job cards with fit scores, priority badges, tags, and status tracking
- **Write-back to Sheets** — update status, mark applied, add notes directly from the dashboard
- **Daily Brief** — two-column layout with at-a-glance counts, follow-ups, who you’re waiting on, and stuck applications ([details](SETUP.md#daily-brief-computed-in-the-dashboard))
- **KPI bar** — total roles, hot leads, applied count, interview count, avg fit score
- **Pipeline filters** — scan active stages, archive Rejected / Passed / Expired roles, and keep dismissed roles out of view unless requested
- **Run discovery** — optional webhook in `config.js` so your agent (Hermes, n8n, etc.) runs another pass; the drawer shows the effective roles, locations, sources, and company filters immediately before the POST ([AGENT_CONTRACT.md](AGENT_CONTRACT.md))
- **Today queue** — ranks replies, interview prep, overdue follow-ups, and stale high-fit roles into one action list
- **Safe stage changes** — keyboard/touch **Move to stage** controls, plus explicit confirmation and a short Undo window before an application is recorded as Applied
- **Recruiter context** — contact, reply, follow-up, and next-action details stay visible on cards and in the role dossier
- **Evidence labels** — dossier fields distinguish posting-grounded, user-provided, inferred, and unknown information
- **ATS LLM scorecard** — generated drafts now include structured ATS analysis (score, strengths, gaps, rewrite suggestions) via local server endpoint or webhook
- **Resume & cover-letter generation** — drafts default to the **OpenRouter free tier** (paste a free key from [openrouter.ai/keys](https://openrouter.ai/keys), no paid plan), with optional **fully local** (Ollama), **BYO** (Gemini / OpenAI / Anthropic + your key), or **webhook** paths. Resume, profile, and job context go only to the provider you choose; the Ollama path stays on your machine. See [QUICKSTART.md](QUICKSTART.md) and [SETUP.md](SETUP.md) for the full walkthrough.
- **Last contact & reply** — optional columns R–S editable on each card when signed in
- **Filter & search** — stage filters plus priority, sort by fit score/date/company, free-text search
- **Google OAuth** — sign in with Google to enable write actions (read works without sign-in)
- **No backend** — pure HTML/CSS/JS, deploys anywhere static files are served
- **Reproducible** — bring your own Sheet + OAuth credentials, share with anyone

### Resume & cover-letter generation

Draft generation defaults to a free-tier model and also supports a fully local model path plus BYO and webhook options. Pick the path that fits you — your resume and profile text only travel to the provider you choose:

| Path | What to set in Settings |
| --- | --- |
| **Free default (OpenRouter)** | Paste a free OpenRouter key ([openrouter.ai/keys](https://openrouter.ai/keys)) — no paid plan |
| **Local (Ollama)** | Provider `Local`, base URL (e.g. `http://127.0.0.1:11434/v1`), model `gemma4:e2b` |
| **BYO (Gemini / OpenAI / Anthropic)** | Provider `Gemini` / `OpenAI` / `Anthropic` + your API key |
| **Webhook** | Provider `Webhook` + your endpoint URL |

See [QUICKSTART.md](QUICKSTART.md) for the short path-by-path walkthrough and [SETUP.md](SETUP.md#resume-updater--cover-letter-writer-optional) for the full provider reference.

## Optional add-ons

The quick start above is the whole core path. Packaged defaults worth knowing:

- Repo: `~/Job-Bored` unless `JOBBORED_REPO` points at another clone/worktree.
- Local JobBored state: `~/.jobbored/`.
- Optional Hermes materials runtime: `~/.hermes/job-hunt/`.

### Local discovery worker

Use this when you want the **Run discovery** button or scheduled local refreshes.
`npm run dev` starts it alongside the dashboard; to set it up and run it on its
own:

```bash
npm run setup:discovery
npm run discovery:worker:start-local
```

`setup:discovery` creates local worker config/env files under
`~/.jobbored/browser-use-discovery/`. Put real local secrets only in that ignored
env file, for example `SERPAPI_API_KEY`, `BROWSER_USE_DISCOVERY_WEBHOOK_SECRET`,
or a Google service-account path. The dashboard-only app remains usable if the
worker is not running; discovery controls show connection status instead of
blocking the board.

The root `package-lock.json` owns worker dependencies; do not commit a nested
`integrations/browser-use-discovery/package-lock.json`.

### Hermes materials workflow

Hermes is optional, local-only, and needs Python 3 (macOS, Linux, or WSL — see
[OS support](#os-support)). It prepares resume/cover-letter materials for
manual review; automated submit stays out of scope.

```bash
npm run setup:hermes
npm run doctor:hermes
```

This creates/uses `~/.hermes/job-hunt`, creates `.venv`, installs
`integrations/hermes-job-hunt/requirements.txt`, and verifies Google Python
dependencies, worker config, Sheet-read readiness when a read token is provided,
and materials folders.

### Job scraper notes

`npm start` already runs the Cheerio scraper at **http://127.0.0.1:3847**, so
**Fetch posting** works with no extra steps — leave `jobPostingScrapeUrl` empty
on localhost. The same server provides **`POST /api/ats-scorecard`** when ATS
mode is set to `server`; for persistent ATS provider config, copy
`server/ats-env.example` to `server/.env` and set the API key for the provider
you choose. Direct listing scrapes retry one transient connection, empty-body,
or 5xx failure, keep only an exact Google Jobs match as fallback, and return a
cause plus next action when the posting is blocked, missing, timed out,
oversized, or unavailable. The discovery drawer shows that explanation on the
scrape status line.

For **GitHub Pages** (HTTPS), the browser cannot call a scraper on your laptop at `http://127.0.0.1`. Use **Fetch posting** by either running the dashboard locally (`npm start` → `http://localhost:8080`) or deploying the `server/` app and pasting its **HTTPS** base URL in Settings — see **[DEPLOY-SCRAPER.md](DEPLOY-SCRAPER.md)**.

For **static hosting only** without Fetch posting, deploy the files as usual; the scraper is optional.

## Setup reference

The setup flow does all of this in-app — these sections are the manual
reference for what it sets up (and for deploying beyond localhost).
Open http://localhost:8080 and follow the one setup flow — step 1 signs you in with Google and creates your Sheet.

### 1. Create or copy a starter Google Sheet

- **Create new (recommended):** step 1 of the setup flow creates a sheet named
  "JobBored Pipeline {date}" in your Google Drive with only the `Pipeline`
  headers.
- **Connect existing:** in step 1, choose **Connect an existing sheet instead**
  and paste its link. It needs a `Pipeline` tab; the 26 headers are listed in
  [SETUP.md](SETUP.md#2-create-or-connect-your-sheet).

Manual fallback: [**→ Copy Template Sheet**](https://docs.google.com/spreadsheets/d/1pVFwPlvu3FqIhlC8YDuRpVA2v6A2fOjRX02TEiMoXRI/copy)

Google's Make a copy duplicates every row in the template, so delete any rows below the header before you connect it.

After copying:

- **Recommended:** sign in with Google in step 1 of the setup flow — your sheet can stay **private**; the dashboard reads it via the Sheets API (no publish step).
- **Alternative (no OAuth):** publish or share the sheet for public read — **File → Publish to web**, or **Share → Anyone with the link can view**

### 2. Create Google OAuth credentials

1. Go to [Google Cloud Console → Credentials](https://console.cloud.google.com/apis/credentials)
2. Create a project (or use an existing one)
3. **Enable the Google Sheets API** ([direct link](https://console.cloud.google.com/apis/library/sheets.googleapis.com))
4. Configure the **OAuth consent screen**: choose **External** (unless you use a
   Workspace organization), enter the app/support details, add the Sheets scope,
   and add yourself as a test user while the app is in Testing
5. Go to **Credentials → Create Credentials → OAuth 2.0 Client ID**
6. Application type: **Web application**
7. Under **Authorized JavaScript origins**, add `http://localhost:8080`
8. Copy the **Client ID**

### 3. Deploy

Choose any of these (all free):

The source `index.html` contains `<!-- @include -->` markers for the large UI
partials. Every static host must run `node scripts/assemble-index.mjs --write`
and publish that assembled document as the deployed `index.html`, alongside the
rest of the static assets. Publishing the raw checkout produces an incomplete
dashboard. The included GitHub Pages workflow handles this promotion.

#### GitHub Pages (recommended)

1. Fork this repo
2. Add runtime config safely: use Settings/localStorage for personal use, a private fork with `config.js`, or a GitHub Actions-generated `config.js` from repo secrets
3. Go to **Settings → Pages → Source: GitHub Actions**
4. Push or merge to `main`. The included Pages workflow assembles the partials and deploys the complete static artifact.
5. Your dashboard is live at `https://yourusername.github.io/Job-Bored`
6. Add that URL to your OAuth client's Authorized JavaScript Origins

Concrete static deployment modes and CORS expectations are in **[docs/GITHUB-PAGES.md](docs/GITHUB-PAGES.md)**.

#### Vercel

Configure the static build to run the assembly command above and promote
`index.assembled.html` to the deployed `index.html`. After deploying, add
`config.js` with your credentials and add your Vercel URL to OAuth origins.

#### Netlify

Use a build-based deploy that assembles the HTML first. Dragging the raw repo
folder into Netlify leaves the partial-backed dialogs and wizards out of the page.

#### Cloudflare Pages

1. Connect your repo in the [Cloudflare Dashboard](https://dash.cloudflare.com/?to=/:account/pages)
2. Run `node scripts/assemble-index.mjs --write` during the build.
3. Publish a staging directory that contains the full static repo with
   `index.assembled.html` promoted to `index.html`.

#### Just open it locally

The dashboard is composed at request time from HTML partials under
`partials/` (setup flow, discovery drawer, settings modal, etc.) via
`<!-- @include -->` directives. Only the bundled dev server expands those
includes — `file://` (`open index.html`) and naive static servers like
`python3 -m http.server` do **not**, so the page renders half-empty and the
setup flow never appears. Always start the dev server:

```bash
# Clone and run
git clone https://github.com/emilio3435/Job-Bored.git ~/Job-Bored
cd ~/Job-Bored
npm install
npm start              # → http://localhost:8080  (dashboard + scraper)
# Or: npm run dev      (adds the local discovery worker)
# Or: npm run web-only (dashboard only)
```

No-Node fallback: `python3 -m http.server 8080` is fine for browsing the
markup, but it does **not** expand the `<!-- @include -->` partials, so the
setup flow, discovery drawer, and settings modal will be missing. Use
`npm start` (or `npm run dev` / `npm run web-only`) for a working full
dashboard.

### Manual / advanced configuration

You normally don't need any of this — the setup flow collects the same values
in-app and stores them in this browser. Use a `config.js`
file when you want credentials baked into a deployment (e.g. a private fork on
GitHub Pages) or want to preconfigure advanced keys.

```bash
npm run setup                     # creates config.js from config.example.js
# or: cp config.example.js config.js
```

Edit `config.js`:

```js
window.COMMAND_CENTER_CONFIG = {
  sheetId: "YOUR_SHEET_ID_HERE",
  oauthClientId: "YOUR_CLIENT_ID_HERE.apps.googleusercontent.com",
  title: "Command Center",
  // Optional: POST target when the user clicks "Run discovery" (Hermes / n8n / Apps Script)
  discoveryWebhookUrl: "",
};
```

Your Sheet ID is the long string in your Google Sheet URL:

```
https://docs.google.com/spreadsheets/d/THIS_IS_YOUR_SHEET_ID/edit
```

A few advanced keys worth knowing (see `config.example.js` for all of them):

- `discoveryWebhookUrl` — where the **Run discovery** button POSTs (default the
  local worker at `http://127.0.0.1:8644/webhook`).
- `discoveryWebhookSecret` — shared secret sent as `x-discovery-secret`; must
  match the worker's `BROWSER_USE_DISCOVERY_WEBHOOK_SECRET`.
- `jobPostingScrapeUrl` / `atsScoringServerUrl` — leave blank on localhost; the
  app auto-targets the bundled server at `http://127.0.0.1:3847`.

### Going live — two independent axes

There are two separate "going live" decisions, and only one of them ever needs
[Tailscale](https://tailscale.com), [ngrok](https://ngrok.com), or
[Cloudflare](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/):

- **(A) Host the dashboard** (axis A) — pick any static host from the list
  above (GitHub Pages, Vercel, Netlify, Cloudflare Pages, or run it locally
  with `npm start`). This is just static files; no transport setup is
  needed. **Single-machine users can stop here** — `npm run dev` (dashboard +
  worker on the same machine) is fully functional with no extra steps.
- **(B) Expose the discovery worker beyond `localhost`** (axis B) — only
  relevant if you want the **Run discovery** button to work from a *different*
  device than the one running the worker, or you deployed the dashboard to
  GitHub Pages but the worker is still on your laptop. This is the
  [Tailscale](https://tailscale.com) (recommended), ngrok, or Cloudflare path.
  **The default single-machine flow does not need any of this.**

The transport guide for axis B lives in
**[docs/SELF-HOSTING.md](docs/SELF-HOSTING.md)** (canonical — the only place
that documents the transport options in full). For a short "am I going live
or staying local?" checklist, see **[QUICKSTART.md](QUICKSTART.md)**.

## Sheet Structure

The dashboard reads the **Pipeline** tab (and ignores other tabs).

**Machine-readable column contract:** [schemas/pipeline-row.v1.json](schemas/pipeline-row.v1.json) (header row + enums). Run `npm run test:pipeline-contract` locally to verify README and `app.js` stay aligned.

### Pipeline (main tracker)

| Column             | Description                                                                           | Updated by                       |
| ------------------ | ------------------------------------------------------------------------------------- | -------------------------------- |
| A: Date Found      | When the role was discovered                                                          | Auto (Hermes)                    |
| B: Title           | Job title                                                                             | Auto                             |
| C: Company         | Company name                                                                          | Auto                             |
| D: Location        | Location / remote policy                                                              | Auto                             |
| E: Link            | Direct URL to listing                                                                 | Auto                             |
| F: Source          | Where it was found (LinkedIn, etc.)                                                   | Auto                             |
| G: Salary          | Salary if listed                                                                      | Auto                             |
| H: Fit Score       | 1–10 fit to your profile                                                              | Auto (you can override)          |
| I: Priority        | 🔥 Hot / ⚡ High / — Normal / ↓ Low                                                   | Auto (you can override)          |
| J: Tags            | Matched keywords                                                                      | Auto                             |
| K: Fit Assessment  | Reasons from the same scoring pass as Fit Score                                       | Auto                             |
| L: Contact         | Recruiter/HM name if found                                                            | Auto                             |
| M: Status          | New / Researching / Applied / Phone Screen / Interviewing / Offer / Rejected / Passed / Expired | **You** (via dashboard or Sheet) |
| N: Applied Date    | When you applied                                                                      | **You**                          |
| O: Notes           | Personal notes                                                                        | **You**                          |
| P: Follow-up Date  | When to follow up                                                                     | **You**                          |
| Q: Talking Points  | Cover letter bullets (auto for 8+ scores)                                             | Auto                             |
| R: Last contact    | Optional. When you last heard from them (shown on cards & in the brief)               | **You** or automation            |
| S: Did they reply? | Optional. `Yes` / `No` / `Unknown` (`Unknown` shows as “Not sure” in the app)         | **You** or automation            |
| T: Logo URL        | Optional. Company logo image URL; the dashboard falls back to the job Link domain     | Auto or **You**                  |
| U: Search Match    | Optional. 0–10 search-targeting score from discovery's job matcher                   | Auto                             |
| V: Favorite        | Optional. Manual star — a personal priority marker                                    | **You**                          |
| W: Dismissed At   | Optional. Timestamp when a row was manually dismissed from the board                 | **You** or automation            |
| X: Approval Status | Gate 1 approval marker — set to **Approved** before an agent may submit an apply    | **You** (required for apply gate) |
| Y: Edit Lock       | Optional. Comma-separated identity fields you edited in-app (`title`,`company`,`location`,`salary`); discovery skips these so your renames stick | App (set when **You** edit a card) |
| Z: Work Mode       | Optional. `remote`, `hybrid`, or `onsite`; blank means unknown. Discovery fills an empty cell. | Auto or **You** |
| AA: Scorer         | Optional. Which scorer produced the Fit Score: `llm:<model>`, `heuristic`, or `prefilter` (a rescore hard-constraint miss). A non-LLM score replaces a filled Fit Score only when its existing Scorer is explicitly `heuristic`; blank provenance is protected. | Auto |
| AB: Last Seen      | Optional. The last day discovery found the posting live. An Expired row seen again shows up in Review to reopen. | Auto |
| AC: Possible Duplicate | Optional. The Link of a row this one looks like (same company, title and location) but with no matching URL or job id. Clear it to dismiss the flag. | Auto (you can clear it) |
| AD: Summary        | Optional, added by the discovery worker. One line (up to 160 characters) on what the job is, written only when discovery adds a new row; existing rows and a custom AD header are left alone. Not part of the starter header. | Auto (new rows only) |

## Agentic discovery (optional)

Automation (e.g. [Hermes Agent](https://github.com/NousResearch/hermes-agent), n8n, Apps Script) fills your **Pipeline** sheet; this dashboard displays and edits those rows. The integration contract (webhook JSON, columns, dedupe by job URL) is documented in **[AGENT_CONTRACT.md](AGENT_CONTRACT.md)**.

### Expired job cleanup

Use `npm run cleanup:expired-jobs -- --sheet-id=<your-sheet-id>` for a dry-run scan of existing Pipeline links. Add `--write` only when the report looks right. The runner never deletes rows; it moves only confirmed closed New/Researching rows to `Status = Expired` and appends an audit entry to Notes. Applied, Phone Screen, Interviewing, Offer, Rejected, Passed, and already Expired rows are skipped by default. Network failures, 403s, captchas, timeouts, and ambiguous pages stay in the report as needs-review instead of being marked Expired.

For unattended review, install the separate daily cleanup schedule:

```bash
npm run cleanup:expired-jobs:schedule:install -- --sheet-id YOUR_SHEET_ID
```

The default fire time is the installed discovery refresh time plus 45 minutes (9:00 local when discovery is at 8:15), so cleanup scans the same Pipeline once the morning discovery run has settled. The scheduled runner is bounded by a 45-minute total execution timeout that matches this post-discovery window. The job defaults to dry-run and logs to `integrations/browser-use-discovery/state/expired-cleanup-schedule.log`. Automatic writes stay opt-in:

```bash
npm run cleanup:expired-jobs:schedule:install -- --sheet-id YOUR_SHEET_ID --write --force
```

Inspect installed status, tail the log, and remove the schedule with:

```bash
npm run cleanup:expired-jobs:schedule:status
tail -f integrations/browser-use-discovery/state/expired-cleanup-schedule.log
npm run cleanup:expired-jobs:schedule:uninstall
```

This schedule uses separate artifacts from discovery refresh, including the macOS label `com.jobbored.expired-cleanup`.

The dashboard also has one top-bar review icon when active New/Researching postings need an availability check. The review modal **auto-opens once per session** when at least one row needs a manual check. Each row shows the plain-English reason from Notes (e.g. *"the site blocked us before we could read the page (HTTP 403)"*) along with four direct actions — **Open posting**, **Mark Expired**, **Dismiss**, **Set Researching** — plus a per-row checkbox and bulk-action bar for batch decisions. A **Run cleanup now** button inside the modal triggers the worker's `POST /cleanup-expired` endpoint and refreshes the list in place. Indicators stay off individual cards.

When the daily schedule runs in `--write` mode it auto-flips Status to `Expired` only for rows with high-confidence closed evidence (404/410, "this job has expired" / "position filled" / "no longer accepting"). Everything else (403, captcha, timeout, ambiguous page) stays in the review modal with a one-sentence Notes audit line, e.g. `[JobBored 2026-05-26] Marked Expired because the job page is gone (HTTP 404). Was: Researching.`

**You do not need a webhook** to use the dashboard — only for the **Run discovery** button or automation that speaks the webhook contract. See **[docs/DISCOVERY-PATHS.md](docs/DISCOVERY-PATHS.md)** (diagrams: manual rows, scheduled jobs, GitHub Actions, vs browser POST).

**Apps Script (visual walkthrough):** **[integrations/apps-script/WALKTHROUGH.md](integrations/apps-script/WALKTHROUGH.md)** — deploy the repo stub for webhook verification only (`npm run apps-script:push`, `npm run test:discovery-webhook`).

**Built-in real worker path:** use **[`integrations/browser-use-discovery/`](integrations/browser-use-discovery/)** for the repo’s Browser Use-backed discovery worker. It keeps the v1 webhook contract stable, runs locally (hosted mode is unsupported for now), writes directly to the user’s Sheet, and covers Greenhouse / Lever / Ashby as the first-layer sources.

When the worker accepts an async run, it may return `statusPath` for `/runs/:runId` polling. Hosted workers include a per-run `statusToken` query parameter in that path; browser clients and relays must preserve the returned `statusPath` exactly, including the query string, instead of rebuilding it from `runId`.

**Recommended: enable the SerpApi Google Jobs source for high-quality matches.** The discovery worker ships with three source lanes. One of them — `serpapi_google_jobs` — reads Google Jobs directly. Google has already indexed every `JobPosting` schema markup on the web (every Greenhouse, Lever, Ashby, Workday, iCIMS, SmartRecruiters board), so this one source replaces brittle page-by-page scraping with clean structured job data.

**Why you want it:** without SerpApi, the worker leans on ATS adapters and browser-use traversal, and can also use the optional Gemini Grounded Search lane when you provide a Gemini key. Those lanes work but produce far fewer clean matches per run for most candidates — especially when your target companies are on enterprise ATS systems (Workday, iCIMS) that block scrapers. With SerpApi enabled, a typical daily refresh produces 10–40 high-quality pipeline rows per run.

**How to enable it (takes ~2 minutes):**

1. Create a free account at [serpapi.com](https://serpapi.com/users/sign_up). The free tier includes **100 searches per month** (~20 daily discovery runs). Paid tier: $50/month for 5000 searches.
2. Copy your API key from the [SerpApi dashboard](https://serpapi.com/manage-api-key).
3. Add it to `~/.jobbored/browser-use-discovery/.env`:
   ```
   SERPAPI_API_KEY=your-key-here
   ```
4. Restart the local worker (`npm run discovery:worker:start-local`) so the env var loads.

That's it. The dashboard's **Discovery drawer → Sources** sub-tab has a live status indicator showing whether the key is picked up, and a green "✓ Configured" badge appears once it's working. If SerpApi is unset, the lane skips gracefully — no errors, just fewer matches.

**UltraPlan (agentic-primary lane):** `browser_only` now defaults to higher grounded-search limits (`maxResultsPerCompany=12`, `maxPagesPerCompany=8`, `maxRuntimeMs=300000`, `maxTokensPerQuery=4096`), with independent feature flags for multi-query fan-out, retry broadening, and bounded parallel company processing. Run status responses expose resolved `ultraPlanTuning` and `groundedSearchTuning` at `/runs/{runId}` for observability and rollback-safe tuning.

**OpenClaw / agent skills (BYO):** use **[`integrations/openclaw-command-center/`](integrations/openclaw-command-center/)** as the agent-skill alternative to the built-in worker path. It teaches user-owned agents how to append rows and handle **Run discovery**; runs in **your** environment, not the maintainer’s.

**Fast local real-discovery path (recommended):** run the worker on your own machine and let the wizard wire it up. Start `npm start` (or `npm run dev`, which also launches the worker), open the **Discovery drawer**, and click **"Set it up for me"** — the guided setup uses **Tailscale** to give the worker a stable HTTPS URL that never rotates, and saves the URL + shared secret together. Already have an HTTPS endpoint (Tailscale, a named Cloudflare tunnel, your own server)? Paste it into **Discovery drawer → Connection → Discovery webhook URL** instead. Transport details: **[docs/SELF-HOSTING.md](docs/SELF-HOSTING.md)**.

**Fallback: ngrok + Cloudflare Worker relay (rotating URL).** If Tailscale isn't an option, the older **local webhook → ngrok → Cloudflare Worker** path still works: start with `npm run discovery:bootstrap-local`, then use **Discovery drawer → Connection → Local worker + ngrok** to review the autofilled route/tunnel info and **Cloudflare relay** to generate the Worker deploy command and final browser URL.

**Keep the relay alive across ngrok rotations:** free ngrok plans hand out a new public URL on every restart, which silently breaks the deployed Cloudflare Worker (its `TARGET_URL` secret still points at the dead tunnel). Run `npm run discovery:keep-alive` once after bootstrap+deploy to start a watchdog: it polls the local ngrok API every 30s and, when the URL rotates, runs a single `wrangler secret put TARGET_URL` on the existing Worker — no full redeploy. One-shot mode (`npm run discovery:keep-alive -- --once`) is also useful as a pre-flight check or launchd job. If you upgrade ngrok to a reserved domain, pass `--reserved-domain mytunnel.ngrok.app` and the watchdog launches ngrok with `--domain=...` so rotations stop happening at all.

1. Point **Run discovery** at your HTTPS endpoint (see **Discovery drawer → Connection** and `discoveryWebhookUrl`), _or_ use **scheduled** automation only ([paths doc](docs/DISCOVERY-PATHS.md)).
2. Schedule your agent or cron so rows append to **Pipeline** on a cadence you want.
3. The dashboard auto-refreshes on a timer — new data appears automatically.

See [SETUP.md](SETUP.md) for detailed setup. Use **Discovery drawer → Connection** for a built-in connection checklist, or rerun the guided setup from the discovery wizard.

### Free automation without maintainer hosting

This project is **static and free to host** (e.g. GitHub Pages). There is **no central discovery service** run by the authors — that would be ongoing cost and ops. Instead, **each user** runs automation **on their side** (or on a **free tier they control**). The dashboard only needs a **discovery webhook URL** you paste in **Discovery drawer → Connection**; something on the internet must **accept HTTPS POST** and update your Sheet.

| Option                                                                                                                       | Who pays                                                                                                                                                  | Good for                                                                           |
| ---------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| **[Google Apps Script](https://developers.google.com/apps-script)** — [walkthrough](integrations/apps-script/WALKTHROUGH.md) | Runs in **your** Google account — no server bill from this repo                                                                                           | Webhook stub / smoke test path; replace with real logic or pair with a real worker |
| **GitHub Actions** (scheduled workflow)                                                                                      | **Free** tier for public repos (within [limits](https://docs.github.com/en/billing/managing-billing-for-github-actions/about-billing-for-github-actions)) | Daily jobs without an always-on server                                             |
| **Free-tier serverless** (e.g. **[Cloudflare Worker template](templates/cloudflare-worker/)**, Render free tier)             | **$0** on the user’s own account via templates                                                                                                            | CORS-friendly relay to Apps Script or other targets                                |
| **Self-hosted / agent-owned** (OpenClaw, Hermes, n8n, `server/`, local + tunnel)                                             | Your machine / homelab                                                                                                                                    | Real discovery that writes Pipeline rows                                           |

**Best default real-discovery path for “open source + free + maintainers pay $0”:** use **[`integrations/browser-use-discovery/`](integrations/browser-use-discovery/)** or another user-owned job that writes Pipeline rows. Use **[`integrations/openclaw-command-center/`](integrations/openclaw-command-center/)** when you want an agent-skill workflow instead of the bundled worker. Use **[`integrations/apps-script/`](integrations/apps-script/)** only for webhook smoke tests or as a receiver you replace with real logic. If browser POST hits **CORS**, use **[`templates/github-actions/`](templates/github-actions/)** (server `curl`) or **[`templates/cloudflare-worker/`](templates/cloudflare-worker/)** (adds CORS; forwards to your real URL). See **[AUTOMATION_PLAN.md](AUTOMATION_PLAN.md)** for the roadmap.

All template paths in one place: **[SETUP.md — BYO automation templates](SETUP.md#byo-automation-templates)**.

### Daily refresh: pick one cadence path

Once you've saved a resume in the **Materials/Profile** modal and run
**Discover companies** at least once (with _Persist_ checked so the worker
stores the inferred profile), pick one of three ways to keep the company
shortlist and Pipeline discovery fresh. The local scheduler builds a
`command-center.discovery` webhook payload at fire time, using the current
stored profile/search context and deterministic daily rotation. The worker
must be running for local scheduled discovery to land.

**A — Browser tab only (zero infra).** In **Discovery drawer → Automation**,
enable **Auto-refresh while this tab is open** and pick
6h / 12h / 24h. State is stored in `localStorage`, so returning to the
tab resumes the schedule at the right offset. Closing the tab pauses
the schedule. No Cloudflare account, no cron, nothing to install.

**B — Local daily fire via macOS launchd (laptop on, dashboard closed).**

```bash
npm run schedule:install-local
# or customise/pin the sheet:
npm run schedule:install-local -- --hour 7 --minute 30 --sheet-id YOUR_SHEET_ID
```

Writes `~/Library/LaunchAgents/com.jobbored.refresh.plist` and loads it.
At the configured local time, launchd runs
`scripts/run-scheduled-discovery.mjs`, which posts to the local worker on
`http://127.0.0.1:8644/webhook`. The worker
(`npm run discovery:worker:start-local`) must be running when the agent
fires. If `--sheet-id` is omitted, the installer falls back to `.env` and
the local worker config. Remove later with `npm run schedule:uninstall-local`.

Linux equivalent — add this line to your crontab (`crontab -e`):

```
0 8 * * * cd /path/to/Job-Bored && node scripts/run-scheduled-discovery.mjs --trigger scheduled-local --sheet-id YOUR_SHEET_ID >> integrations/browser-use-discovery/state/cron-refresh.log 2>&1
```

**C — 24/7 refresh via Cloudflare Cron (laptop can be off).**

```bash
npm run cloudflare-relay:deploy -- \
  --target-url "https://your-public-worker-ingress.example/webhook" \
  --sheet-id  "YOUR_SHEET_ID" \
  --discovery-secret "$BROWSER_USE_DISCOVERY_WEBHOOK_SECRET" \
  --cron "0 8 * * *"
```

Requires a [free Cloudflare account](https://dash.cloudflare.com/sign-up)
and [Wrangler](https://developers.cloudflare.com/workers/wrangler/install-and-update/).
The deploy helper uploads `TARGET_URL`, `DISCOVERY_SECRET`, and
`REFRESH_SHEET_ID` as Worker secrets, and writes the `--cron` expression
into `triggers.crons` on the generated `wrangler.json`. The Worker's
`scheduled()` handler POSTs the `command-center.discovery` payload to
`<TARGET_URL origin>/webhook` at each fire.

**Rotating `TARGET_URL` when your tunnel rotates.** If you use ngrok (or
any tunnel that cycles URLs), re-run the deploy with the new URL:

```bash
npm run cloudflare-relay:deploy -- --target-url "https://<new-tunnel>.ngrok-free.app/webhook" --sheet-id "YOUR_SHEET_ID"
```

The helper keeps the same Worker name, so the workers.dev URL you pasted
into Command Center is unchanged — only the upstream secret gets rotated.

## How it works

```
┌─────────────┐     JSONP (read)      ┌──────────────┐
│  Dashboard   │ ◄──────────────────── │ Google Sheet  │
│  (static JS) │ ───────────────────► │ (your data)   │
└─────────────┘   Sheets API (write)   └──────────────┘
       │                                      ▲
       │ Google OAuth                         │
       │ (browser-only)                       │
       ▼                                      │
┌─────────────┐                        ┌──────────────┐
│  Google GIS  │                        │ Your agent   │
│  (auth lib)  │                        │ (cron/jobs)  │
└─────────────┘                        └──────────────┘
```

- **Reading** uses JSONP via Google's gviz endpoint — no auth needed, no CORS issues, works in iframes
- **Writing** uses the Google Sheets API v4 with an OAuth access token obtained via Google Identity Services
- **DiscoveryRuns** is an optional Sheet tab written by the local discovery worker so run history stays in your workbook
- **No backend, no server, no database** — your Google Sheet IS the database

## Tech Stack

- Vanilla HTML/CSS/JS (no frameworks, no build step)
- [Google Identity Services](https://developers.google.com/identity/gsi/web) for OAuth
- [Google Sheets API v4](https://developers.google.com/sheets/api) for write-back
- [Inter](https://fonts.google.com/specimen/Inter) + [JetBrains Mono](https://fonts.google.com/specimen/JetBrains+Mono) typography

## URL Parameters

| Parameter         | Description                                                                                                                                                                               | Example            |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| `sheet`           | Override Sheet ID (raw ID or full spreadsheet URL)                                                                                                                                        | `?sheet=…`         |
| `setup=discovery` | Opens **Discovery drawer → Connection** with the **Discovery webhook URL** field focused (after onboarding if the resume wizard is showing, the URL is stripped and the drawer opens when you finish onboarding) | `?setup=discovery` |

## Security

- **Never commit secrets** — use [`config.example.js`](config.example.js) in the repo; copy to `config.js` locally or use **Settings** (stored in `localStorage`). Real `config.js` must not be pushed to public remotes.
- **Repository contents** — only placeholders (`YOUR_SHEET_ID_HERE`, empty API keys). The public template Sheet ID in links is not a secret.
- OAuth access tokens are held in **tab-scoped sessionStorage** (not localStorage). They survive a refresh in that tab and are cleared when the tab closes. A localStorage identity marker does not store the bearer token.
- Local discovery may receive a per-run `googleAccessToken` so it can write to your Sheet for that request. The worker strips it from persisted run config/state and must not log the raw token.
- The OpenRouter free key (and any optional Gemini/OpenAI/Anthropic key you paste in Settings) lives in **this browser’s localStorage** (or in the gitignored `config.js`); it is never sent to Command Center’s authors. The `local` provider is fully offline and needs no key.
- Draft generation and scorecards send **resume, profile, and job context** to your chosen AI provider (OpenRouter / Gemini / OpenAI / Anthropic / local / webhook). That data is not sent to JobBored's authors. Draft generation calls the provider directly from the browser unless you select webhook mode.
- OpenRouter is the first generic AI path for drafts, AI suggestions, posting summaries, scorecards, and plain JSON scoring. Gemini is only required when you choose Gemini as the active provider or enable optional Google-tool lanes such as URL Context and Grounded Search.
- ATS scorecard can run through your own server (`/api/ats-scorecard`) or your own webhook URL; no maintainer-hosted ATS service is used

See [SECURITY.md](SECURITY.md) for maintainers and leak response.

## Documentation

Index and contracts for automation and integrations (column layouts stay in [Sheet Structure](#sheet-structure) above):

- **[docs/README.md](docs/README.md)** — documentation index
- **[docs/GITHUB-PAGES.md](docs/GITHUB-PAGES.md)** — static deployment modes, generated config, OAuth origins, CORS, and worker expectations
- **[AGENT_CONTRACT.md](AGENT_CONTRACT.md)** — discovery webhook contract (JSON, columns, dedupe)
- **[AUTOMATION_PLAN.md](AUTOMATION_PLAN.md)** — automation roadmap and template pointers
- **[examples/](examples/)** — discovery webhook request fixtures for local testing
- **[assets/brand/](assets/brand/README.md)** — the bean, its four moods, the wordmark lockups, favicons and share image, with the rules for using them

## Contributing

PRs welcome. Keep it simple — no build tools, no frameworks, minimal CDN use (Google Identity Services only).

## License

MIT

## Setup and doctor commands

```bash
npm run setup            # dashboard-only
npm run setup:discovery  # add local worker config/env under ~/.jobbored
npm run setup:hermes     # optional materials workflow under ~/.hermes/job-hunt
npm run doctor
npm run doctor:hermes
```

`npm run setup:auto` is kept for the older local tunnel/bootstrap flow. New OSS
users should start with the explicit path that matches what they want to run.
