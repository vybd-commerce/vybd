import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { and, eq, inArray } from "drizzle-orm";
import * as XLSX from "xlsx";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db, schema, sql } from "@/db";
import type { Ctx, MemberRole, ToolOutcome } from "@/lib/contracts";
import { personCtx } from "@/lib/core/ctx";
import { getFile, putFile, storageKey } from "@/lib/core/storage";
import { withBrand } from "@/lib/core/tenant";
import { createBrand } from "@/lib/identity/brands";
import { extractText, kindOf, MAX_TEXT_CHARS, UploadError } from "@/lib/knowledge/extract";
import { fileForDownload, getItem, stageFile, sweepStagedFiles } from "@/lib/knowledge/store";
import { approvals, runner } from "@/lib/system";

/**
 * M2 uploads: a file's text becomes a knowledge item, found by search; the file is kept and handed back only to
 * those who may see its item. Types are checked from the bytes. Uploads by anyone but the owner wait for approval.
 */

/** A one-page PDF with real text (Helvetica), with correct xref offsets. */
function pdfWith(lines: string[] | null) {
  const content = lines
    ? `BT /F1 12 Tf 72 720 Td 14 TL ${lines.map((l) => `(${l.replace(/[()\\]/g, "\\$&")}) Tj T*`).join(" ")} ET`
    : "0 0 1 rg 72 72 100 100 re f"; // a filled box: a "scan" with no text
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(out);
}

function xlsxWith(sheets: Record<string, unknown[][]>) {
  const book = XLSX.utils.book_new();
  for (const [name, rows] of Object.entries(sheets)) XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), name);
  return new Uint8Array(XLSX.write(book, { type: "array", bookType: "xlsx" }) as ArrayBuffer);
}

const text = (s: string) => new TextEncoder().encode(s);
const refusal = async (name: string, bytes: Uint8Array) => {
  const err = await extractText(name, bytes).catch((e) => e);
  expect(err).toBeInstanceOf(UploadError);
  return (err as Error).message;
};

describe("text extraction", () => {
  it("reads the text of a PDF, page by page", async () => {
    const out = await extractText("Supplier terms.pdf", pdfWith(["Hearth Wicks supplier terms", "Lead time is three weeks."]));
    expect(out.kind).toBe("pdf");
    expect(out.text).toContain("Hearth Wicks supplier terms");
    expect(out.text).toContain("Lead time is three weeks.");
  });

  it("refuses a PDF with no text, saying it's probably a scan", async () => {
    expect(await refusal("scan.pdf", pdfWith(null))).toMatch(/scan/);
  });

  it("reads every sheet of a spreadsheet, named, as rows", async () => {
    const out = await extractText("Costs.xlsx", xlsxWith({ Candles: [["Item", "Cost"], ["Wax", 2.1], ["Wick", 0.11]], Empty: [] }));
    expect(out.kind).toBe("spreadsheet");
    expect(out.text).toBe("Sheet: Candles\nItem,Cost\nWax,2.1\nWick,0.11");
  });

  it("reads CSV, text and Markdown, and tidies line endings and blank lines", async () => {
    expect((await extractText("a.csv", text("sku,price\r\nOAK-8,34\r\n"))).text).toBe("sku,price\nOAK-8,34");
    expect((await extractText("notes.md", text("# Notes  \r\n\r\n\r\n\r\nShip in March."))).text).toBe("# Notes\n\nShip in March.");
  });

  it("decides the type from the bytes, not the name or what the browser says", async () => {
    expect(await refusal("fake.pdf", text("not a pdf"))).toMatch(/isn't one/);
    expect(await refusal("fake.xlsx", text("not a sheet"))).toMatch(/isn't one/);
    expect(await refusal("bin.txt", new Uint8Array([104, 105, 0, 1]))).toMatch(/plain text/);
    expect(await refusal("page.html", text("<script>alert(1)</script>"))).toMatch(/Upload a PDF/);
    expect(() => kindOf("noext", text("x"))).toThrow(UploadError);
  });

  it("refuses empty and oversized files, and caps very long text", async () => {
    expect(await refusal("empty.txt", new Uint8Array())).toMatch(/empty/);
    expect(await refusal("big.txt", new Uint8Array(10 * 1024 * 1024 + 1).fill(97))).toMatch(/10 MB/);
    const long = await extractText("long.txt", text("word ".repeat(MAX_TEXT_CHARS)));
    expect(long.truncated).toBe(true);
    expect(long.text.length).toBe(MAX_TEXT_CHARS);
  });
});

describe("storage", () => {
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "vybd-uploads-"));
    process.env.UPLOAD_DIR = dir;
  });
  afterAll(async () => {
    delete process.env.UPLOAD_DIR;
    await rm(dir, { recursive: true, force: true });
  });

  it("stores and returns bytes under app-made keys only, and never overwrites", async () => {
    const key = storageKey(randomUUID(), randomUUID());
    await putFile(key, text("hello"));
    expect((await getFile(key))?.toString()).toBe("hello");
    await expect(putFile(key, text("again"))).rejects.toMatchObject({ code: "EEXIST" });
    expect(await getFile(storageKey(randomUUID(), randomUUID()))).toBeNull();
    await expect(getFile("../../etc/passwd")).rejects.toThrow(/Bad storage key/);
  });
});

