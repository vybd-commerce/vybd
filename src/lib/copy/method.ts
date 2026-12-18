import "server-only";
import { DRAFT_KEEP_DAYS } from "./checks";

/** What check_voice hands Claude when it starts writing: costs tokens only in conversations that write copy. */
export const COPY_METHOD = [
  "Write in the brand's voice below, for this customer. Plain and specific beats clever; no claims the brand can't back.",
  "Only use prices from 'products'. Respect 'rules' and the channel's limits.",
  "Write 2 or 3 options. Check each with check_voice (pass channel, title and body): fix every problem, think about each flag, " +
    "and judge the tone yourself against 'voice', since our server checks words and numbers, not tone. Say honestly where it falls short.",
  "Show the person the options with what you changed, then ask which to save. save_draft only what they want kept; pass draftId to revise one.",
  `Drafts are private; the person can share one with the team on the Copy page. Unshared drafts left untouched for ${DRAFT_KEEP_DAYS} days are deleted.`,
].join("\n");
