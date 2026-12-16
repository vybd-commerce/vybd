/** The app's public base URL, without a trailing slash. */
export function appUrl() {
  return (process.env.APP_URL || "http://localhost:3000").replace(/\/$/, "");
}

/** The web chat with the brand agent: off until there's budget for model calls. Set CHAT_ENABLED=1 to show it. */
export function chatEnabled() {
  return process.env.CHAT_ENABLED === "1";
}
