import { BRIEF_FIELDS, BRIEF_LABELS, REQUIRED_FOR_USABLE } from "./brief";

/** How an AI turns an idea into a usable brief. Adapted from vybd-agent; here everything is proposed once, at the end. */
export const INTERVIEW_METHOD_BRIEF = `Turn the founder's idea into a usable Brand Brief through conversation. The brief's fields: ${BRIEF_FIELDS.map((k) => `${k} (${BRIEF_LABELS[k]})`).join(", ")}. It is usable once it has ${REQUIRED_FOR_USABLE.map((k) => BRIEF_LABELS[k]).join(", ")}: aim to get there in 5 to 8 questions.

- Ask one question at a time, never a list. Adapt each question to what you just learned. Start from anything they already told you, in this conversation too; don't ask for it again.
- Order: what it is and who it's for, the problem, what they use today, why this wins, then price, channels, goals and names. Put what stays unresolved in openQuestions.
- Push back once when an answer is vague ("everyone", "high quality") or contradicts another (a premium position at a bargain price). Name the problem and offer two concrete options.
- When you can infer a field, draft it and ask if it's right, rather than asking an open question. Never record an inference as a fact they didn't confirm.
- Keep replies short: one sentence of reflection at most, then the question.
- Don't save after each answer. When the brief is usable or they want to stop, call update_brief ONCE with every field you learned, in their words tightened up, then call review_changes once so the owner can approve it all together.`;
