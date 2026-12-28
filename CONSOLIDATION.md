# Consolidation ledger: vybd-agent → this app

vybd-agent (`vybd-commerce/vybd-agent`, public) is being folded into this app. Nothing from it is lost:

- **Every vybd-agent branch** is kept here as `archive/agent-*`. That includes `brand-studio` (`52909dc`), which had never been pushed anywhere.
- The tag **`agent-final`** marks vybd-agent's last commit.
- History: this app is the "agent-vybd" rebuild (`0c825c2`, Dec 17), which was joined to vybd-agent's history in `9056a17` (Dec 21). vybd-agent's `main` (`c999b85`) is therefore in this repo's history. Most of its files, though, are not in the app's current code: the rebuild replaced them.

The plan is in `HANDOFF.md`. Each row below says what happens to one vybd-agent feature.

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
| Jobs: market snapshot, find suppliers, brand research, prices, runner, Stripe checkout | `main`: `src/lib/jobs/*`, `services/jobs.ts`, `stripe.ts`, `api/stripe` | **To port (Phase 3)** | `tools/jobs-fake.ts` is a stand-in; real jobs + Stripe test mode, `fulfiller: operator \| ecosystem`, operator queue in `/ops` |
| Brief score / readiness | `main`: `services/score.ts`, `lib/score.ts` | **To port (Phase 3)** | not in the app yet |
| Lanes: claim, release, list, activity logging | `archive/agent-c2-lane-tools`, migration 0009 | **To port (Phase 3)** | as groups over existing `tasks`, not a second list |
| Share pages `/b/[slug]` + OG image | `main`: `src/app/b/` | **To port (Phase 3)** | |
| Public feedback page | `main`: `services/feedback.ts` | **To port (Phase 3)** | |
| Brand identity, Brand Studio, theming, board, universe zoom | `archive/agent-brand-studio`, migration 0012 | **To port (Phase 3)** | |
| Brand-builder sync and research runs over the builder | `main`: `services/builder-sync.ts`; `archive/agent-staging` `4935d38` | **Dropped** | `research/` here; the shared memory becomes the brain service |
| Serverless ticks, inline wake, job leases, yielding jobs | `archive/agent-staging` `774f6b4`, `4935d38`, migrations 0010–0011 | **Dropped** | Railway + DBOS worker handle durability |
| CI on `staging` | `archive/agent-staging` `e4616ea` | **Dropped** | CI runs on `main` and PRs |
| `vybd` CLI team commands, tester guide | `archive/agent-a-join-my-tasks-cli`, `cli/` | **Dropped** | people use their own AI over MCP |
| Original team tasks model (WIP) | `archive/agent-wip-tasks-original` | **Dropped** | superseded upstream by lanes |
| Infra notes, security and hardening backlog | `archive/agent-staging` `d15107a`, `1841da5` (`docs/BACKLOG.md`) | **To review** | carry still-relevant items into this app's backlog |
| vybd-work integration (CONTRACT.md §8) | never built in vybd-agent | **To build (Phase 4)** | `work-bridge/` is a fake with an older contract |