describe("uploaded files as knowledge items", () => {
  let brandId: string;
  let ownerId: string;
  let owner: Ctx;
  let member: Ctx;

  const run = (name: string, input: unknown, ctx: Ctx) => runner.run(name, input, ctx, { idempotencyKey: randomUUID() });
  const done = <T>(o: ToolOutcome) => {
    if (o.status !== "done") throw new Error(`expected done, got ${JSON.stringify(o)}`);
    return o.output as T;
  };
  async function upload(ctx: Ctx, name: string, body: string, visibility = "brand") {
    const fileId = randomUUID();
    await withBrand({ brandId, userId: ctx.principalId }, (tx) =>
      stageFile(tx, ctx, { id: fileId, name, mime: "text/plain", size: body.length, sha256: "x", storageKey: storageKey(brandId, fileId), textChars: body.length }),
    );
    const out = await run("add_knowledge", { items: [{ title: name, text: body, origin: name, visibility, fileId }] }, ctx);
    return { fileId, out };
  }

  beforeAll(async () => {
    const [u] = await db.insert(schema.users).values({ email: `kf-owner-${randomUUID()}@test.dev` }).returning();
    ownerId = u.id;
    brandId = (await createBrand(ownerId, { name: "Files Co" })).id;
    const [m] = await db.insert(schema.users).values({ email: `kf-member-${randomUUID()}@test.dev` }).returning();
    await withBrand({ brandId, userId: ownerId }, (tx) => tx.insert(schema.members).values({ brandId, userId: m.id, role: "member" as MemberRole }));
    owner = personCtx({ brandId, userId: ownerId, role: "owner", surface: "web" });
    member = personCtx({ brandId, userId: m.id, role: "member", surface: "web" });
  });

  afterAll(async () => {
    await sql.end();
  });

  describe("the sweep for uploads that never became knowledge", () => {
    const filesOf = (ids: string[]) =>
      withBrand({ brandId, userId: ownerId }, (tx) =>
        tx.select({ id: schema.knowledgeFiles.id, createdAt: schema.knowledgeFiles.createdAt }).from(schema.knowledgeFiles).where(inArray(schema.knowledgeFiles.id, ids)),
      );
    // Ages this brand's files past the grace period; other test files' uploads stay fresh, so the sweep below
    // (which spans brands, as in the worker) leaves them alone.
    const age = (ids: string[]) =>
      withBrand({ brandId, userId: ownerId }, (tx) =>
        tx.update(schema.knowledgeFiles).set({ createdAt: new Date(Date.now() - 2 * 60 * 60 * 1000) }).where(inArray(schema.knowledgeFiles.id, ids)),
      );
    async function sweep() {
      const removed: string[] = [];
      const out = await sweepStagedFiles(new Date(), async (key) => void removed.push(key));
      return { ids: out.filter((r) => r.brandId === brandId).map((r) => r.fileId), removed };
    }

    it("removes a rejected upload, its stored bytes and nothing else, and audits it", async () => {
      const rejected = await upload(member, "rejected.txt", "A supplier list the owner turned down.");
      const waiting = await upload(member, "waiting.txt", "A price sheet still waiting for the owner.");
      const added = await upload(owner, "added.txt", "Terms the owner added directly.");
      const fresh = randomUUID();
      await withBrand({ brandId, userId: ownerId }, (tx) =>
        stageFile(tx, owner, { id: fresh, name: "fresh.txt", mime: "text/plain", size: 1, sha256: "x", storageKey: storageKey(brandId, fresh), textChars: 1 }),
      );
      if (rejected.out.status !== "pending_approval" || waiting.out.status !== "pending_approval") throw new Error("expected requests");
      await approvals.decide(rejected.out.approvalId, "rejected", owner);
      await age([rejected.fileId, waiting.fileId, added.fileId]);

      const { ids, removed } = await sweep();
      expect(ids).toEqual([rejected.fileId]);
      expect(removed).toEqual([storageKey(brandId, rejected.fileId)]);
      // Kept: the one still waiting for the owner, the one that became an item, and the one just uploaded.
      expect((await filesOf([waiting.fileId, added.fileId, fresh])).map((f) => f.id).sort()).toEqual([waiting.fileId, added.fileId, fresh].sort());
      const audit = await withBrand({ brandId, userId: ownerId }, (tx) =>
        tx.select({ refs: schema.auditEvents.refs }).from(schema.auditEvents).where(and(eq(schema.auditEvents.brandId, brandId), eq(schema.auditEvents.event, "knowledge.file.swept"))),
      );
      expect(audit.map((a) => a.refs)).toEqual([{ fileId: rejected.fileId, name: "rejected.txt" }]);

      // Once the waiting one is rejected too, the next sweep takes it; a second sweep finds nothing more.
      await approvals.decide(waiting.out.approvalId, "rejected", owner);
      expect((await sweep()).ids).toEqual([waiting.fileId]);
      expect((await sweep()).ids).toEqual([]);
    });

    it("restarts a staged file's clock when the same upload is sent again", async () => {
      const id = randomUUID();
      const file = { id, name: "again.txt", mime: "text/plain", size: 1, sha256: "x", storageKey: storageKey(brandId, id), textChars: 1 };
      await withBrand({ brandId, userId: ownerId }, (tx) => stageFile(tx, owner, file));
      await age([id]);
      await withBrand({ brandId, userId: ownerId }, (tx) => stageFile(tx, owner, file));
      const [f] = await filesOf([id]);
      expect(Date.now() - f.createdAt.getTime()).toBeLessThan(60_000);
      expect((await sweep()).ids).not.toContain(id);
    });

    it("can't be called by the app outside the function: the app role can't delete another brand's staged file", async () => {
      // The owner policies are for the function's owner only; the app role still sees one brand at a time.
      const { fileId } = await upload(member, "mine.txt", "Only this brand's.");
      const [u] = await db.insert(schema.users).values({ email: `kf-other-${randomUUID()}@test.dev` }).returning();
      const other = (await createBrand(u.id, { name: "Other Files Co" })).id;
      const gone = await withBrand({ brandId: other, userId: u.id }, (tx) =>
        tx.delete(schema.knowledgeFiles).where(eq(schema.knowledgeFiles.id, fileId)).returning(),
      );
      expect(gone).toHaveLength(0);
    });
  });

  it("links the owner's upload to its item, and search finds the file's text", async () => {
    const { fileId, out } = await upload(owner, "terms.txt", "Hearth Wicks ships cotton wicks within three weeks.");
    const itemId = done<{ added: { itemId: string }[] }>(out).added[0].itemId;
    const item = await withBrand({ brandId, userId: ownerId }, (tx) => getItem(tx, owner, itemId));
    expect(item.file).toMatchObject({ id: fileId, name: "terms.txt" });
    const hits = done<{ hits: { itemId: string; origin: string }[] }>(await run("search_knowledge", { query: "cotton wicks weeks" }, member)).hits;
    expect(hits[0]).toMatchObject({ itemId, origin: "terms.txt" });
  });

  it("keeps a member's upload unlinked until the owner approves it", async () => {
    const { fileId, out } = await upload(member, "pouch survey.csv", "refill,yes\nrefill,no");
    if (out.status !== "pending_approval") throw new Error(JSON.stringify(out));
    const before = await withBrand({ brandId, userId: ownerId }, (tx) => tx.select().from(schema.knowledgeFiles).where(eq(schema.knowledgeFiles.id, fileId)));
    expect(before[0].itemId).toBeNull();
    const [card] = (await approvals.listPending(owner)).filter((c) => c.approvalId === out.approvalId);
    expect(card).toBeTruthy();
    await approvals.decide(out.approvalId, "approved", owner);
    const after = await withBrand({ brandId, userId: ownerId }, (tx) => tx.select().from(schema.knowledgeFiles).where(eq(schema.knowledgeFiles.id, fileId)));
    expect(after[0].itemId).not.toBeNull();
  });

  it("won't attach one file to two items", async () => {
    const { fileId } = await upload(owner, "once.txt", "Only once.");
    const again = await run("add_knowledge", { items: [{ title: "Again", text: "Twice?", fileId }] }, owner);
    expect(again).toMatchObject({ status: "failed" });
    if (again.status === "failed") expect(again.error).toMatch(/already belongs/);
  });

  it("hands a file back only to people who may see its item", async () => {
    const { fileId: shared } = await upload(owner, "story.txt", "Brand story.");
    const { fileId: secret } = await upload(owner, "costs.txt", "Unit cost 9.80.", "restricted");
    const asMember = (id: string) => withBrand({ brandId, userId: member.principalId }, (tx) => fileForDownload(tx, member, id));
    const asOwner = (id: string) => withBrand({ brandId, userId: ownerId }, (tx) => fileForDownload(tx, owner, id));
    expect(await asMember(shared)).toMatchObject({ name: "story.txt" });
    expect(await asMember(secret)).toBeNull();
    expect(await asOwner(secret)).toMatchObject({ name: "costs.txt" });
  });

  it("isn't readable from another brand", async () => {
    const { fileId } = await upload(owner, "private.txt", "Ours.");
    const [u] = await db.insert(schema.users).values({ email: `kf-other-${randomUUID()}@test.dev` }).returning();
    const other = (await createBrand(u.id, { name: "Other Co" })).id;
    const otherOwner = personCtx({ brandId: other, userId: u.id, role: "owner", surface: "web" });
    expect(await withBrand({ brandId: other, userId: u.id }, (tx) => fileForDownload(tx, otherOwner, fileId))).toBeNull();
    const rows = await withBrand({ brandId: other, userId: u.id }, (tx) => tx.select().from(schema.knowledgeFiles));
    expect(rows).toEqual([]);
  });

  it("deletes the file's record with its item", async () => {
    const { fileId, out } = await upload(owner, "gone.txt", "Soon gone.");
    const itemId = done<{ added: { itemId: string }[] }>(out).added[0].itemId;
    done(await run("delete_knowledge_item", { itemId }, owner));
    const rows = await withBrand({ brandId, userId: ownerId }, (tx) => tx.select().from(schema.knowledgeFiles).where(eq(schema.knowledgeFiles.id, fileId)));
    expect(rows).toEqual([]);
  });
});
