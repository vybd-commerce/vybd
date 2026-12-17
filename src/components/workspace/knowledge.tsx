"use client";

import { useActionState, useState } from "react";
import {
  addKnowledgeAction,
  confirmKnowledgeAction,
  deleteKnowledgeAction,
  updateKnowledgeAction,
  uploadKnowledgeAction,
  type KnowledgeFormState,
} from "@/app/brands/knowledge-actions";

const input = "mt-2 h-10 w-full rounded-lg border border-line bg-bg px-3 text-[15px] text-body outline-none focus:border-ink-3";
const area = "mt-2 w-full resize-y rounded-lg border border-line bg-bg px-3 py-2 text-[15px] leading-6 text-body outline-none focus:border-ink-3";
const label = "text-[14px] font-medium text-ink";
const hint = "mt-0.5 text-[13px] text-ink-3";
const initial: KnowledgeFormState = { error: null, notice: null };

function Status({ state, idle }: { state: KnowledgeFormState; idle: string }) {
  return (
    <div aria-live="polite" className="text-[14px]">
      {state.error ? (
        <p role="alert" className="text-danger">
          {state.error}
        </p>
      ) : state.notice ? (
        <p className="text-ink">{state.notice}</p>
      ) : (
        <p className="text-ink-3">{idle}</p>
      )}
    </div>
  );
}

function VisibilityField({ id, value, canChooseRestricted }: { id: string; value?: string; canChooseRestricted: boolean }) {
  return (
    <div>
      <label htmlFor={id} className={label}>
        Who can see it
      </label>
      <select id={id} name="visibility" defaultValue={value ?? "brand"} className={`${input} pr-8`}>
        <option value="brand">Whole team</option>
        {canChooseRestricted && <option value="restricted">Owner and admins only</option>}
        <option value="shareable">Whole team, and outside contributors on a job</option>
      </select>
    </div>
  );
}

function NoteField({ id }: { id: string }) {
  return (
    <div>
      <label htmlFor={id} className={label}>
        Note for the owner <span className="font-normal text-ink-3">(optional)</span>
      </label>
      <input id={id} name="note" maxLength={500} placeholder="Why this change?" className={input} />
    </div>
  );
}

type Choice = { id: string; title: string };

/** Which existing item this one replaces (add forms), or is replaced by (editor), and when to check it again. */
function FreshnessFields({ id, choices, mode, checkBy, replacedBy }: { id: string; choices: Choice[]; mode: "replaces" | "replacedBy"; checkBy?: string | null; replacedBy?: string | null }) {
  const name = mode === "replaces" ? "replaces" : "replacedBy";
  return (
    <div className="grid gap-5 sm:grid-cols-2">
      <div>
        <label htmlFor={`${id}-rep`} className={label}>
          {mode === "replaces" ? "Replaces" : "Replaced by"} <span className="font-normal text-ink-3">(optional)</span>
        </label>
        <p id={`${id}-rep-hint`} className={hint}>
          {mode === "replaces" ? "An older item this one supersedes. It's kept, but search stops using it." : "A newer item that supersedes this one. Search then stops using this one."}
        </p>
        <select id={`${id}-rep`} name={name} defaultValue={replacedBy ?? ""} aria-describedby={`${id}-rep-hint`} className={`${input} pr-8`}>
          <option value="">Nothing</option>
          {replacedBy && !choices.some((c) => c.id === replacedBy) && <option value={replacedBy}>The current replacement</option>}
          {choices.map((c) => (
            <option key={c.id} value={c.id}>
              {c.title}
            </option>
          ))}
        </select>
      </div>
      <div>
        <label htmlFor={`${id}-check`} className={label}>
          Check again by <span className="font-normal text-ink-3">(optional)</span>
        </label>
        <p id={`${id}-check-hint`} className={hint}>
          When it may stop being true, e.g. a price list&rsquo;s end date. After that it&rsquo;s flagged.
        </p>
        <input id={`${id}-check`} name="checkBy" type="date" defaultValue={checkBy ?? ""} aria-describedby={`${id}-check-hint`} className={input} />
      </div>
    </div>
  );
}

