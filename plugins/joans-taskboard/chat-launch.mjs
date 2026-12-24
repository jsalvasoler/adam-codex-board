import { createHash } from "node:crypto";

// Keep the launch fingerprint, not a second copy of the user's prompt.
export function launchKey({taskId, hostId, cwd, useWorktree, commentId, review, prompt, reportBack}) {
  return createHash("sha256").update(JSON.stringify([
    taskId, hostId, cwd, useWorktree, commentId, review, prompt, reportBack,
  ])).digest("hex");
}

export function pendingLaunch(db, {taskId, hostId, threadId, key}) {
  db.exec(`CREATE TABLE IF NOT EXISTS pending_chat_launches (
    task TEXT NOT NULL, host TEXT NOT NULL, thread TEXT NOT NULL,
    request_key TEXT NOT NULL, source TEXT NOT NULL, comment_id TEXT, report_back INTEGER NOT NULL,
    phase TEXT NOT NULL DEFAULT 'allocated', PRIMARY KEY(task,host,thread))`);
  return db.prepare(`SELECT p.thread AS threadId, p.source, p.comment_id AS commentId, p.request_key AS key, p.phase,
      p.report_back AS reportBack, c.cwd, c.project AS projectId
    FROM pending_chat_launches p JOIN task_chats c USING(task,host,thread)
    WHERE p.task=? AND p.host=? AND ${threadId ? "p.thread" : "p.request_key"}=?`)
    .get(taskId,hostId,threadId || key);
}

export function recordLaunch(db, {taskId,hostId,threadId,cwd,projectId,source,key,commentId,reportBack}, replaces) {
  db.exec("BEGIN IMMEDIATE");
  try {
    if (replaces) {
      // Only a never-materialized empty thread can be replaced. Retain its worktree.
      for (const table of ["pending_chat_launches","task_chats","task_chat_lineage","report_threads","chat_activity"]) {
        db.prepare(`DELETE FROM ${table} WHERE task=? AND host=? AND thread=?`).run(taskId,hostId,replaces);
      }
    }
    db.prepare("INSERT INTO task_chats (task,host,thread,cwd,project) VALUES (?,?,?,?,?)")
      .run(taskId,hostId,threadId,cwd,projectId);
    db.prepare("INSERT INTO pending_chat_launches (task,host,thread,request_key,source,comment_id,report_back) VALUES (?,?,?,?,?,?,?)")
      .run(taskId,hostId,threadId,key,source,commentId ?? null,Number(reportBack));
    db.prepare("INSERT OR REPLACE INTO selections VALUES (?,?,?)").run(taskId,hostId,source);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function updateLaunch(db, {taskId,hostId,threadId}, phase, previous) {
  if (!phase) {
    db.prepare("DELETE FROM pending_chat_launches WHERE task=? AND host=? AND thread=?").run(taskId,hostId,threadId);
    return;
  }
  const changed = db.prepare(`UPDATE pending_chat_launches SET phase=?
    WHERE task=? AND host=? AND thread=? AND phase=?`).run(phase,taskId,hostId,threadId,previous);
  if (!changed.changes) throw new Error("Chat setup is already being handled. Check Linked chats.");
}
