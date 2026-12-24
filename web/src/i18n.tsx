import type { TaskPriority, TaskStatus } from "./types";

const STATUS_LABELS: Record<TaskStatus, string> = {
  backlog: "Backlog", todo: "To do", in_progress: "In progress", in_review: "In review",
  blocked: "Blocked", done: "Done", canceled: "Canceled",
};
const PRIORITY_LABELS: Record<TaskPriority, string> = {
  none: "No priority", urgent: "Urgent", high: "High", medium: "Medium", low: "Low",
};
export function taskStatusLabel(status: TaskStatus) {
  return STATUS_LABELS[status];
}
export function taskPriorityLabel(priority: TaskPriority) {
  return PRIORITY_LABELS[priority];
}
export const locale = "en" as const;
