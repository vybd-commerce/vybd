import "server-only";
import { randomUUID } from "node:crypto";
import type { z } from "zod";
import {
  CreateEngagementResponse,
  Engagement,
  PartnerList,
  StateResponse,
  TemplateList,
  type CreateEngagement,
  type PartnerQuery,
  type Template,
} from "./contract";

/**
 * The app's side of vybd-work's API (its CONTRACT.md §4). Calls made for a person carry X-Act-As; the app checks
 * their brand membership and role before calling. WORK_MODE=fake (or no WORK_URL outside production) uses an
 * in-memory vybd-work, so brand-side work never waits on that service.
 */
export interface WorkClient {
  templates(): Promise<Template[]>;
  createEngagement(body: z.input<typeof import("./contract").CreateEngagement>, idempotencyKey: string): Promise<z.infer<typeof CreateEngagementResponse>>;
  engagement(id: string, actAs: string): Promise<z.infer<typeof Engagement>>;
  reviewTask(taskId: string, body: { decision: "accept" } | { decision: "changes"; note: string }, actAs: string): Promise<string>;
  verifyOutcome(outcomeId: string, body: { decision: "verify"; valueCents?: number } | { decision: "dispute" | "reject"; note: string }, actAs: string): Promise<string>;
  respondRequest(requestId: string, body: { decision: "fulfilled" | "declined"; note?: string }, actAs: string): Promise<string>;
  assign(engagementId: string, applicationId: string, actAs: string): Promise<string>;
  chargePaid(chargeId: string, paymentRef: string): Promise<string>;
  chargeFailed(chargeId: string, reason: string, willRetry: boolean): Promise<string>;
  partners(query: z.input<typeof PartnerQuery>): Promise<z.infer<typeof PartnerList>>;
}

export class WorkError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

export function workMode(): "real" | "fake" {
  if (process.env.WORK_MODE === "fake") return "fake";
  if (process.env.WORK_URL) return "real";
  if (process.env.NODE_ENV === "production") throw new Error("WORK_URL is not set");
  return "fake";
}

function realClient(base: string, token: string): WorkClient {
  async function call<T extends z.ZodType>(method: string, path: string, out: T, opts: { body?: unknown; actAs?: string; key?: string } = {}): Promise<z.infer<T>> {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(opts.body !== undefined && { "content-type": "application/json" }),
        ...(opts.actAs && { "x-act-as": opts.actAs }),
        ...(method !== "GET" && { "idempotency-key": opts.key ?? randomUUID() }),
      },
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      signal: AbortSignal.timeout(15_000),
    });
    const json = (await res.json().catch(() => null)) as { error?: { code: string; message: string } } | null;
    if (!res.ok) throw new WorkError(res.status, json?.error?.code ?? "error", json?.error?.message ?? `vybd-work answered ${res.status}`);
    return out.parse(json);
  }
  const state = async (p: Promise<z.infer<typeof StateResponse>>) => (await p).state;
  return {
    templates: () => call("GET", "/templates", TemplateList),
    createEngagement: (body, key) => call("POST", "/engagements", CreateEngagementResponse, { body, key, actAs: body.postedBy }),
    engagement: (id, actAs) => call("GET", `/engagements/${encodeURIComponent(id)}`, Engagement, { actAs }),
    reviewTask: (id, body, actAs) => state(call("POST", `/tasks/${encodeURIComponent(id)}/review`, StateResponse, { body, actAs })),
    verifyOutcome: (id, body, actAs) => state(call("POST", `/outcomes/${encodeURIComponent(id)}/verify`, StateResponse, { body, actAs })),
    respondRequest: (id, body, actAs) => state(call("POST", `/requests/${encodeURIComponent(id)}/respond`, StateResponse, { body, actAs })),
    assign: (id, applicationId, actAs) => state(call("POST", `/engagements/${encodeURIComponent(id)}/assign`, StateResponse, { body: { applicationId }, actAs })),
    chargePaid: (id, paymentRef) =>
      state(call("POST", `/charges/${encodeURIComponent(id)}/paid`, StateResponse, { body: { paymentRef, paidAt: new Date().toISOString() }, key: `paid:${id}` })),
    chargeFailed: (id, reason, willRetry) => state(call("POST", `/charges/${encodeURIComponent(id)}/failed`, StateResponse, { body: { reason, willRetry } })),
    partners: (q) => {
      const params = new URLSearchParams(Object.entries(q).filter(([, v]) => typeof v === "string" && v) as [string, string][]);
      return call("GET", `/partners?${params}`, PartnerList);
    },
  };
}

