# Vybd

**Takes a physical-product brand from idea to first sales,** with a small team and their own AI working together under the brand's rules.

A brand gets:

- **A brand brain:** one shared place for everything the brand knows (brief, beliefs, knowledge, files, products, suppliers), which every person and every AI works from.
- **The team and their agents:** each person works in the web app, and their own AI (Claude, connected over MCP) acts for them with the same permissions they have, never more. Each person has a private memory and a task list, which their Claude can use too.
- **Stages with tools:** *Shape* the brand (brief, voice, values, rules), then *Validate* it with a market snapshot, a competitor scan, ad and post drafts checked against the brand's voice, and a live landing page that takes a waitlist and refundable pre-order deposits.
- **Jobs done by people:** work that Vybd operators deliver for the brand, any job they can do (finding suppliers is one example), ordered and tracked inside the app.
- **One set of rules over all of it:** every change by a person or an AI is checked against the brand's hard rules, goes to the owner for approval when it should, and is logged. Nothing an AI reads can quietly change the brand.

### What's built and what's next

Phase 1 is the pilot: a three-person team on a sample brand runs Shape and Validate end to end and orders a job from an operator. The brand brain is built first because everything else reads from it.

| Part | State |
| --- | --- |
| Rules, approvals and audit: one write path, hard rules, the owner's approval settings, approving batches item by item | **built** |
| Brand brain: brief, beliefs, knowledge with uploads and search, products and variants, suppliers | **built** |
| Team: roles, invites by email, role changes, removal | **built** |
| Claude over MCP: reads the brain, proposes changes as requests to the owner | **built** |
| Private memory per person, tasks and handing work on (web pages and MCP tools for each person's Claude) | **built** |
| Tools for each person's Claude (MCP): competitor research with source checks, brainstorm, copywriter, pricing, supplier sourcing, customer interviews, personas, market snapshot | **built** |
| Validate: landing page with waitlist and Stripe deposits, the stage path on the brand home | next |
| More Claude tools: a validation scorecard and a launch planner | later |
| Operator jobs: replace the stand-in job system with real ones | planned |
| After the pilot: Shopify, Slack and Teams, Google Drive and Notion, gigs through vybd-work, seats and credits billing | later |

> **Status: invite-only beta.** Live at `app.vybd.ai` on Railway (MCP at `https://app.vybd.ai/api/mcp`). Only invited people get in; everyone else joins the waitlist. There is **no hosted "brand agent"**: each person's agent is their own Claude, connected over MCP. An old built-in chat agent still exists in the code but is switched off and isn't part of the plan (see [Things to know before changing code](#things-to-know-before-changing-code)).

**Contents:** [How it works](#how-it-works) · [Setup](#setup-about-10-minutes) · [Using the app](#using-the-app) · [Connect Claude](#connect-claude-over-mcp) · [Working on the code](#working-on-the-code) · [How to add things](#how-to-add-things) · [Optional services](#optional-services) · [Troubleshooting](#troubleshooting) · [For AI coding assistants](#for-ai-coding-assistants)

---

## How it works

### The people

Each brand has one **owner** and any number of **admins** and **members**.

| Role | Can do |
| --- | --- |
| **Owner** | Changes the brand directly (brief, beliefs, knowledge, products, suppliers, settings, team) and approves or rejects everyone else's requests. |
| **Admin** | Everything a member can, plus: sees restricted items and the Activity log, invites and removes members. Their changes still go to the owner. |
| **Member** | Reads the brand and proposes changes; every change goes to the owner. |

Someone's own AI (their Claude over MCP) never has more power than they do, and its changes **always** go to the owner, even the owner's own Claude. That's because an AI may have read something untrustworthy (a web page, an uploaded file) that tells it to do something.

### The one write path

Every change, from a web page or from Claude over MCP, is a **tool call** that goes through the same **runner**:

```
web page / MCP  ──►  runner.run(tool, input, ctx)
                        │
                        ├─ checks: is this tool offered here? does this role/scope allow it? is the input valid?
                        ├─ hard rules (beliefs with a check, e.g. "never price under $30") ──► blocked for everyone
                        ├─ policy: auto (owner by hand) / ask (everyone else) / block
                        │
                        ├─ auto  ──► runs it, in one database transaction
                        ├─ ask   ──► saves a request in the owner's Approvals inbox (runs later, if approved)
                        └─ every outcome ──► audit log + live event (the Activity page updates live)
```

- **Approvals stay open** until the owner decides. If one waits 72 hours, the owner gets a reminder email (needs the worker; see below).
- **Batch requests** (for example, an AI proposing 5 knowledge items at once) show as one card, and the owner can approve all or only some of them.
- **The owner sets what needs approval** per kind of action (Approvals → "What needs approval"). AI apps can never change these settings, or the team.

### Brand data is walled off in the database

Postgres **row-level security** keeps each brand's rows invisible to every other brand. The app connects as a role that can't bypass it, and brand data is only reachable inside `withBrand()`, which checks membership first. A test (`tests/tenant.test.ts`) fails if any table with a `brand_id` isn't protected. The audit log is insert-only for the app.

### Tech

Next.js 16 (App Router, server actions) · React 19 · Postgres 16 (+ pgvector, not used yet) with row-level security · Drizzle ORM · Auth.js (magic-link email, optional Google/GitHub) · MCP server with OAuth · DBOS for the background worker · Tailwind 4 · Vitest against real Postgres · TypeScript everywhere.

Search is Postgres full-text search: on 10,000 items, p95 is about 40 ms for a whole MCP call. Meaning-based (vector) search will use pgvector in the same database later.

---

## Setup (about 10 minutes)

### You need

- **Node.js 24** (see `.nvmrc`). Node 22 also works and is what CI uses; **Node 20 won't run** (pnpm refuses it). With nvm: `nvm install && nvm use`. With Homebrew: `brew install node@24`, then put it first on your `PATH`.
- **pnpm 10.** Run `corepack enable` once and the right version is used automatically.
- **Docker**, running. It runs the database (and Langfuse, if you want it). On a Mac:
  1. Install Docker Desktop: `brew install --cask docker`, or download it from [docker.com](https://www.docker.com/products/docker-desktop/).
  2. Open Docker Desktop once and accept its terms. Leave it running: the whale icon in the menu bar means it's ready.
  3. Check: `docker info` prints details instead of "Cannot connect to the Docker daemon".

  On Linux, install Docker Engine and the Compose plugin; on Windows, Docker Desktop with WSL 2.
- **No API keys and no paid services.** Everything below runs locally for free.

### 1. Install

```bash
git clone <repo-url> vybd
cd vybd
corepack enable
pnpm install
```

### 2. Settings

```bash
cp .env.example .env.local
```

Open `.env.local` and change two things:

1. **`AUTH_SECRET`**: run `openssl rand -base64 32` and paste the result. Sign-in fails without it.
2. **`LANGFUSE_BASE_URL`**: empty it (`LANGFUSE_BASE_URL=`) unless you'll run local tracing ([Optional services](#tracing-with-langfuse)).

Leave everything else as it is. `.env.local` is git-ignored: **never commit it.**

### 3. Database

```bash
pnpm db:up        # Postgres 16 in Docker, on port 5434 (not 5432, so it won't clash with a local Postgres)
pnpm db:migrate   # tables, row-level security, database functions and the app's database role
pnpm db:seed      # Rootwell, a sample candle brand with a team of three
```

All three are safe to run again.

### 4. Run it

```bash
pnpm dev          # http://localhost:3000
```

Sign in with a seed account. **No email is sent in development:** after you enter the address, the sign-in link is printed in the terminal running `pnpm dev`, on a line starting `[auth] Magic link for …`. Open it in the same browser.

| Email | Role in Rootwell |
| --- | --- |
| `maya@rootwell.test` | owner |
| `leo@rootwell.test` | member |
| `sam@rootwell.test` | member |

Any other address works too: it starts with no brands, ready to create one.

### 5. Check everything works

```bash
pnpm typecheck && pnpm lint && pnpm test
```

All green means your setup is right. `pnpm test` uses its own test database (`vybd_test`) and leaves your dev data alone.

---

## Using the app

Sign in as Maya (owner) in one browser and Leo (member) in another (or a private window) to see both sides.

| Page | What's there |
| --- | --- |
| **Brain** | The brand's home: the brief, beliefs, quality checks (e.g. a product that breaks a brand rule), what's waiting for approval, recent activity, and the MCP URL for Claude. |
| **Brief** | What the brand is: one-liner, audience, positioning and so on. Maya's edits save; Leo's go to Approvals. |
| **Knowledge** | Everything else the brand knows: written notes and uploaded files (PDF, spreadsheet, text, up to 10 MB), searchable, each with its source and who may see it. |
| **Beliefs** | Voice, values and **hard rules**. A rule can be enforced (a price floor, a banned supplier, or words the brand never says), and then nobody can break it. Every edit is a new version. |
| **Products** | Shopify-shaped products with options and variants (price, cost, SKU, stock…). Costs are visible to owner and admins only. |
| **Competitors** | What the brand knows about its rivals. Each fact came from someone's Claude, was checked against its source page by our server, and was approved by the owner. Facts past their shelf life (prices 30 days, others a year) are marked. Flagged claims (prices, single sources, clashes with the brain) wait here for a teammate's second look first: someone who isn't the proposer or the owner. The owner can name who reviews (Approvals → "What needs approval"); if those reviewers haven't looked within 72 hours, anyone can. What they strike can't be approved. With no such teammate, the owner checks them. |
| **Ideas** | Brainstorms each person's Claude ran with them (names, products, angles, taglines), with Claude's scores against the brief and a shortlist. Ideas that break a hard rule are never saved. Private to the person (the owner included, enforced by row-level security) until they share one with the team here; only they can change or delete it. |
| **Copy** | Ads, posts, emails, landing text and requests for quote to suppliers each person's Claude wrote with them. Each draft is checked every time it's shown, against banned words, the price floor and product prices, offers and channel length limits. Claude judges tone against the voice. Private to the person until they share one with the team here. |
| **Prices** | Price plans each person's Claude worked out with them. The server does the arithmetic: landed cost, margin at each price, profit after ads, the cash one order ties up and the sales to earn it back, and the price for 50, 60 and 70% margin, checked against the price floor. Private until shared. A plan built on the brand's stored costs (owner and admins only) can never be shared. |
| **Interviews** | Customer interviews each person's Claude logged with them: quotes, notes, and whether each one supports or contradicts the brief's assumptions (who buys, the problem, the price…). The page adds up every interview you can see and marks each assumption holding up, in doubt, mixed or not tested yet. Never names or contact details (refused on save). Private until shared. |
| **Personas** | The brand's buyers, drawn by each person's Claude from the brief, interviews and customer reviews. Every quote is checked where it came from (an interview the person can see, or the review page) before the persona is saved. Private until shared. |
| **Suppliers** | Who makes what, linked to product variants. Owner and admins only. |
| **Approvals** | Requests waiting for the owner, each card showing exactly what would change. "What needs approval" holds the owner's settings. |
| **Activity** | Who did what, live. Owner and admins only. |
| **Tasks** | Your task list and the tasks you gave others. Only the two people on a task see it. You can hand on part of a task, at most 3 times down the line. Giving someone a task follows the owner's setting; from Claude it asks the owner first. |
| **My memory** | Your private notes in the brand. Nobody else can read them, the owner included (enforced by row-level security). "Share with the brand" turns a note into a knowledge item, which the owner approves. |
| **Settings** | The AI apps you connected over MCP: what each may do, when it was last used, and a button to cut it off. Yours only, across all your brands. |
| **Team** | Who's in the brand. The owner invites by email, changes roles and removes people; admins invite and remove members. Invite links are printed in the dev terminal like sign-in links (`[mail] To …`). |

Things worth trying:
- As Leo, edit the brief → as Maya, approve it in Approvals.
- Set a product variant's price under $30 → Rootwell's price-floor rule blocks it, even for Maya.
- As Maya, invite someone on the Team page → open the link from the terminal in a private window and join.

---

## Connect Claude over MCP

**The 8 personal agent tools in Claude Desktop, at a glance:** how to connect, what each tool does, what to ask your Claude, and where the result lands. You don't call tools by name; ask in plain words. (The image is made from [`assets/tools-guide.html`](assets/tools-guide.html): change that and screenshot it at 1800 px wide, 2x.)

![Personal agent tools in Claude Desktop: competitor research, brainstorm, copywriter, pricing, supplier sourcing, customer interviews, personas and market snapshot, each with an example request, the tools it calls and where the result lands](assets/tools-guide.png)

The MCP server is at `<APP_URL>/api/mcp` and uses OAuth: on first use, Claude opens a browser page where you sign in and choose what it may do. Over MCP, Claude can read the brief, beliefs, knowledge, products and suppliers, and propose changes to them. **Every change it makes to the brand goes to the owner's Approvals inbox.** The one exception is the person's own space: Claude can save to and read their private memory (`remember`, `recall`) and manage their own tasks (`add_task`, `update_task`) straight away, since nothing in the brand changes. Sharing a note (`promote_memory`) and giving a teammate a task (`assign_task`) still ask the owner. For research, Claude calls `start_research` for the method, saves claims privately (`save_research`), has our server check each quote is on its page (`check_research`), then sends what passed to the owner (`propose_to_brain`), who approves claim by claim. For brainstorms, Claude calls `start_brainstorm` (the brand, its rules and a method), saves the ideas the person keeps with `save_ideas` (our server drops any that break a hard rule and skips repeats) and stars favourites with `shortlist_idea`; sharing a brainstorm with the team is only on the web. For copy, `check_voice` gives Claude the voice, rules and products, then checks each piece of copy; `save_draft` keeps a draft privately and `list_drafts` reads drafts back. For pricing, `price_check` does the unit economics on our server, and `save_price_plan` and `list_price_plans` keep plans privately. Product costs reach only an owner's or admin's Claude. For suppliers, `start_supplier_search` gives Claude the method and banned suppliers, `compare_suppliers` ranks the candidates it found (banned ones out, targets checked, gaps to ask about), and `draft_rfq` writes a request for quote into the person's drafts. Vybd never contacts a supplier; adding one is `create_supplier`, which the owner approves. For customer interviews, `interview_guide` gives Claude the method and the brief's assumptions to test, `log_interview` keeps an interview privately, and `list_insights` adds up what the interviews say about each assumption; changing the brief stays a proposal to the owner. For personas, `start_personas` gives Claude the brief's customer and the person's interview quotes, and `save_persona` keeps a persona privately once every quote checks out. For the market, `start_market_snapshot` gives Claude the template and earlier snapshots, and `save_snapshot` loads every source page, checks every quote and number, and sends the snapshot to the owner as one knowledge item. The team and approval settings are never offered to AI apps.

**In the chat:** `show_brand` and `review_changes` draw cards in apps that support MCP Apps (Claude, ChatGPT); elsewhere they answer in text. The owner approves with the card's buttons. The model can't: the buttons' tools need a signed token that only the card receives, the `brand:approve` permission, and an app whose return address is Claude's or ChatGPT's (`src/lib/surfaces/cards/`). `create_brand` and `shape_brand` start a brand and interview the founder. After joining from an invite, people land on `/connect`, which has a button for Claude and steps for other apps.

- **Claude Code (local, no tunnel needed):**
  ```bash
  claude mcp add --transport http vybd http://localhost:3000/api/mcp
  ```
  Then run `/mcp` inside Claude Code to sign in. *(This setup hasn't been tried with Claude Code yet. If it fails, use the script below to check the server, and tell the team.)*
- **Claude Desktop, on the same computer (no tunnel needed):** add the server to Claude Desktop's config file, `~/Library/Application Support/Claude/claude_desktop_config.json` on a Mac (make a copy first), inside `"mcpServers"`:
  ```json
  "vybd": { "command": "npx", "args": ["-y", "mcp-remote", "http://localhost:3000/api/mcp"] }
  ```
  Quit Claude Desktop fully and open it again, with `pnpm dev` running. The first time, a browser page opens on `localhost:3000` to sign in and choose what Claude may do: that's expected. `mcp-remote` is a small bridge that lets Claude Desktop reach a local server; it needs Node on your `PATH`.
- **claude.ai, or Claude Desktop through Connectors:** they connect from the internet, so they need a public URL. Run a tunnel (for example Cloudflare Tunnel), set `APP_URL` in `.env.local` to the tunnel's address, restart `pnpm dev`, then add `https://<tunnel>/api/mcp` under Settings → Connectors.
- **Without any Claude app:** `pnpm try:mcp start` acts like an MCP client over HTTP (OAuth sign-in, read the brief, propose an edit). It prints a URL to open; after signing in, run `pnpm try:mcp finish "<URL the browser ended on>"`.

---

## Working on the code

### Commands

| Command | What it does |
| --- | --- |
| `pnpm dev` | the web app on http://localhost:3000 |
| `pnpm typecheck` | TypeScript (also regenerates Next.js route types) |
| `pnpm lint` | ESLint |
| `pnpm test` | all tests, against a real Postgres test database (rebuilt each run) |
| `pnpm build` | production build (**stop `pnpm dev` first**: they share `.next/`) |
| `pnpm worker` | the background worker (see below) |
| `pnpm db:up` / `pnpm db:down` | start / stop Postgres (data is kept) |
| `pnpm db:migrate` | apply new migrations |
| `pnpm db:generate --name=<what>` | create a migration from changes to `src/db/schema.ts` |
| `pnpm db:reset` | wipe the dev database and rebuild it (then `pnpm db:seed`) |
| `pnpm db:seed` | add the Rootwell sample brand |
| `pnpm db:studio` | browse the database in Drizzle Studio |
| `pnpm try:mcp start` | try the MCP server as a client would |

**Before you push:** `pnpm typecheck && pnpm lint && pnpm test && pnpm build`. CI (`.github/workflows/ci.yml`) runs the same four on every pull request.

**Psql into the dev database:** `docker compose exec db psql -U vybd -d vybd`. This connects as the table owner, so you see every brand's rows. The app itself can't.

### The background worker

```bash
pnpm worker       # in a second terminal, next to `pnpm dev`
```

The app works without it. The worker runs every minute and:
- emails the owner when a request has waited 72 hours (printed in the terminal in development);
- deletes uploaded files that never became knowledge (rejected or failed), after an hour;
- deletes private research claims never sent to the owner (60 days) or not accepted (30 days), brainstorm ideas nobody starred or shared (60 days), unshared drafts, price plans, interviews and personas left untouched (60 days);
- runs and resumes chat-agent runs (only if the chat is switched on, which it isn't by default).

It starts without an Anthropic key; only the chat would call the model.

### Where things are

```
src/app/                  pages, server actions and API routes (Next.js App Router)
  brands/[brandId]/       the brand pages (brain, brief, knowledge, beliefs, products, suppliers, approvals, activity, team)
  brands/*-actions.ts     server actions: turn a form into runner.run(...)
  api/mcp/                the MCP server endpoint
  oauth/, .well-known/    OAuth for MCP clients
  invite/[token]/         joining a brand from an invite link
src/components/workspace/ the UI for those pages
src/db/schema.ts          every table (Drizzle)
src/lib/<module>/         the system, one folder per module; import it as @/lib/<module>
  contracts/              the interfaces and shared types every module implements
  core/                   the runner (the one write path), tenancy (withBrand), audit, events, mail, storage, tracing
  identity/               users, brands, team and invites, roles and permissions, OAuth
  knowledge/              brief, knowledge items, uploads and search
  products/               products, variants, suppliers
  personal/               each person's private memory and tasks (M4)
  research/               research claims, server checks, competitors, the second look (M4)
  brainstorm/             brainstorms and ideas, checked against the hard rules (M4)
  copy/                   copy drafts and their checks: banned words, prices, offers, length (M4)
  pricing/                unit economics arithmetic and price plans (M4)
  sourcing/               comparing supplier candidates and composing requests for quote (M4)
  interviews/             customer interviews and what they say about the brief's assumptions (M4)
  personas/               buyer personas, every quote checked at its source (M4)
  market/                 the market snapshot template (M4)
  policy/                 hard rules, beliefs, approval settings, the approvals inbox
  tools/                  every tool (web and MCP): one file per area
  surfaces/               what pages and the MCP server read ("views") and the approval cards
  runtime/                the agent loop and durable runs (only the switched-off chat uses it)
  billing/ connectors/ onboarding/ work-bridge/   stand-ins behind contracts, for later phases
  seed/                   the Rootwell sample brand
src/lib/system.ts         wires the modules together: runner, registry, approvals, …
src/worker/               the background worker
drizzle/                  SQL migrations, in order (generated, plus hand-written RLS and functions)
tests/                    Vitest tests; each file sets up its own brand in the test database
evals/                    policy and prompt-injection eval sets (free, part of `pnpm test`) and behaviour evals (paid)
scripts/                  database setup, seed, try-it scripts
.railway/railway.ts       Railway infrastructure as code for the app service
```

### Things to know before changing code

1. **This is Next.js 16.** APIs differ from older versions. Read the guide in `node_modules/next/dist/docs/` before using a Next.js API you haven't used here (see `AGENTS.md`).
2. **Every change goes through the runner.** Pages and API routes never write brand data directly. They call `runner.run(tool, input, ctx)` and handle its outcome (`done`, `pending_approval`, `blocked`, `failed`, `denied`).
3. **Reads go through `withBrand()`** (or a `surfaces/` view that uses it). Without it, row-level security returns nothing. That's intended.
4. **Import modules through their index**: `@/lib/policy`, never `@/lib/policy/rules`. ESLint enforces this in `src/`. Tests and scripts may reach inside.
5. **Every new table with brand data needs row-level security** (see [Add a database table](#add-a-database-table-or-column)). The tenant test will fail otherwise. `memories` and `tasks` also have per-person policies (migration 0021): even the owner can't read someone else's memory or tasks, so code that needs them must run as that person.
6. **Don't call paid APIs.** No real model calls, no `pnpm eval:fast`/`eval:full`, without agreeing on it first: they cost money.
7. **Don't build on the chat / "brand agent"** (`runtime/`, the `chat` page, `CHAT_ENABLED`). It's switched off and isn't part of the plan. Agents are people's own Claude over MCP.
8. **Never commit `.env.local`**, uploaded files (`.data/`) or the local-only `docs/` folder (all git-ignored).

---

## How to add things

### Add an npm package

```bash
pnpm add <package>          # used by the app
pnpm add -D <package>       # only for development, tests or build
```

Commit `package.json` and `pnpm-lock.yaml` together. Prefer a well-maintained package, and check it works on Node 22 and 24. If it's only needed on the server, import it from server code only (files with `import "server-only"`).

### Add a database table or column

1. Edit `src/db/schema.ts`.
2. `pnpm db:generate --name=short_description`. This writes `drizzle/00NN_short_description.sql`.
3. **For a new brand table**, append row-level security to that SQL file by hand, like the earlier migrations:
   ```sql
   --> statement-breakpoint
   ALTER TABLE my_table ENABLE ROW LEVEL SECURITY;
   --> statement-breakpoint
   ALTER TABLE my_table FORCE ROW LEVEL SECURITY;
   --> statement-breakpoint
   CREATE POLICY brand_isolation ON my_table FOR ALL USING (brand_id = app_brand_id()) WITH CHECK (brand_id = app_brand_id());
   ```
4. `pnpm db:migrate` (your dev database; `pnpm test` migrates the test database itself).
5. Run `pnpm test`: `tests/tenant.test.ts` checks the new table is protected.

Never edit a migration that has already been merged: add a new one.

### Add a tool (something people or Claude can do)

1. Write it with `appTool({...})` in the right file in `src/lib/tools/`. Give it:
   - an `input` and `output` schema (zod);
   - an `actionClass` (`read` for reads; `write_knowledge` for changes to the brand);
   - where it's offered (`surfaces`);
   - a `handler` that does the work with the transaction it's given (`db`).
   
   Flags: `peopleOnly` (AI apps never see it), `roles` (only these roles may call it at all), `batch` (the owner may approve some of its items), `private` (the input is the person's own data: the action log keeps no copy and Activity leaves it out; only for `read` and `personal` tools).

   Action class `personal` is for changes to the caller's own space (their memory, their own tasks): it always runs, from any surface. Use it only when nothing in the brand changes.
2. Add it to that file's export list, which `src/lib/tools/index.ts` collects into `TOOLS`.
3. Give it a plain name in `src/components/workspace/format.ts` (shown in Activity and Approvals).
4. If it changes things, add an approval card for it in `src/lib/surfaces/` so the owner sees exactly what would change.
5. Test it through `runner.run(...)` in `tests/`, as the owner, a member and an agent (`agentCtx`).

### Add a page

Add a folder under `src/app/brands/[brandId]/` with a `page.tsx`. Follow an existing page such as `suppliers/`:
- the page loads its data from a view in `src/lib/surfaces/`;
- forms post to a server action in `src/app/brands/*-actions.ts`, which calls `runner.run`.

Add the page to the sidebar in `src/app/brands/[brandId]/layout.tsx`. Check it at desktop and phone widths.

---

## Hosting (Railway)

Two services from one image (`Dockerfile`), declared in `.railway/railway.ts`:

- **`vybd`, the web app**: pages, API, MCP and sign-in. It holds the uploads volume and `app.vybd.ai`, and also deletes uploads that never became knowledge.
- **`worker`**: agent runs and the every-minute sweep (reminders, resumes, stale rows). It serves no HTTP and mounts no volume.

Each service updates the database in its pre-deploy step (`node --import tsx scripts/db-setup.ts`), so neither starts new code on an old schema; an advisory lock lets them run at once. Each then starts with `node scripts/start-service.mjs web|worker`, which refuses to start with settings missing or unsafe (the log says which) and drops the owner's login before running the service.

1. A Postgres service with pgvector. Then `railway config plan` and `railway config apply` create or update `vybd` and `worker` from `.railway/railway.ts`.
2. A volume on the app service, mounted at `/data`.
3. Settings on the web service (`vybd`): `DATABASE_URL_OWNER` (the Postgres login), `DATABASE_URL` (the same address with user `vybd_app` and a new password: it's created on first start), `APP_URL`, `AUTH_SECRET`, `AUTH_TRUST_HOST=true`, `UPLOAD_DIR=/data/uploads`, `OPERATOR_EMAILS`, and Google and/or Resend sign-in. Set `AGENT_MODEL=fake` while the web chat is off, so no model is ever called.
4. Settings on `worker`: the same, as references to the web service's values (`${{vybd.DATABASE_URL}}` and so on), except `UPLOAD_DIR` and the sign-in keys. It needs `DATABASE_URL_OWNER` for its pre-deploy step, plus the model, Stripe and vybd-work keys if those are on. Postgres reached through a pooler (Neon's `-pooler` host) can't hold the setup lock: give `DATABASE_URL_OWNER` the direct address.
5. Turn on backups for Postgres and the volume.

Changing `APP_URL` later means everyone has to connect their AI again. Changing `AUTH_SECRET` ends every shared invite link.

---

## Optional services

None of these are needed to run or develop the app.

| What | Set in `.env.local` | Without it |
| --- | --- | --- |
| Real sign-in and invite emails | `AUTH_RESEND_KEY`, `AUTH_EMAIL_FROM` ([Resend](https://resend.com)) | links are printed in the dev terminal |
| Google / GitHub sign-in | `AUTH_GOOGLE_ID`/`_SECRET`, `AUTH_GITHUB_ID`/`_SECRET` | magic-link email only |
| Private beta gate | `BETA_GATE` (empty = on), `BETA_ALLOWLIST=a@x.com,@y.com` | `.env.example` turns it off for local work. With it on, strangers join a waitlist that operators approve at `/ops/waitlist` |
| Pooled Postgres such as Neon | `DATABASE_URL_DIRECT`, `DB_POOL_MAX` | everything uses `DATABASE_URL` |
| Operator accounts (Vybd staff) | `OPERATOR_EMAILS=a@x.com,b@y.com` | nobody is an operator |
| Where uploads are stored | `UPLOAD_DIR` | `.data/uploads` in the repo folder |
| Anthropic model (**paid**) | `ANTHROPIC_API_KEY`, `AGENT_MODEL` | only the switched-off chat and paid evals use it; `AGENT_MODEL=fake` gives a free scripted model |

### Tracing with Langfuse

[Langfuse](https://langfuse.com) is an open-source tracing tool. With it on, every tool call (from the web pages and from anyone's Claude over MCP) shows up as a trace: which tool, who called it and from where, how long it took, its outcome (done, waiting for approval, blocked, failed) and any error. Use it to see why a call from Claude was slow or failed. Nothing is needed to run the app; it's for debugging. It runs locally in Docker (its own containers, separate from the app's database) and nothing leaves your computer.

```bash
pnpm langfuse:up    # http://localhost:3100 — sign in as dev@vybd.local / vybd-local
```

Set `LANGFUSE_BASE_URL=http://localhost:3100` in `.env.local` (the keys already in `.env.example` match this local instance), then restart `pnpm dev` (and `pnpm worker`, which traces too). Open http://localhost:3100 → Traces. `pnpm langfuse:down` stops it; leave `LANGFUSE_BASE_URL` empty to switch tracing off.

---

## Troubleshooting

- **`pnpm install` says the Node version is wrong:** you're on Node 20 or older. Switch to 24 (`nvm use`).
- **`pnpm` fails with `Cannot find module …/corepack/…/pnpm/12.x…` (or any `MODULE_NOT_FOUND` from corepack):** you ran `pnpm` outside the `vybd` folder, so corepack picked another (broken) cached pnpm. `cd` into `vybd` and run it again: the project pins pnpm 10. To clear the broken copy, delete `~/.cache/node/corepack`.
- **`Cannot connect to the Docker daemon`:** Docker Desktop isn't running. Open it, wait for the whale icon, then run the command again.
- **Port 5434 is in use:** another container or Postgres has it. Stop it, or change the port in `docker-compose.yml` and in the four database URLs in `.env.local`.
- **Sign-in link doesn't work:** open it in the same browser, within an hour, and check that `AUTH_SECRET` is set.
- **A page shows no data, or a query returns nothing:** brand data is only visible inside `withBrand()` (row-level security). A raw query as the app role sees nothing.
- **`pnpm build` fails while `pnpm dev` is running:** stop the dev server first.
- **Tests fail with database errors after pulling:** run `pnpm db:migrate` for your dev database. If the test database is in a bad state, `docker compose down -v && pnpm db:up && pnpm db:migrate && pnpm db:seed` rebuilds everything, **deleting your local data**.
- **The knowledge speed test fails now and then:** it measures timing and can miss its 50 ms budget on a busy machine. Run it again; if it keeps failing, that's a real slowdown.
- **`Map.groupBy is not a function`:** Node is too old; use 24.

---

## For AI coding assistants

If you're Claude Code (or another coding agent) working in this repo:

- Read this README and `AGENTS.md` first. Follow [Things to know before changing code](#things-to-know-before-changing-code).
- Use Node 24. If `node -v` is older, prefix commands with the Node 24 path (on a Homebrew Mac: `export PATH=/opt/homebrew/opt/node@24/bin:$PATH`).
- Before saying a change is done, run `pnpm typecheck && pnpm lint && pnpm test`, and `pnpm build` with the dev server stopped. `pnpm knip` finds unused files, exports and dependencies; keep it passing. For UI changes, open the page in a real browser at desktop and phone widths, as both an owner and a member.
- Use `pnpm db:generate` for migrations, never hand-write the generated part. Do hand-write the row-level security for new brand tables.
- Don't run paid evals or real model calls, don't commit `.env.local`, and don't push or open pull requests unless asked.
- If you start a dev server or worker, stop it when you're done.
