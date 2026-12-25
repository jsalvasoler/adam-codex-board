import type { Task } from "./types";

export type EditBaseline = Pick<Task, "version" | "description" | "title">;

// Compare the edited field, not the entire task. The caller patches just that
// field against the latest version, so intervening status edits are preserved.
export function editDecision(
  baseline: EditBaseline, latest: EditBaseline, field: "description" | "title",
  draft:string, initialText = baseline[field], hasPendingFiles = false,
) {
  if (!hasPendingFiles && (draft === initialText || draft === latest[field])) return "unchanged";
  if (latest.version < baseline.version || latest[field] !== baseline[field]) return "conflict";
  return "save";
}
