import "server-only";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

/**
 * Where uploaded files live. Locally a folder (UPLOAD_DIR, default .data/uploads, git-ignored); in Phase 2 object
 * storage behind the same three calls. Keys are made by the app (brand id / file id), never from a file's name.
 */

const KEY = /^[0-9a-f-]{36}\/[0-9a-f-]{36}$/;

function pathOf(key: string) {
  if (!KEY.test(key)) throw new Error(`Bad storage key: ${key}`);
  // The comment tells Next's file tracer this path is decided at run time, so it doesn't copy the whole project.
  return resolve(/* turbopackIgnore: true */ process.cwd(), process.env.UPLOAD_DIR || ".data/uploads", key);
}

export const storageKey = (brandId: string, fileId: string) => `${brandId}/${fileId}`;

export async function putFile(key: string, bytes: Uint8Array) {
  const p = pathOf(key);
  await mkdir(dirname(p), { recursive: true });
  await writeFile(p, bytes, { flag: "wx" });
}

export async function getFile(key: string): Promise<Buffer | null> {
  try {
    return await readFile(pathOf(key));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

export async function deleteFile(key: string) {
  await rm(pathOf(key), { force: true });
}
