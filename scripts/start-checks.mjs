/** What production needs before anything starts. Returns the problems, in words a person can act on. */
export function startProblems(env) {
  const out = [];
  const need = (key, why) => {
    if (!env[key]?.trim()) out.push(`${key} is missing: ${why}.`);
  };
  need("DATABASE_URL", "the app's own database login (vybd_app)");
  need("DATABASE_URL_OWNER", "the database owner's login, used only to update tables at start");
  need("AUTH_SECRET", "signs sessions, invite links and card buttons. Make one with: openssl rand -base64 32");
  need("APP_URL", "the public address, like https://app.vybd.ai");
  need("UPLOAD_DIR", "a folder on the volume, like /data/uploads, or uploaded files are lost on the next deploy");
  if (env.APP_URL && !/^https:\/\/[^/]+$/.test(env.APP_URL)) out.push("APP_URL must start with https:// and have no slash at the end.");
  if (env.AUTH_SECRET && env.AUTH_SECRET.length < 32) out.push("AUTH_SECRET is too short: use at least 32 characters.");
  const google = env.AUTH_GOOGLE_ID && env.AUTH_GOOGLE_SECRET;
  const email = env.AUTH_RESEND_KEY && env.AUTH_EMAIL_FROM;
  if (!google && !email) out.push("Nobody could sign in: set AUTH_GOOGLE_ID and AUTH_GOOGLE_SECRET, or AUTH_RESEND_KEY and AUTH_EMAIL_FROM.");
  if (env.BETA_GATE === "off") out.push("BETA_GATE is off, which lets anyone sign up. Remove it to keep the beta to invited people.");
  if (env.DATABASE_URL && env.DATABASE_URL === env.DATABASE_URL_OWNER) out.push("DATABASE_URL must be the app's own login, not the owner's: the owner can see every brand.");
  return out;
}