const submit = "press h-10 shrink-0 rounded-full bg-accent px-5 font-medium text-accent-ink hover:bg-accent-hover disabled:opacity-60";

type AddProps = { brandId: string; appliesDirectly: boolean; canChooseRestricted: boolean; accept: string; choices: Choice[] };

/** Add one item, written here or from a file. Closed until asked for, so the list stays the page's subject. */
export function AddKnowledge(p: AddProps) {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<"write" | "upload">("write");
  if (!open) {
    return (
      <div className="mt-6 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-[14px] text-ink-2">Add a document, a decision or a fact the team should know.</p>
        <button type="button" onClick={() => setOpen(true)} className={submit}>
          Add knowledge
        </button>
      </div>
    );
  }
  const tab = "press rounded-full px-3 py-1 text-[13px] font-medium aria-selected:bg-ink aria-selected:text-bg text-ink-2 hover:text-ink";
  return (
    <div className="arrive mt-6 rounded-2xl border border-line bg-bg p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-[16px] font-semibold text-ink">Add knowledge</h2>
        <div className="flex items-center gap-2">
          <div role="tablist" aria-label="How to add it" className="flex gap-1 rounded-full border border-line p-0.5">
            <button type="button" role="tab" aria-selected={mode === "write"} onClick={() => setMode("write")} className={tab}>
              Write it
            </button>
            <button type="button" role="tab" aria-selected={mode === "upload"} onClick={() => setMode("upload")} className={tab}>
              Upload a file
            </button>
          </div>
          <button type="button" onClick={() => setOpen(false)} className="press rounded-md px-2 py-1 text-[13px] text-ink-2 hover:bg-subtle">
            Close
          </button>
        </div>
      </div>
      {mode === "write" ? <WriteForm {...p} /> : <UploadForm {...p} />}
    </div>
  );
}

function UploadForm({ brandId, appliesDirectly, canChooseRestricted, accept, choices }: AddProps) {
  const [state, action, pending] = useActionState(uploadKnowledgeAction, initial);
  return (
    <form action={action} role="tabpanel" aria-label="Upload a file" className="mt-5 space-y-5">
      <input type="hidden" name="brandId" value={brandId} />
      <div>
        <label htmlFor="u-file" className={label}>
          File
        </label>
        <p id="u-file-hint" className={hint}>
          PDF, spreadsheet (.xlsx, .xls, .csv) or text (.txt, .md), up to 10 MB. Its text is what gets searched; the file is kept to download.
        </p>
        <input
          id="u-file"
          name="file"
          type="file"
          required
          accept={accept}
          aria-describedby="u-file-hint"
          className="mt-2 block w-full text-[14px] text-ink-2 file:mr-3 file:h-9 file:rounded-full file:border file:border-line file:bg-bg file:px-4 file:text-[14px] file:font-medium file:text-ink hover:file:border-ink-3"
        />
      </div>
      <div>
        <label htmlFor="u-title" className={label}>
          Title <span className="font-normal text-ink-3">(optional)</span>
        </label>
        <input id="u-title" name="title" maxLength={200} placeholder="The file's name, if left empty" className={input} />
      </div>
      <VisibilityField id="u-vis" canChooseRestricted={canChooseRestricted} />
      <FreshnessFields id="u" choices={choices} mode="replaces" />
      {!appliesDirectly && <NoteField id="u-note" />}
      <div className="flex flex-col gap-3 border-t border-line pt-4 sm:flex-row sm:items-center sm:justify-between">
        <Status state={state} idle={appliesDirectly ? "It's added straight away." : "The owner approves it before it's added."} />
        <button type="submit" disabled={pending} className={submit}>
          {pending ? "Reading the file…" : appliesDirectly ? "Upload" : "Send for approval"}
        </button>
      </div>
    </form>
  );
}