/** Two templates like vybd-work's: a one-off store check and an ongoing B2B sales rep. */
export const FAKE_TEMPLATES: Template[] = [
  {
    key: "store_check",
    title: "Store check",
    deliverable: "Photos and notes from 1 store",
    duration: "one_off",
    assignment: "claim",
    units: ["task"],
    outcomeKinds: [],
    requestKinds: [],
    pricing: [{ model: "fixed", amountCents: 4000 }],
    feePct: 15,
    specSchema: {},
    termsSchema: {},
    claimWindowHours: 72,
    etaDays: 5,
    regions: ["US"],
  },
  {
    key: "b2b_sales_rep",
    title: "B2B sales rep",
    duration: "ongoing",
    assignment: "apply",
    units: ["outcome", "request", "task"],
    outcomeKinds: [{ key: "deal_closed", title: "Deal closed", detailsSchema: {}, evidence: ["invoice"] }],
    requestKinds: [{ key: "demo_unit", title: "Demo unit", detailsSchema: {} }],
    pricing: [{ model: "commission", pct: 8, outcomeKind: "deal_closed" }],
    feePct: 10,
    specSchema: {},
    termsSchema: {},
    verifyWindowDays: 7,
    regions: ["US"],
  },
] as Template[];

export type FakeWork = WorkClient & { calls: { name: string; args: unknown[] }[]; engagements: Map<string, CreateEngagement & { taskId?: string }> };

function fakeClient(): FakeWork {
  const calls: FakeWork["calls"] = [];
  const engagements: FakeWork["engagements"] = new Map();
  const byKey = new Map<string, { id: string; taskId?: string }>();
  const log = (name: string, ...args: unknown[]) => void calls.push({ name, args });
  return {
    calls,
    engagements,
    async templates() {
      return FAKE_TEMPLATES;
    },
    async createEngagement(body, key) {
      log("createEngagement", body, key);
      const seen = byKey.get(key);
      if (seen) return { id: seen.id, state: "open", ...(seen.taskId && { taskId: seen.taskId }) };
      const t = FAKE_TEMPLATES.find((x) => x.key === body.template);
      if (!t) throw new WorkError(404, "not_found", `No template ${body.template}`);
      const id = `eng_${randomUUID().slice(0, 8)}`;
      const taskId = t.duration === "one_off" ? `tsk_${randomUUID().slice(0, 8)}` : undefined;
      byKey.set(key, { id, taskId });
      engagements.set(id, { ...(body as CreateEngagement), taskId });
      return { id, state: "open", ...(taskId && { taskId }) };
    },
    async engagement(id, actAs) {
      log("engagement", id, actAs);
      const e = engagements.get(id);
      if (!e) throw new WorkError(404, "not_found", "No such engagement");
      return { id, state: "open", template: e.template, jobId: e.jobId, tasks: [], outcomes: [], requests: [], applications: [] } as unknown as z.infer<typeof Engagement>;
    },
    async reviewTask(id, body, actAs) {
      log("reviewTask", id, body, actAs);
      return body.decision === "accept" ? "accepted" : "changes_requested";
    },
    async verifyOutcome(id, body, actAs) {
      log("verifyOutcome", id, body, actAs);
      return { verify: "verified", dispute: "disputed", reject: "rejected" }[body.decision];
    },
    async respondRequest(id, body, actAs) {
      log("respondRequest", id, body, actAs);
      return body.decision;
    },
    async assign(id, applicationId, actAs) {
      log("assign", id, applicationId, actAs);
      return "active";
    },
    async chargePaid(id, ref) {
      log("chargePaid", id, ref);
      return "paid";
    },
    async chargeFailed(id, reason, willRetry) {
      log("chargeFailed", id, reason, willRetry);
      return "failed";
    },
    async partners(q) {
      log("partners", q);
      return [];
    },
  };
}

let client: WorkClient | null = null;

/** The vybd-work client for this process. */
export function work(): WorkClient {
  if (client) return client;
  if (workMode() === "fake") return (client = fakeClient());
  const token = process.env.WORK_SERVICE_TOKEN;
  if (!token) throw new Error("WORK_SERVICE_TOKEN is not set");
  return (client = realClient(`${process.env.WORK_URL!.replace(/\/$/, "")}/api/v1`, token));
}

/** Tests: swap in a client (a fresh fake by default). */
export function setWorkClient(c?: WorkClient): FakeWork | WorkClient {
  client = c ?? fakeClient();
  return client;
}

let cached: { at: number; list: Template[] } | null = null;

/** The template catalog, cached for 10 minutes (CONTRACT.md §1). */
export async function templates(): Promise<Template[]> {
  if (cached && Date.now() - cached.at < 10 * 60_000) return cached.list;
  const list = await work().templates();
  cached = { at: Date.now(), list };
  return list;
}

export function clearTemplateCache() {
  cached = null;
}
