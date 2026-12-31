# Consolidation ledger: vybd-agent → this app

vybd-agent (`vybd-commerce/vybd-agent`, public) is being folded into this app. Nothing from it is lost:

- **Every vybd-agent branch** is kept here as `archive/agent-*`. That includes `brand-studio` (`52909dc`), which had never been pushed anywhere.
- The tag **`agent-final`** marks vybd-agent's last commit.
- History: this app is the "agent-vybd" rebuild (`0c825c2`, Dec 17), which was joined to vybd-agent's history in `9056a17` (Dec 21). vybd-agent's `main` (`c999b85`) is therefore in this repo's history. Most of its files, though, are not in the app's current code: the rebuild replaced them.

The plan is in `HANDOFF.md`. Each row below says what happens to one vybd-agent feature.

**Repo move, 2026-12-30.** vybd-agent kept merging after `c999b85`: its `main` reached `bed61ab` (Dec 21, 58 commits). PR #10 joined that history with an `ours` merge (code unchanged), then this app was pushed to the vybd-agent repo as a fast-forward and the repo renamed `vybd`. The private repo became `vybd-app-archive` (archived). Features from those 58 commits are re-ported as issues labelled `re-port`.

**Closed on 2026-12-28.** Every feature has a decision. Nothing more is folded in from vybd-agent's code: rows still marked **To port** or **To review** are rebuilt in this app as new work (HANDOFF plan, step 3), with the `archive/agent-*` branches as reference only. This file is no longer updated.

| vybd-agent feature | Where it lives | Status | In this app |
|---|---|---|---|
| Brief, brand page, brand state, events, context | `main`: `src/lib/services/{brief,brands,brand-state,events,context}.ts` | **Replaced** | `knowledge/`, `surfaces/`, `core/` events |
| MCP server + OAuth 2.1 | `main`: `src/app/api/mcp`, `src/lib/oauth.ts` | **Replaced** | `api/mcp`, `identity/` OAuth with scopes (A2) |
| Invites, beta gate, waitlist, rate limits | `main`: `services/{invites,beta}.ts`, migrations 0006–0008 | **Replaced** | `identity/`, `/ops/waitlist`, shared invite links (0032) |
| Live updates over LISTEN, direct connection (F6) | `archive/agent-f6-listen-direct` | **Replaced** | `src/db/listen-url.ts` |
| Team tab (C3) | `main` | **Replaced** | `/brands/[id]/team` |
| `accept_invite`, `my_tasks` | `archive/agent-a-join-my-tasks-cli` | **Replaced** | invite tools, personal tasks (`personal/`) |
| Web chat orchestrator (`/api/chat`, conversations) | `main` | **Dropped** | MCP-only; the app's own chat is switched off |
| MCP-only `/connect` onboarding | `archive/agent-staging` `2a3d478` | **Replaced** | `/connect` |
| Jobs: find suppliers, Stripe checkout, operator queue | `main`: `src/lib/jobs/*`, `services/jobs.ts`, `stripe.ts`, `api/stripe` | **Ported** | `src/lib/jobs`, `tools/jobs.ts`, `/brands/[id]/jobs`, `/ops/jobs`, `/api/stripe/webhook`. Market snapshot and brand research jobs were already replaced by MCP tools (`market/`, `research/`) |
| Brief score / readiness | `main`: `services/score.ts`, `lib/score.ts` | **To port (Phase 3)** | not in the app yet |
| Lanes: claim, release, list, activity logging | `archive/agent-c2-lane-tools`, migration 0009 | **Ported** | `lanes` table + `tasks.lane_id` (migration 0036), `personal/lanes.ts`, `list_lanes`/`claim_lane`/`release_lane`, `laneKey` on task tools, lane cards on the Tasks page. The agent's per-lane checklist became the app's private tasks: the team sees each lane's owner and open/done counts, not the task titles. Activity comes from the runner's audit log. Seven defaults (positioning, research, product, sourcing, marketing, sales, operations; 0037 backfilled existing brands); owners and admins `add_lane`/`rename_lane`/`remove_lane`, held in the database by RLS and the `lanes_guard` trigger |
| Share pages `/b/[slug]` + OG image | `main`: `src/app/b/` | **To port (Phase 3)** | |
| Public feedback page | `main`: `services/feedback.ts` | **To port (Phase 3)** | |
| Brand identity, Brand Studio, theming, board, universe zoom | `archive/agent-brand-studio`, migration 0012 | **To port (Phase 3)** | |
| Brand-builder sync and research runs over the builder | `main`: `services/builder-sync.ts`; `archive/agent-staging` `4935d38` | **Dropped** | `research/` here; the shared memory becomes the brain service |
| Serverless ticks, inline wake, job leases, yielding jobs | `archive/agent-staging` `774f6b4`, `4935d38`, migrations 0010–0011 | **Dropped** | Railway + DBOS worker handle durability |
| CI on `staging` | `archive/agent-staging` `e4616ea` | **Dropped** | CI runs on `main` and PRs |
| `vybd` CLI team commands, tester guide | `archive/agent-a-join-my-tasks-cli`, `cli/` | **Dropped** | people use their own AI over MCP |
| Original team tasks model (WIP) | `archive/agent-wip-tasks-original` | **Dropped** | superseded upstream by lanes |
| Infra notes, security and hardening backlog | `archive/agent-staging` `d15107a`, `1841da5` (`docs/BACKLOG.md`) | **To review** | carry still-relevant items into this app's backlog |
| vybd-work integration (CONTRACT.md §8) | never built in vybd-agent | **Built** | `src/lib/work` (contract copy, client, signing), `jobs/ecosystem.ts`, `/api/work/webhook`, `/oauth/introspect`, `work` scope, tools. Saved cards for billed work (Stripe SetupIntent) still to do: `charge.due` is reported failed outside local dev. `work-bridge/` is the old Phase 0 fake, kept for its contract suite |

