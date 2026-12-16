# agent-vybd

The open-source brand agent that takes a physical product from idea to first sales, with Vybd's people and supply chain behind it.

Design, decisions and the build plan live in [`docs/`](docs/README.md). Current work: Phase 0 (system-main), see [`docs/phase-0-plan.md`](docs/phase-0-plan.md).

## Run it locally

Needs Node 22+ (`.nvmrc` says 24), pnpm and Docker. Dev sign-in uses a magic link printed in the server log.

```bash
pnpm install
cp .env.example .env.local   # then add ANTHROPIC_API_KEY when the agent needs it
pnpm db:up                   # Postgres 16 + pgvector on port 5434 (dev and test databases)
pnpm db:migrate              # migrations as the owner, then creates the app role (agent_vybd_app)
pnpm db:seed                 # optional: Rootwell, the seed brand (maya@, leo@, sam@rootwell.test); safe to run twice
pnpm dev                     # http://localhost:3000, health check at /api/health
pnpm worker                  # in a second terminal: runs agent runs and the approval sweep
pnpm langfuse:up             # optional: local Langfuse for traces, http://localhost:3100 (dev@agent-vybd.local / agent-vybd-local)
```

Checks: `pnpm typecheck && pnpm lint && pnpm test` (tests rebuild `agent_vybd_test` on every run and connect as the app role).

`pnpm try:mcp start` / `finish "<redirected URL>"` acts like Claude Desktop against a running app over HTTP: OAuth discovery, registration, sign-in, then reads the brief and proposes an edit.

Behaviour evals call Claude and cost money: `pnpm eval:fast` (4 cases, about $0.50) or `pnpm eval:full` (8 cases × 3 trials). They need `ANTHROPIC_API_KEY` or an `ant auth login` sign-in, and skip without one. See `docs/contracts.md`, Evals in CI.

A brand's home (`/brands/<id>`) is its brain: the brief, beliefs, quality checks, approvals waiting, recent changes, and the URL for connecting Claude. People edit the brief at `/brands/<id>/brief` (owners and admins save directly; members' edits go to an owner). The chat with the brand agent is off unless `CHAT_ENABLED=1`; it lives at `/brands/<id>/chat`.

The worker uses Claude through `ANTHROPIC_API_KEY` (or an `ant auth login` sign-in). Set `AGENT_MODEL=fake` to run it on a scripted model instead. `pnpm try:runtime start "<message>"` starts a run from the terminal (see `scripts/try-runtime.mts`).

`pnpm db:reset` wipes and rebuilds the local dev database. Stop `pnpm dev` before running `pnpm build`: they share `.next`.

## Brand data security

The app connects as `agent_vybd_app`, which is not the table owner and can't bypass row-level security. Every brand table only shows the rows of the brand set for the current transaction, so services reach brand data only through `withBrand()` in `src/lib/core/tenant.ts`, which checks membership first. The audit log is insert-only for the app. `tests/tenant.test.ts` finds every table with a `brand_id` column and fails if one isn't protected.
