/**
 * Entrypoint detection shared by the stdio CLI and server module.
 * Only path identity is checked; importing this helper does not start a server.
 */

import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Return whether Node's script argument identifies this file module.
 * @param argv1 Script path from process.argv[1], or undefined when absent.
 * @param metaUrl File URL from import.meta.url for the candidate module.
 * @returns True for the same canonical path, including symlinked entrypoints.
 * Filesystem lookup failure falls back to resolved paths.
 * @throws TypeError if metaUrl is not a valid file URL.
 */
export function isMainModule(argv1: string | undefined, metaUrl: string): boolean {
  if (!argv1) {
    return false;
  }
  const canonical = (p: string): string => {
    try {
      return realpathSync(p);
    } catch {
      return resolve(p);
    }
  };
  const a = canonical(argv1);
  const b = canonical(fileURLToPath(metaUrl));
  return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}
