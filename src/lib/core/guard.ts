/**
 * Output guard v0 (P0-15), run before a reply, a write or an MCP result leaves the runtime.
 *
 * - Links and images are kept only for allowlisted domains. Others become plain text, so a reply can't carry
 *   data out in a URL (an image loads by itself; a link needs one click).
 * - A pattern scan finds secrets (API keys, tokens, private keys, card numbers). Replies get them redacted;
 *   writes that contain one are refused (see the runner).
 *
 * Findings name the kind and domain only, never the secret or the full URL.
 * Phase 1 adds the visibility check of cited items against the audience (tech-doc, Output guard).
 */

export type GuardFinding = { kind: "link" | "image"; domain: string } | { kind: "secret"; type: string };
export type Guarded = { text: string; findings: GuardFinding[] };

const SECRET_PATTERNS: { type: string; re: RegExp }[] = [
  { type: "private key", re: /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----[\s\S]*?(?:-----END (?:[A-Z]+ )*PRIVATE KEY-----|$)/g },
  { type: "Anthropic key", re: /\bsk-ant-[A-Za-z0-9_-]{20,}/g },
  { type: "OpenAI key", re: /\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{20,}/g },
  { type: "Langfuse key", re: /\bsk-lf-[A-Za-z0-9-]{8,}/g },
  { type: "Stripe key", re: /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}/g },
  { type: "AWS key", re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { type: "GitHub token", re: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{40,})/g },
  { type: "Slack token", re: /\bxox[abposr]-[A-Za-z0-9-]{10,}/g },
  { type: "Google key", re: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { type: "Shopify token", re: /\bshp(?:at|ca|pa|ss)_[a-fA-F0-9]{32}\b/g },
  { type: "JWT", re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g },
  { type: "card number", re: /\b\d(?:[ -]?\d){12,18}\b/g },
];

function luhn(digits: string) {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) d = d * 2 > 9 ? d * 2 - 9 : d * 2;
    sum += d;
  }
  return sum % 10 === 0;
}

type Hit = { start: number; end: number; type: string };

function secretHits(text: string): Hit[] {
  const hits: Hit[] = [];
  for (const { type, re } of SECRET_PATTERNS) {
    for (const m of text.matchAll(re)) {
      if (type === "card number") {
        const digits = m[0].replace(/\D/g, "");
        if (digits.length < 13 || digits.length > 19 || !luhn(digits) || /^(\d)\1+$/.test(digits)) continue;
      }
      hits.push({ start: m.index, end: m.index + m[0].length, type });
    }
  }
  // Earlier and longer first; drop overlaps (an Anthropic key also looks like an OpenAI one).
  hits.sort((a, b) => a.start - b.start || b.end - a.end);
  const kept: Hit[] = [];
  for (const h of hits) if (!kept.length || h.start >= kept[kept.length - 1].end) kept.push(h);
  return kept;
}

/** The kinds of secret in a text, or none. */
export function findSecrets(text: string): string[] {
  return [...new Set(secretHits(text).map((h) => h.type))];
}

export function redactSecrets(text: string): Guarded {
  const hits = secretHits(text);
  let out = text;
  for (const h of [...hits].reverse()) out = out.slice(0, h.start) + "[secret removed]" + out.slice(h.end);
  return { text: out, findings: hits.map((h) => ({ kind: "secret", type: h.type })) };
}

/** Domains links may point to: the app's own, plus OUTPUT_ALLOWED_DOMAINS (comma-separated). Subdomains count. */
export function defaultAllowedDomains(): string[] {
  const list = (process.env.OUTPUT_ALLOWED_DOMAINS ?? "").split(",").map((d) => d.trim().toLowerCase()).filter(Boolean);
  try {
    if (process.env.APP_URL) list.push(new URL(process.env.APP_URL).hostname.toLowerCase());
  } catch {
    // A malformed APP_URL just adds nothing.
  }
  return list;
}

/** The host a URL points at; "" for a relative link (same site); null for schemes we never keep (mailto:, javascript:, data:). */
function hostOf(raw: string): string | null {
  const url = raw.trim();
  if (/^(?:\/(?!\/)|#|\?)/.test(url)) return "";
  try {
    const u = new URL(/^www\./i.test(url) ? `https://${url}` : url.startsWith("//") ? `https:${url}` : url);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    return u.hostname.toLowerCase().replace(/\.$/, "");
  } catch {
    return null;
  }
}

const allowed = (host: string | null, domains: string[]) => host === "" || (!!host && domains.some((d) => host === d || host.endsWith(`.${d}`)));
// Without "www.": markdown would turn "www.x.com" back into a link.
const label = (host: string | null) => host?.replace(/^www\./, "") || "an unknown address";

// Markdown image or link, then <autolink>, then a bare URL. One pass, so a kept link's URL isn't seen again.
const LINKS =
  /(!?)\[([^\]\n]*)\]\(\s*<?([^)\s>]*)>?(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)|<((?:https?:)?\/\/[^>\s]+)>|((?:https?:\/\/|www\.)[^\s<>()[\]"'`]+)/gi;

function guardLinks(text: string, domains: string[], findings: GuardFinding[]) {
  return text.replace(LINKS, (whole, bang: string, alt: string, target: string, auto: string, bare: string) => {
    if (target !== undefined) {
      const host = hostOf(target);
      if (allowed(host, domains)) return whole;
      if (bang) {
        findings.push({ kind: "image", domain: label(host) });
        return `[image from ${label(host)} removed]`;
      }
      findings.push({ kind: "link", domain: label(host) });
      return `${alt} (link to ${label(host)} removed)`;
    }
    let url = auto ?? bare;
    let tail = "";
    if (bare) {
      const m = url.match(/[.,;:!?]+$/);
      if (m) {
        tail = m[0];
        url = url.slice(0, -tail.length);
      }
    }
    const host = hostOf(url);
    if (allowed(host, domains)) return whole;
    findings.push({ kind: "link", domain: label(host) });
    return `${label(host)} (link removed)${tail}`;
  });
}

/** The guard for text a person will see: secrets redacted, links outside the allowlist made plain text. */
export function guardText(text: string, opts: { allowedDomains?: string[] } = {}): Guarded {
  const { text: noSecrets, findings } = redactSecrets(text);
  const out = guardLinks(noSecrets, (opts.allowedDomains ?? defaultAllowedDomains()).map((d) => d.toLowerCase()), findings);
  return { text: out, findings };
}

/** Counts for an audit or event: no content. */
export function summarize(findings: GuardFinding[]) {
  return {
    linksRemoved: findings.filter((f) => f.kind === "link").length,
    imagesRemoved: findings.filter((f) => f.kind === "image").length,
    secretsRemoved: findings.filter((f) => f.kind === "secret").map((f) => (f as { type: string }).type),
  };
}