## Checking the app against a real vybd-work

`tests/work-e2e.test.ts` runs the whole loop against a running vybd-work:
1. The owner posts a store check and approves it.
2. The app posts the engagement to vybd-work.
3. A contributor, signed in with the app's OAuth, claims the task and submits it through vybd-work's MCP.
4. Signed webhooks move the job to delivered.
5. The owner accepts it.

It is skipped unless `WORK_E2E` is set. Last passed on 2026-12-28 against vybd-work `a3-verify-window`.

The three secrets must match on both sides: `WORK_SERVICE_TOKEN`, `AGENT_SERVICE_TOKEN` and `AGENT_WEBHOOK_SECRET`. Make up any values and export them in every terminal. Then:

1. Create vybd-work's database in this app's Postgres. vybd-work's own compose file uses the same port, 5434.
   ```sh
   docker compose exec db createdb -U vybd vybd_work
   ```
2. In `vybd-work`, migrate, then start its web server and worker. Run the exports in the terminal before each `pnpm` command:
   ```sh
   export DATABASE_URL=postgres://vybd:vybd@localhost:5434/vybd_work DATABASE_URL_DIRECT=$DATABASE_URL AGENT_URL=http://localhost:3000 WORK_URL=http://localhost:3100
   pnpm db:migrate
   pnpm dev       # in one terminal
   pnpm worker    # in another, with the same exports
   ```
3. Start this app against the test database:
   ```sh
   DATABASE_URL=postgres://vybd_app:vybd_app@localhost:5434/vybd_test DATABASE_URL_OWNER=postgres://vybd:vybd@localhost:5434/vybd_test WORK_URL=http://localhost:3100 BETA_FREE_JOBS=1 pnpm dev
   ```
4. Run the test:
   ```sh
   WORK_E2E=1 WORK_URL=http://localhost:3100 WORK_E2E_DB=postgres://vybd:vybd@localhost:5434/vybd_work BETA_FREE_JOBS=1 pnpm exec vitest run tests/work-e2e.test.ts
   ```
