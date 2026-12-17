import "server-only";

/**
 * Text out of an uploaded file, for search (M2). The type is decided from the file's own bytes and extension,
 * never from what the browser says it is. No model is involved: PDFs through unpdf, spreadsheets through SheetJS.
 * Scanned PDFs (images only) have no text and are refused; OCR comes later.
 */

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
/** Text kept from one file. Longer text is cut, and the cut is said in the result. */
export const MAX_TEXT_CHARS = 200_000;

export type FileKind = "pdf" | "spreadsheet" | "csv" | "text";
export const ACCEPTED = ".pdf,.txt,.md,.csv,.xlsx,.xls";
const MIME: Record<FileKind, string> = {
  pdf: "application/pdf",
  spreadsheet: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  csv: "text/csv",
  text: "text/plain",
};

export class UploadError extends Error {}

const startsWith = (b: Uint8Array, sig: number[]) => sig.every((x, i) => b[i] === x);

/** What the file is, checked against its first bytes. Throws UploadError for anything else. */
export function kindOf(name: string, bytes: Uint8Array): FileKind {
  const ext = name.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? "";
  if (ext === "pdf") {
    if (!startsWith(bytes, [0x25, 0x50, 0x44, 0x46])) throw new UploadError("That file says it's a PDF but isn't one.");
    return "pdf";
  }
  if (ext === "xlsx" || ext === "xls") {
    // xlsx is a zip (PK); old .xls is an OLE compound file.
    const zip = startsWith(bytes, [0x50, 0x4b, 0x03, 0x04]);
    const ole = startsWith(bytes, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
    if (!zip && !ole) throw new UploadError("That file says it's a spreadsheet but isn't one.");
    return "spreadsheet";
  }
  if (ext === "csv" || ext === "txt" || ext === "md") {
    if (bytes.includes(0)) throw new UploadError("That file isn't plain text.");
    return ext === "csv" ? "csv" : "text";
  }
  throw new UploadError("Upload a PDF, a spreadsheet (.xlsx, .xls, .csv) or a text file (.txt, .md).");
}

export const mimeOf = (kind: FileKind) => MIME[kind];

const tidy = (s: string) =>
  s
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

async function pdfText(bytes: Uint8Array) {
  const { extractText, getDocumentProxy } = await import("unpdf");
  let pdf;
  try {
    // A copy: pdf.js takes ownership of the buffer it is given.
    pdf = await getDocumentProxy(new Uint8Array(bytes));
  } catch (err) {
    console.error("[knowledge] PDF couldn't be opened", err);
    throw new UploadError("That PDF couldn't be read. It may be damaged or password-protected.");
  }
  const { text } = await extractText(pdf, { mergePages: false });
  return text.map((page) => page.trim()).filter(Boolean).join("\n\n");
}

async function sheetText(bytes: Uint8Array, kind: "spreadsheet" | "csv") {
  const XLSX = await import("xlsx");
  let book;
  try {
    book = kind === "csv" ? XLSX.read(new TextDecoder().decode(bytes), { type: "string" }) : XLSX.read(bytes, { type: "array" });
  } catch {
    throw new UploadError("That spreadsheet couldn't be read. It may be damaged or password-protected.");
  }
  const sheets = book.SheetNames.map((name) => {
    const csv = XLSX.utils.sheet_to_csv(book.Sheets[name], { blankrows: false }).trim();
    if (!csv) return "";
    return kind === "csv" ? csv : `Sheet: ${name}\n${csv}`;
  });
  return sheets.filter(Boolean).join("\n\n");
}

/** The file's text, tidied and capped. Throws UploadError when there is none to keep. */
export async function extractText(name: string, bytes: Uint8Array): Promise<{ kind: FileKind; text: string; truncated: boolean }> {
  if (bytes.byteLength === 0) throw new UploadError("That file is empty.");
  if (bytes.byteLength > MAX_UPLOAD_BYTES) throw new UploadError("Files can be up to 10 MB.");
  const kind = kindOf(name, bytes);
  const raw =
    kind === "pdf" ? await pdfText(bytes) : kind === "text" ? new TextDecoder().decode(bytes) : await sheetText(bytes, kind);
  const text = tidy(raw);
  if (!text) {
    throw new UploadError(
      kind === "pdf" ? "No text found in that PDF. It's probably a scan; scanned PDFs aren't supported yet." : "No text found in that file.",
    );
  }
  return text.length > MAX_TEXT_CHARS
    ? { kind, text: text.slice(0, MAX_TEXT_CHARS), truncated: true }
    : { kind, text, truncated: false };
}
