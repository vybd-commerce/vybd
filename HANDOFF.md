# Handoff

For Claude Code (or a person) picking this up. Repo: private `vybd-commerce/vybd` (moved from `ashwin2912/vybd`; the old URL redirects). Default branch is `main`; work lands by pull request. Updated 2026-12-28.

The person running this isn't an engineer: explain in plain words, and give exact clicks and commands.

## Where things stand

- **Live:** `app.vybd.ai` on Railway (project `vybd`: service `vybd` for web and worker, plus Postgres `pgvector-railway`), deployed from `chat-first` on 2026-12-27. Invite-only; everyone else joins the waitlist, approved at `/ops/waitlist`.
- **Checked on 2026-12-28 on `main`, with real Postgres:** typecheck, lint, all 494 tests, and the production build pass. The 6 failures noted earlier came from the in-memory stand-in database.
- **vybd-agent is being folded in.** Every vybd-agent branch is kept here as `archive/agent-*`, and tag `agent-final` marks its last commit. `CONSOLIDATION.md` lists each of its features and what happens to it.

## Split, cleanup and CI/CD (2026-12-28)

The plan is in five phases: A move the repo, B clean up, C split web and worker into a pnpm workspace (`apps/web`, `apps/worker`, `packages/core`), D Railway `staging` environment, E CI/CD with promotion to production.

- **A, done:** #5, #6 and #7 merged into `main`; repo moved to `vybd-commerce`.
- **B, this PR:** `spikes/` deleted; unused exports and dead code removed (`pnpm knip` now passes); `.railway/railway.ts` replaces `railway.json`.
- **Railway cutover, done 2026-12-31.** `railway config migrate status` showed no service reading `railway.json`, and `railway config plan` showed production already matches `.railway/railway.ts`. `railway config apply` changed nothing, and `railway.json` is deleted. Change Railway settings in `.railway/railway.ts`; run `railway config plan` before `railway config apply`.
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
