// M8 vybd-work bridge. Phase 0 ships the fake (P0-17); the real bridge follows vybd-work's CONTRACT.md in Phase 1.
export { createFakeWorkBridge, signWebhook, type FakeWorkBridge, type Gig, type GigStatus, type WorkWebhook } from "./fake";
