/**
 * Writing the person's files safely. The terminal agent and the web app can
 * both write at once, so each write goes to its own temporary file and is
 * renamed into place (never half-written), and an edit made from an old copy
 * can be refused instead of silently overwriting a newer one.
 */
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

/** Short hash of a file's text: what an edit started from. */
export function textHash(text: string | null): string {
  return createHash("sha256").update(text ?? "").digest("hex").slice(0, 16);
}

/** Writes text atomically with mode 0600 (personal data), through a temporary file no other writer shares. */
export async function writeAtomic(path: string, text: string, mode = 0o600): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = join(dirname(path), `.${basename(path)}.${randomUUID()}.tmp`);
  try {
    await writeFile(tmp, text, { mode });
    await rename(tmp, path);
  } catch (e) {
    await rm(tmp, { force: true });
    throw e;
  }
}

/** The file changed since the edit started: the newer text is kept and handed back. */
export class StaleEditError extends Error {
  override name = "StaleEditError";
  constructor(
    readonly path: string,
    readonly current: string | null,
  ) {
    super(`${basename(path)} changed since you opened it (perhaps in your agent). Nothing was saved: look at the newer version first.`);
  }
}

export async function readTextOrNull(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

/** Throws StaleEditError when `expectHash` is given and the file's text no longer has it. */
export function checkFresh(path: string, current: string | null, expectHash: string | undefined): void {
  if (expectHash !== undefined && textHash(current) !== expectHash) throw new StaleEditError(path, current);
}
