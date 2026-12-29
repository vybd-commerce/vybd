"use server";

import { notFound, redirect } from "next/navigation";
import { opsAct } from "@/lib/jobs";
import { requirePrincipal } from "@/lib/session";

/** An operator's move on a job: take it, post progress, deliver, stop it, or reopen it. */
export async function opsJobAction(form: FormData) {
  const jobId = String(form.get("jobId") ?? "");
  const { userId, role } = await requirePrincipal(`/ops/jobs/${jobId}`);
  if (role !== "operator") notFound();
  const what = String(form.get("do") ?? "");
  const text = String(form.get("text") ?? "").trim().slice(0, 4000);
  const links = String(form.get("links") ?? "")
    .split(/\s+/)
    .filter((l) => /^https:\/\/\S+$/.test(l))
    .slice(0, 20);
  let notice = "Done.";
  try {
    if (what === "claim") await opsAct(userId, jobId, { claim: true });
    else if (what === "progress" && text) await opsAct(userId, jobId, { progress: text });
    else if (what === "deliver" && text) await opsAct(userId, jobId, { deliver: { summary: text, links } });
    else if (what === "fail" && text) await opsAct(userId, jobId, { fail: text });
    else if (what === "reopen") await opsAct(userId, jobId, { reopen: true });
    else notice = "Write something first.";
  } catch (err) {
    if (((err as { status?: number }).status ?? 500) >= 500) throw err;
    notice = (err as Error).message;
  }
  redirect(`/ops/jobs/${jobId}?notice=${encodeURIComponent(notice)}`);
}
