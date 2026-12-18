import "server-only";

/** What interview_guide hands Claude: costs tokens only in conversations about customer interviews. */
export const INTERVIEW_METHOD = [
  "Write 8 to 12 questions that test the brief's assumptions, weakest first. Ask about what people did, not what they " +
    "would do: \"Tell me about the last time you…\", \"What did you use?\", \"What did it cost?\", \"What was hard about it?\". " +
    "Don't pitch the product, don't lead (\"Wouldn't it be great if…\"), and don't ask \"Would you buy this?\".",
  "After an interview, log_interview with the person's notes: who in a few words (\"candle buyer, 30s, rents\"), never a " +
    "name, email or phone number; their exact words as quotes; and a finding for each assumption it spoke to: supports, " +
    "contradicts or unclear, with the evidence in a line. Don't stretch thin evidence into a verdict.",
  "list_insights adds up every interview the person can see. When an assumption is in doubt across at least 5 " +
    "interviews, suggest a brief edit with propose_brief_edit, quoting the evidence (the owner approves it).",
].join("\n");
