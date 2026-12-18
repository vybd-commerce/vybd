import "server-only";
import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import http from "node:http";
import https from "node:https";
import { isIP } from "node:net";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";

/**
 * Loads a public web page as plain text, for checking that a quote is on it. The URL comes from an AI, so this is
 * careful about where it goes: http(s) only, no private, loopback or link-local addresses (checked on the address
 * actually connected to, so DNS tricks don't get round it), at most 3 redirects (each checked again), 5 seconds and
 * 2 MB per page, HTML and plain text only. The text is only compared with quotes; it is never shown to a model.
 */

/** blocked: the site refused our checker (it blocks automated visits), which says nothing about whether the claim is right. */
export type PageResult = { ok: true; url: string; text: string } | { ok: false; url: string; reason: string; blocked?: boolean };

const TIMEOUT_MS = 5_000;
const MAX_BYTES = 2_000_000;
const MAX_REDIRECTS = 3;

/** True for addresses a public page can't live at: private, loopback, link-local, multicast, reserved. */
export function isPrivateAddress(ip: string): boolean {
  if (isIP(ip) === 4) {
    const [a, b] = ip.split(".").map(Number);
    return (
      a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 192 && b === 0) ||
      (a === 198 && (b === 18 || b === 19))
    );
  }
  const v6 = ip.toLowerCase();
  if (v6.startsWith("::ffff:")) return isPrivateAddress(v6.slice(7));
  return v6 === "::" || v6 === "::1" || v6.startsWith("fc") || v6.startsWith("fd") || v6.startsWith("fe8") || v6.startsWith("fe9") ||
    v6.startsWith("fea") || v6.startsWith("feb") || v6.startsWith("ff") || v6.startsWith("64:ff9b") || v6.startsWith("2001:db8");
}

/** A DNS lookup that refuses private addresses, so the socket can only connect to a public one. */
function safeLookup(hostname: string, options: object, cb: (err: Error | null, address: string | LookupAddress[], family?: number) => void) {
  dnsLookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return cb(err, "");
    const list = (addresses as LookupAddress[]).filter((a) => !isPrivateAddress(a.address));
    if (!list.length) return cb(Object.assign(new Error("private address"), { code: "PRIVATE_ADDRESS" }), "");
    if ((options as { all?: boolean }).all) return cb(null, list);
    cb(null, list[0].address, list[0].family);
  });
}

function getOnce(url: URL): Promise<{ status: number; location?: string; type: string; body: string }> {
  return new Promise((resolve, reject) => {
    if (isIP(url.hostname.replace(/^\[|\]$/g, "")) && isPrivateAddress(url.hostname.replace(/^\[|\]$/g, ""))) {
      return reject(Object.assign(new Error("private address"), { code: "PRIVATE_ADDRESS" }));
    }
    const lib = url.protocol === "https:" ? https : http;
    const req = lib.get(
      url,
      {
        lookup: safeLookup as never,
        timeout: TIMEOUT_MS,
        headers: {
          "user-agent": "Mozilla/5.0 (compatible; agent-vybd-source-check/1.0)",
          accept: "text/html,text/plain;q=0.9,*/*;q=0.1",
          "accept-encoding": "gzip, deflate, br",
        },
      },
      (res) => {
        const status = res.statusCode ?? 0;
        const type = String(res.headers["content-type"] ?? "");
        if (status >= 300 && status < 400) {
          res.resume();
          return resolve({ status, location: res.headers.location, type, body: "" });
        }
        const enc = String(res.headers["content-encoding"] ?? "");
        const stream =
          enc === "gzip" ? res.pipe(createGunzip()) : enc === "deflate" ? res.pipe(createInflate()) : enc === "br" ? res.pipe(createBrotliDecompress()) : res;
        const chunks: Buffer[] = [];
        let size = 0;
        stream.on("data", (c: Buffer) => {
          size += c.length;
          if (size > MAX_BYTES) {
            req.destroy();
            // Keep what fits: a long page's first 2 MB usually hold the quote.
            resolve({ status, type, body: Buffer.concat(chunks).toString("utf8") });
          } else chunks.push(c);
        });
        stream.on("end", () => resolve({ status, type, body: Buffer.concat(chunks).toString("utf8") }));
        stream.on("error", reject);
      },
    );
    req.on("timeout", () => req.destroy(Object.assign(new Error("timeout"), { code: "TIMEOUT" })));
    req.on("error", reject);
  });
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", rsquo: "'", lsquo: "'", rdquo: '"', ldquo: '"', mdash: "-", ndash: "-", hellip: "..." };

/** HTML to plain text: scripts, styles and tags out, entities decoded. Rough, but enough to find a quote. */
export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style|noscript|template)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&([a-z]+);/gi, (m, name) => ENTITIES[name.toLowerCase()] ?? m)
    .replace(/\s+/g, " ")
    .trim();
}

export async function fetchPage(raw: string): Promise<PageResult> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, url: raw, reason: "not a valid link" };
  }
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (url.protocol !== "https:" && url.protocol !== "http:") return { ok: false, url: raw, reason: "only http and https links can be checked" };
    if (url.username || url.password) return { ok: false, url: raw, reason: "links with a login in them can't be checked" };
    try {
      const res = await getOnce(url);
      if (res.status >= 300 && res.status < 400 && res.location) {
        url = new URL(res.location, url);
        continue;
      }
      if (res.status === 401 || res.status === 403 || res.status === 429) return { ok: false, url: raw, reason: `the site blocks our checker (${res.status})`, blocked: true };
      if (res.status >= 400) return { ok: false, url: raw, reason: `the page wasn't found (${res.status})` };
      if (res.type && !/text\/html|text\/plain|application\/xhtml/i.test(res.type)) return { ok: false, url: raw, reason: "the link isn't a web page (only HTML and text can be checked)" };
      return { ok: true, url: url.toString(), text: /html/i.test(res.type) || /<html|<body|<p[\s>]/i.test(res.body) ? htmlToText(res.body) : res.body };
    } catch (err) {
      const code = (err as { code?: string }).code;
      const reason =
        code === "PRIVATE_ADDRESS" ? "the link points to a private address" : code === "TIMEOUT" ? "the page took too long to load" : code === "ENOTFOUND" ? "the website doesn't exist" : "the page couldn't be loaded";
      return { ok: false, url: raw, reason };
    }
  }
  return { ok: false, url: raw, reason: "too many redirects" };
}
