// Cached names and activity are not links. Only explicit bindings, managed
// chats and discovered forks can make a conversation part of a task.
export const memberKey = (task,host,thread) => JSON.stringify([task,host,thread]);

export function chatMembership(db, board, taskId, task) {
  const filter=taskId ? " WHERE task=?" : "";
  const args=taskId ? [taskId] : [];
  const rows=db.prepare(`SELECT task,host,thread,cwd,project AS projectId
    FROM task_chats${filter} ORDER BY rowid DESC`).all(...args);
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='bindings'").get()) {
    rows.push(...db.prepare(`SELECT task,host,thread,cwd FROM bindings${filter} ORDER BY rowid DESC`).all(...args));
  }
  if (task) {
    for (const {threadId,hostId,cwd} of [task,...task.commentChats]) {
      if (threadId) rows.push({task:taskId,host:hostId,thread:threadId,cwd:cwd || ""});
    }
  } else {
    rows.push(...board.prepare(`SELECT id AS task,COALESCE(thread_codex_host_id,'local') AS host,
      thread_id AS thread FROM tasks WHERE thread_id IS NOT NULL UNION ALL
      SELECT task_id,COALESCE(thread_codex_host_id,'local'),thread_id FROM comments WHERE thread_id IS NOT NULL`).all());
  }
  const lineage=db.prepare(`SELECT task,host,thread,parent AS parentThreadId,title,cwd
    FROM task_chat_lineage${filter} ORDER BY rowid`).all(...args);
  const metadata=new Map(lineage.map(r=>[memberKey(r.task,r.host,r.thread),r]));
  // Older managed chats can have only the explicit report association.
  rows.push(...db.prepare(`SELECT task,host,thread FROM report_threads${filter}`).all(...args));
  rows.push(...lineage.filter(r=>r.parentThreadId));
  const hidden=new Set(db.prepare("SELECT host,thread FROM chat_subagents").all()
    .map(r=>memberKey(null,r.host,r.thread)));
  const members=new Map();
  for (const {task,host,thread,...other} of rows) {
    const key=memberKey(task,host,thread);
    if (members.has(key) || hidden.has(memberKey(null,host,thread))) continue;
    const saved=metadata.get(key);
    members.set(key,{task,host,thread, ...other,
      ...(saved && {title:saved.title,parentThreadId:saved.parentThreadId,cwd:other.cwd || saved.cwd})});
  }
  return members;
}
