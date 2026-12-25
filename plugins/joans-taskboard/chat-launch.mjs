import { createHash } from "node:crypto";

// Keep the launch fingerprint, not a second copy of the user's prompt.
const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");

export function launchKey({taskId, hostId, cwd, useWorktree, commentId, review, prompt, reportBack}) {
  return digest([
    taskId, hostId, cwd, useWorktree, commentId, review, prompt, reportBack,
  ]);
}

export function claimLaunch(db,options) {
  const {taskId,hostId,threadId,requestId,projectId}=options;
  const legacy=launchKey(options);
  const key=requestId ? "id:"+digest([taskId,hostId,requestId]) : legacy;
  const lookup=()=>pendingLaunch(db,{taskId,hostId,threadId,key});
  const previous=lookup();
  if (threadId && !previous) return {};
  const reservation=previous?.key ?? key;
  const fingerprint=threadId ? undefined : requestId ? digest([projectId,legacy]) : legacy;
  const release=reserveLaunch(db,reservation,fingerprint);
  try {
    // Re-read under the reservation in case another process finished setup.
    const receipt=db.prepare("SELECT thread,cwd,outcome FROM launch_requests WHERE request_key=?").get(reservation);
    return {key:reservation,release,pending:lookup(),receipt};
  } catch (error) {
    release();
    throw error;
  }
}

export function pendingLaunch(db, {taskId, hostId, threadId, key}) {
  db.exec(`CREATE TABLE IF NOT EXISTS launch_requests (
    request_key TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, owner INTEGER,
    thread TEXT, cwd TEXT, outcome TEXT)`);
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

export function updateLaunch(db, {taskId,hostId,threadId,key,cwd,outcome}, phase, previous) {
  if (!phase) {
    db.exec("BEGIN IMMEDIATE");
    try {
      if (key.startsWith("id:")) {
        db.prepare("UPDATE launch_requests SET thread=?,cwd=?,outcome=? WHERE request_key=?").run(threadId,cwd,outcome,key);
      }
      db.prepare("DELETE FROM pending_chat_launches WHERE task=? AND host=? AND thread=?").run(taskId,hostId,threadId);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    return;
  }
  const changed = db.prepare(`UPDATE pending_chat_launches SET phase=?
    WHERE task=? AND host=? AND thread=? AND phase=?`).run(phase,taskId,hostId,threadId,previous);
  if (!changed.changes) throw new Error("Chat setup is already being handled. Check Threads.");
}

// A process may disappear between allocation and acknowledgement. Retain the
// request fingerprint across restarts, but reclaim a dead process's reservation.
export function reserveLaunch(db,key,fingerprint) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const row=db.prepare("SELECT * FROM launch_requests WHERE request_key=?").get(key);
    if (row && fingerprint && row.fingerprint !== fingerprint) throw new Error("This request ID was used with different launch settings.");
    if (row?.owner) {
      try {
        process.kill(row.owner,0);
        throw new Error("This launch is already being handled. Check Threads.");
      } catch (error) {
        if (error.code !== "ESRCH") throw error;
      }
    }
    db.prepare(`INSERT INTO launch_requests(request_key,fingerprint,owner) VALUES(?,?,?)
      ON CONFLICT(request_key) DO UPDATE SET owner=excluded.owner`).run(key,fingerprint ?? row?.fingerprint ?? key,process.pid);
    db.exec("COMMIT");
    return () => db.prepare("UPDATE launch_requests SET owner=NULL WHERE request_key=? AND owner=?").run(key,process.pid);
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
