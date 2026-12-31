// The server's configuration from the environment (contract/runtime.md "Journal location").
//
// The one module that reads the process environment. Every function reads it when called,
// never at import, so a variable changed after start-up (as the tests do) takes effect.

import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Environment variables by name; the process environment unless a caller passes another. */
export type Env = Readonly<Record<string, string | undefined>>;

/** The process environment, read at the call. */
export const processEnv = (): Env => process.env;

const nonEmpty = (v: string | undefined): string | undefined =>
  v === undefined || v === "" ? undefined : v;

/** The data root: CLAUDE_PLUGIN_DATA, else `<temp>/decision-register-data`. */
export const dataRoot = (env: Env = processEnv()): string =>
  nonEmpty(env["CLAUDE_PLUGIN_DATA"]) ??
  join(tmpdir(), "decision-register-data");

/** The project path, verbatim: CLAUDE_PROJECT_DIR, else the working directory. */
export const projectPath = (env: Env = processEnv()): string =>
  nonEmpty(env["CLAUDE_PROJECT_DIR"]) ?? process.cwd();

/** First 16 hex digits of the SHA-256 of the UTF-8 project path. */
export const projectKey = (env: Env = processEnv()): string =>
  createHash("sha256")
    .update(projectPath(env), "utf8")
    .digest("hex")
    .slice(0, 16);

/** The project folder `<data root>/<project key>` that holds journals and pid files. */
export const projectDir = (env: Env = processEnv()): string =>
  join(dataRoot(env), projectKey(env));

/** CLAUDE_CODE_SESSION_ID, or null when unset or empty. */
export const envSessionId = (env: Env = processEnv()): string | null =>
  nonEmpty(env["CLAUDE_CODE_SESSION_ID"]) ?? null;

/** REGISTER_CLOCK_OFFSET_SECONDS (test-only) in ms; 0 when unset or not a number. */
export function clockOffsetMs(env: Env = processEnv()): number {
  const n = Number.parseInt(env["REGISTER_CLOCK_OFFSET_SECONDS"] ?? "", 10);
  return Number.isFinite(n) ? n * 1000 : 0;
}

/** Whether REGISTER_LOG asks for diagnostics on stderr (non-empty). */
export const logEnabled = (env: Env = processEnv()): boolean =>
  (env["REGISTER_LOG"] ?? "") !== "";