function WriteForm({ brandId, appliesDirectly, canChooseRestricted, choices }: AddProps) {
  // React clears the form after each submit, so it's ready for the next item.
  const [state, action, pending] = useActionState(addKnowledgeAction, initial);
  return (
    <form action={action} role="tabpanel" aria-label="Write it" className="mt-5 space-y-5">
      <input type="hidden" name="brandId" value={brandId} />
      <div>
        <label htmlFor="k-title" className={label}>
          Title
        </label>
        <input id="k-title" name="title" required maxLength={200} placeholder="e.g. Wick supplier call, 12 Dec" className={input} />
      </div>
      <div>
        <label htmlFor="k-text" className={label}>
          Text
        </label>
        <p id="k-text-hint" className={hint}>
          Plain text. Paste a document or write what you learned.
        </p>
        <textarea id="k-text" name="text" required rows={8} maxLength={20000} aria-describedby="k-text-hint" className={area} />
      </div>
      <div>
        <label htmlFor="k-origin" className={label}>
          Where it came from <span className="font-normal text-ink-3">(optional)</span>
        </label>
        <p id="k-origin-hint" className={hint}>
          A link, a file name, or who said it and when. Shown with every answer that uses it.
        </p>
        <input id="k-origin" name="origin" maxLength={500} aria-describedby="k-origin-hint" className={input} />
      </div>
      <div className="grid gap-5 sm:grid-cols-2">
        <div>
          <label htmlFor="k-kind" className={label}>
            Kind
          </label>
          <select id="k-kind" name="kind" defaultValue="document" className={`${input} pr-8`}>
            <option value="document">Document</option>
            <option value="note">Note</option>
          </select>
        </div>
        <VisibilityField id="k-vis" canChooseRestricted={canChooseRestricted} />
      </div>
      <FreshnessFields id="k" choices={choices} mode="replaces" />
      {!appliesDirectly && <NoteField id="k-note" />}
      <div className="flex flex-col gap-3 border-t border-line pt-4 sm:flex-row sm:items-center sm:justify-between">
        <Status state={state} idle={appliesDirectly ? "It's added straight away." : "The owner approves it before it's added."} />
        <button type="submit" disabled={pending} className={submit}>
          {pending ? "Saving…" : appliesDirectly ? "Add" : "Send for approval"}
        </button>
      </div>
    </form>
  );
}

interface EditorProps {
  brandId: string;
  itemId: string;
  version: number;
  title: string;
  text: string;
  origin: string | null;
  visibility: string;
  checkBy: string | null;
  replacedBy: string | null;
  choices: Choice[];
  appliesDirectly: boolean;
  canChooseRestricted: boolean;
}

/** Edit an item's current version. A save makes a new version; the history keeps the old ones. */
export function KnowledgeEditor(p: EditorProps) {
  const [state, action, pending] = useActionState(updateKnowledgeAction, initial);
  return (
    <form key={p.version} action={action} className="mt-8 space-y-5">
      <input type="hidden" name="brandId" value={p.brandId} />
      <input type="hidden" name="itemId" value={p.itemId} />
      <input type="hidden" name="baseVersion" value={p.version} />
      <div>
        <label htmlFor="e-title" className={label}>
          Title
        </label>
        <input id="e-title" name="title" required maxLength={200} defaultValue={p.title} className={input} />
      </div>
      <div>
        <label htmlFor="e-text" className={label}>
          Text
        </label>
        <textarea id="e-text" name="text" required rows={Math.min(24, Math.max(6, p.text.split("\n").length + 2))} maxLength={200000} defaultValue={p.text} className={area} />
      </div>
      <div className="grid gap-5 sm:grid-cols-2">
        <div>
          <label htmlFor="e-origin" className={label}>
            Where it came from
          </label>
          <input id="e-origin" name="origin" maxLength={500} defaultValue={p.origin ?? ""} className={input} />
        </div>
        <VisibilityField id="e-vis" value={p.visibility} canChooseRestricted={p.canChooseRestricted} />
      </div>
      <FreshnessFields id="e" choices={p.choices} mode="replacedBy" checkBy={p.checkBy} replacedBy={p.replacedBy} />
      {!p.appliesDirectly && <NoteField id="e-note" />}
      <div className="sticky bottom-0 -mx-4 flex flex-col gap-2 border-t border-line bg-bg px-4 py-4 sm:flex-row sm:items-center sm:justify-between md:-mx-6 md:px-6">
        <Status state={state} idle={p.appliesDirectly ? "Changes save as a new version straight away." : "The owner approves your changes before they count."} />
        <button type="submit" disabled={pending} className={submit}>
          {pending ? "Saving…" : p.appliesDirectly ? "Save changes" : "Send for approval"}
        </button>
      </div>
    </form>
  );
}

