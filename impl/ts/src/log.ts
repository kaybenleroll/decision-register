// Opt-in diagnostics and error sanitising.
//
// stdout is the MCP channel, so a log line goes to stderr only, and only when
// `REGISTER_LOG` is non-empty. Raw error text (which may hold file paths) appears only
// in these lines, never in a tool result or in `status`.

import { logEnabled } from "./config.ts";

/** Writes one line to stderr when `REGISTER_LOG` is non-empty; otherwise does nothing. */
export function log(event: string, err?: unknown): void {
  if (!logEnabled()) return;
  const detail =
    err === undefined
      ? ""
      : `: ${err instanceof Error ? err.message : String(err)}`;
  try {
    process.stderr.write(`register: ${event}${detail}\n`);
  } catch {
    // logging must never break the caller
  }
}

/**
 * A model-safe description of an error: the errno code and syscall (`EACCES (open)`),
 * never a path; anything else becomes a fixed generic text.
 */
export function describeError(e: unknown): string {
  if (typeof e === "object" && e !== null) {
    const { code, syscall } = e as { code?: unknown; syscall?: unknown };
    if (typeof code === "string" && /^[A-Z][A-Z0-9_]*$/.test(code)) {
      return typeof syscall === "string" && /^[a-z0-9_]+$/i.test(syscall)
        ? `${code} (${syscall})`
        : code;
    }
  }
  return "file system error";
}
