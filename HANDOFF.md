# Handoff: getting Vybd to its first testers

For Claude Code (or a person) picking this up on another computer. Branch: `chat-first`, in the private repo `ashwin2912/vybd`. Written 2026-12-23. Delete this file once the beta is live.

## The goal

5 to 7 people build one brand together, each through their own Claude or ChatGPT, without keeping a second page open. Easy sign-in, about $10 a month for hosting. The person running this isn't an engineer: explain in plain words, and give exact clicks and commands.

Decided already:
- Only people with an invite get in; everyone else joins the waitlist.
- Sign-in is Google and email links.
- The brand's owner approves changes by pressing a button on a card in the chat. The AI can't press it.
- The address is `app.vybd.ai` from day one, because changing it later means everyone reconnects.
- Hosting is Railway: Postgres with pgvector, plus one service running web and worker together.

## Done on this branch

1. Shared invite link (7 days, owner resets it), `/connect` page, paste-an-invite on the waitlist page, clearer sign-in errors.
2. Cards in the chat: `show_brand` and `review_changes` (`src/lib/surfaces/cards/`).
3. `create_brand` and `shape_brand`, tool titles and safety labels, conversational instructions.
4. Hosting files: `Dockerfile`, `railway.json`, `scripts/start.mjs`. Steps are in the README under "Hosting (Railway)".

## Checked, and not checked

- Typecheck, lint and the production build pass.
- Tests ran only against an in-memory stand-in for Postgres: 482 passed, 6 failed, 6 skipped. The failures were 4 in `runner.test.ts`, 1 in `beta.test.ts` and 1 in `connected-agents.test.ts`, and `knowledge-speed.test.ts` couldn't start. The runner and knowledge-speed failures also happened without the card changes; the other two passed alone with one database connection. The stand-in is the likely cause, but that isn't proven. **Run `pnpm test` on real Postgres first** (`pnpm db:up`, needs Docker).
- The join journey was tried in a real browser with email sign-in. Google sign-in wasn't.
- The cards were tried in a simulated chat window, never in the real Claude or ChatGPT.
- The Docker image has never been built, and nothing is deployed.
- GitHub hasn't run the tests: the workflow runs on pull requests and on pushes to `main`, and this repo has only `chat-first` so far.
- `chat-first` conflicts with `main` of the public `vybd-commerce/vybd-agent` in about 10 places. **Don't push this branch there:** it contains the code and history of `agent-vybd`, which isn't public.

## Next steps, in order

1. Set up from the README, then run `pnpm typecheck`, `pnpm lint`, `pnpm test` and `pnpm build`.
2. `npx -y @railway/cli login` (the person does this), then create a new Railway project following the README. Set a spending limit. Leave the older Vercel and Railway copies alone.
3. The person enters secrets directly in Railway, never in chat: Google keys (return address `https://app.vybd.ai/api/auth/callback/google`) and a Resend key.
4. Point `app.vybd.ai` at Railway, and verify the sending domain in Resend.
5. The owner and one teammate try it: invite, join, connect Claude, propose a change, approve it on the card. Then try ChatGPT.
6. Turn on database and volume backups and test one restore.
7. Then port from `main` of `https://github.com/vybd-commerce/vybd-agent`: the public feedback page; lanes (grouping the existing `tasks`, not a second list) and readiness; jobs, for Find suppliers only, with Stripe in test mode. New brand tables need row-level security, and all writes go through the runner.
8. Invite all the testers.

## Ask the person first

Merging to `main`, changing the vybd.ai website, real payments, messaging testers, deleting anything, and submitting to the Claude or ChatGPT directories.
