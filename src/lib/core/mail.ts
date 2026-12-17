import "server-only";

export type Mail = { to: string; subject: string; text: string };

/**
 * Sends one plain-text email. With AUTH_RESEND_KEY and AUTH_EMAIL_FROM set (the same settings sign-in links
 * use), it goes through Resend; without them, as in local development, it is printed to the log instead.
 */
export async function sendMail(mail: Mail): Promise<void> {
  const key = process.env.AUTH_RESEND_KEY;
  const from = process.env.AUTH_EMAIL_FROM;
  if (!key || !from) {
    console.log(`\n[mail] To ${mail.to}: ${mail.subject}\n${mail.text}\n`);
    return;
  }
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from, to: [mail.to], subject: mail.subject, text: mail.text }),
  });
  if (!res.ok) throw new Error(`Email to ${mail.to} failed: ${res.status} ${await res.text().catch(() => "")}`);
}
