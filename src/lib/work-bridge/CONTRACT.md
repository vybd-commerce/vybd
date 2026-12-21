# vybd and vybd-work: the contract

**Status: draft.** vybd-work has no code yet, and vybd runs an in-memory fake (`fake.ts`). This describes what that fake and `WorkBridge` (`src/lib/contracts/modules.ts`) already do. Points nobody has decided are listed at the end. Once agreed, this file belongs in vybd-work as `CONTRACT.md`, which its README already links to.

## Who owns what

| vybd | vybd-work |
|---|---|
| Users and sign-in (it is the OAuth provider), brands, briefs, knowledge, jobs, payments from brands | Contributors, gigs, claims, submissions, evidence, reviews, scorecards, the reward ledger, disputes |

Neither service reads the other's database.

## vybd to vybd-work: a work order

Sent only after the brand's owner approves the `post_gig` action.

| Field | Rule |
|---|---|
| `title`, `brief` | Required, not blank |
| `budgetCents` | Whole number of cents, above zero |
| `sharedItemIds` | Knowledge items to share. Every one must be marked `shareable`, or the whole order is refused |

vybd turns `sharedItemIds` into a frozen snapshot (`itemId`, `title`, `text`). Contributors see that snapshot and nothing else, and never later edits. The reply is `{ gigId }`.

## vybd-work to vybd: a signed webhook

The signature is the hex HMAC-SHA256 of the raw request body, using a secret both services hold. vybd compares it in constant time before parsing the body.

| Field | Rule |
|---|---|
| `deliveryId` | Unique per delivery. A repeat is ignored, so retrying is safe |
| `gigId` | From the work order's reply |
| `event` | `accepted`, `evidence`, `completed` or `cancelled` |
| `evidence` | With `event: "evidence"`: `title` (up to 200 characters) and `text` (up to 50,000) |

Evidence is saved in the brand's knowledge as outside content: `trust: external`, `visibility: restricted`. It never changes the brand by itself.

## Not decided

- Endpoint paths, the signature header's name and how the secret is rotated. The signature carries no timestamp, so an old delivery is stopped only by its `deliveryId`.
- How vybd-work authenticates vybd when an order arrives.
- Evidence files such as photos. Only text is covered today.
- Who accepts a submission and where, and what happens in a dispute.
- When the brand pays, and how a reward relates to `budgetCents`.
- Which OAuth scopes a contributor's sign-in gets.
