# Handoff

For Claude Code (or a person) picking this up. Repo: public `vybd-commerce/vybd`, formerly `vybd-agent` (old URLs redirect). The app's private build history is archived read-only in `vybd-commerce/vybd-app-archive`. Default branch is `main`; work lands by pull request (one review plus the `app` check). Updated 2026-12-30.

The person running this isn't an engineer: explain in plain words, and give exact clicks and commands.

## Where things stand

- **Live:** `app.vybd.ai` on Railway (project `vybd`: service `vybd` for web and worker, plus Postgres `pgvector-railway`), deployed from `chat-first` on 2026-12-27. Invite-only; everyone else joins the waitlist, approved at `/ops/waitlist`.
- **Checked on 2026-12-28 on `main`, with real Postgres:** typecheck, lint, all 494 tests, and the production build pass. The 6 failures noted earlier came from the in-memory stand-in database.
- **vybd-agent is folded in.** On 2026-12-30 this app moved into the vybd-agent repo as a fast-forward of its `main`, so everyone's history is kept, and the repo was renamed `vybd`. vybd-agent work merged after Nov 24 (products, positioning, readiness, job threads and more) is in the history but not in the code: it is re-ported as issues. Branches never published (`archive/agent-staging`, `archive/agent-brand-studio`, `archive/agent-wip-tasks-original`) live only in `vybd-app-archive`. `CONSOLIDATION.md` lists each old feature and what happens to it.

## Split, cleanup and CI/CD (2026-12-28)

The plan is in five phases: A move the repo, B clean up, C split web and worker into a pnpm workspace (`apps/web`, `apps/worker`, `packages/core`), D Railway `staging` environment, E CI/CD with promotion to production.

- **A, done:** #5, #6 and #7 merged into `main`; repo moved to `vybd-commerce`.
- **B, this PR:** `spikes/` deleted; unused exports and dead code removed (`pnpm knip` now passes); `.railway/railway.ts` replaces `railway.json`.
- **Railway cutover, needs the person, before 2027-01-01.** Config as Code (`railway.json`) stops working on that date. `railway config plan` against production shows no destructive change, only the values `railway.json` sets today moving onto the service. Run these from `main` with the project linked, in order:
  1. `railway config migrate cutover` (switches the service off `railway.json`; `railway config migrate undo` reverses it).
  2. `railway config plan`, then check it changes only build, health check and restart policy.
  3. `railway config apply`.
  4. Then delete `railway.json` in a PR. Until cutover, keep it: Railway reads it on every deploy.
- **Found by the cleanup, not fixed:** `cleanupExpired()` in `identity/oauth.ts` (expired OAuth codes and tokens, old rate-limit windows) is never called, though its comment said the worker ran it daily. Add it to the worker's sweep.

## Plan, in order

1. **Stable baseline** (done locally): tests green on real Postgres and on CI.
2. **Businesses above brands:** account → business → brands. A business has a team and one brain (the `biz_…` space the WhatsApp bot writes to).
3. **Port from vybd-agent:** real jobs with Stripe in test mode, the readiness score, lanes over tasks, share pages, the feedback page, and Brand Studio. Rebuild each one as tools through the runner, with row-level security.
4. **Wire vybd-work** to its `CONTRACT.md` v1: token introspection with a `work` scope, the real client, a signed webhook, the work tools, and Stripe off-session charges.
5. **Retire the old copies** of vybd-agent (Vercel, the Railway project `vybd-agent`, the cron entry). Ask first.

Not deployed yet, waiting on the person:
- a `staging` environment in Railway project `vybd` with its own database;
- production redeployed from `main` instead of `chat-first`;
- `DATABASE_URL_OWNER` referencing `${{pgvector-railway.POSTGRES_PASSWORD}}` instead of a pasted password.

## Ask the person first

Deploying, changing the vybd.ai website, real payments, messaging testers, deleting anything, and submitting to the Claude or ChatGPT directories. Never push this repo's code to the public `vybd-commerce/vybd-agent`.