/** "Still correct": clears the out-of-date flag (for the owner at once; anyone else asks the owner). */
export function ConfirmKnowledge({ brandId, itemId, version, appliesDirectly }: { brandId: string; itemId: string; version: number; appliesDirectly: boolean }) {
  const [state, action, pending] = useActionState(confirmKnowledgeAction, initial);
  if (state.notice) return <p className="text-[14px] font-medium text-ink">{state.notice}</p>;
  return (
    <form action={action} className="flex shrink-0 flex-col gap-1.5">
      <input type="hidden" name="brandId" value={brandId} />
      <input type="hidden" name="itemId" value={itemId} />
      <input type="hidden" name="baseVersion" value={version} />
      <button type="submit" disabled={pending} className="press h-9 self-start whitespace-nowrap rounded-full border border-line bg-bg px-4 text-[14px] font-medium text-ink hover:border-ink-3 disabled:opacity-60">
        {pending ? "Saving…" : appliesDirectly ? "Mark as still correct" : "Tell the owner it's still correct"}
      </button>
      {state.error && (
        <p role="alert" className="text-[13px] text-danger">
          {state.error}
        </p>
      )}
    </form>
  );
}

/** Delete, after a confirm step on the page itself (no browser dialog). */
export function DeleteKnowledge({ brandId, itemId, version, appliesDirectly }: { brandId: string; itemId: string; version: number; appliesDirectly: boolean }) {
  const [confirming, setConfirming] = useState(false);
  const [state, action, pending] = useActionState(deleteKnowledgeAction, initial);
  if (state.notice) return <p className="text-[14px] text-ink">{state.notice}</p>;
  if (!confirming) {
    return (
      <button type="button" onClick={() => setConfirming(true)} className="press h-9 rounded-full border border-line px-4 text-[14px] font-medium text-danger hover:border-danger">
        {appliesDirectly ? "Delete" : "Ask to delete"}
      </button>
    );
  }
  return (
    <form action={action} className="flex flex-col gap-2 sm:flex-row sm:items-center">
      <input type="hidden" name="brandId" value={brandId} />
      <input type="hidden" name="itemId" value={itemId} />
      <input type="hidden" name="baseVersion" value={version} />
      <p className="text-[14px] text-ink-2">{appliesDirectly ? "Delete it and all its versions for good?" : "Ask the owner to delete it?"}</p>
      <div className="flex gap-2">
        <button type="button" onClick={() => setConfirming(false)} className="press h-9 rounded-full border border-line px-4 text-[14px] font-medium text-ink hover:border-ink-3">
          Cancel
        </button>
        <button type="submit" disabled={pending} className="press h-9 rounded-full bg-danger px-4 text-[14px] font-medium text-white disabled:opacity-60">
          {pending ? "Deleting…" : appliesDirectly ? "Delete for good" : "Send request"}
        </button>
      </div>
      {state.error && (
        <p role="alert" className="text-[13px] text-danger">
          {state.error}
        </p>
      )}
    </form>
  );
}
