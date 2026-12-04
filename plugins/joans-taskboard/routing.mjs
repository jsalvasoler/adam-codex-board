import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { CodexAppServer } from "../../server/codex-app-server.mjs";

const home = homedir();
const existingBoard = path.join(home, "repos/adam-codex-board/.data/taskboard.sqlite");
const codexHome = process.env.CODEX_HOME || path.join(home, ".codex");
export const stateDir = process.env.TASKBOARD_STATE_DIR ?? path.join(home, "Library/Application Support/JoansTaskboard");
export const boardFile = process.env.TASKBOARD_DATABASE ??
  (existsSync(existingBoard) ? existingBoard : path.join(stateDir, "taskboard.sqlite"));

function readSettings(file) {
  try { return JSON.parse(readFileSync(file,"utf8")); }
  catch (error) { if (error.code === "ENOENT") return {}; throw error; }
}

function connections() {
  const state = readSettings(path.join(codexHome, ".codex-global-state.json"));
  return state["codex-managed-remote-connections"] ?? [];
}

function loadTask(taskId, commentId) {
  const board = new DatabaseSync(boardFile, {readOnly:true});
  try {
    const task = board.prepare(`SELECT identifier || ' · ' || title AS title, thread_id AS threadId,
      COALESCE(thread_codex_host_id, 'local') AS hostId, thread_workspace_path AS cwd
      FROM tasks WHERE id=?`).get(taskId);
    if (!task) throw new Error("This task could not be found.");
    if (commentId) {
      const comment = board.prepare("SELECT body FROM comments WHERE id=? AND task_id=?").get(commentId,taskId);
      if (!comment) throw new Error("The selected comment does not belong to this task.");
      task.comment = comment.body;
    }
    task.commentChats = board.prepare(`SELECT thread_id AS threadId,
      COALESCE(thread_codex_host_id, 'local') AS hostId, COALESCE(thread_workspace_path, '') AS cwd
      FROM comments WHERE task_id=? AND thread_id IS NOT NULL ORDER BY created_at DESC`).all(taskId);
    return task;
  } finally { board.close(); }
}

function chatDatabase() {
  mkdirSync(stateDir, {recursive:true, mode:0o700});
  const db = new DatabaseSync(path.join(stateDir, "chats.sqlite"));
  db.exec(`PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS task_chats (
      task TEXT NOT NULL, host TEXT NOT NULL, cwd TEXT NOT NULL, thread TEXT NOT NULL,
      project TEXT NOT NULL, PRIMARY KEY(task,host,thread))`);
  return db;
}

export function taskChatOptions(taskId) {
  const task = loadTask(taskId);
  const hosts = [{id:"local", name:"This Mac"}, ...connections().map(host => ({
    id:host.hostId, name:host.displayName || host.alias || host.hostname,
  }))];
  const db = chatDatabase();
  try {
    const chats = db.prepare(`SELECT thread AS threadId, host AS hostId, cwd, project AS projectId
      FROM task_chats WHERE task=? ORDER BY rowid DESC`).all(taskId);
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='bindings'").get()) {
      chats.push(...db.prepare("SELECT thread AS threadId, host AS hostId, cwd FROM bindings WHERE task=? ORDER BY rowid DESC").all(taskId));
    }
    if (task.threadId) chats.push({threadId:task.threadId, hostId:task.hostId, cwd:task.cwd || ""});
    chats.push(...task.commentChats);
    const seen = new Set();
    return {hosts, chats:chats.filter(chat => {
      const key = JSON.stringify([chat.hostId, chat.threadId]);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })};
  } finally { db.close(); }
}

function sshArguments(hostId) {
  const host = connections().find(entry => entry.hostId === hostId);
  const ssh = host?.alias || host?.hostname;
  if (!/^[a-z0-9][a-z0-9._-]*$/i.test(ssh ?? "")) throw new Error("No configured SSH destination for this project.");
  return ["-T","-o","BatchMode=yes","-o","ConnectTimeout=8",
    ...(host.sshPort ? ["-p",String(host.sshPort)] : []), ...(host.identity ? ["-i",host.identity] : []), "--",ssh];
}

export function appServer(hostId) {
  if (hostId === "local") {
    const bundled = "/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex";
    return new CodexAppServer({executable:existsSync(bundled) ? bundled : "codex"});
  }
  return new CodexAppServer({executable:"/usr/bin/ssh", commandPrefix:[...sshArguments(hostId),
    'if test -x "$HOME/.codex/packages/standalone/current/bin/codex"; then c="$HOME/.codex/packages/standalone/current/bin/codex"; else c=codex; fi; exec "$c"']});
}

async function readProjects(api, hostId) {
  let cursor;
  const projects = [];
  do {
    const page = await api.request("project/list", {cursor, limit:100});
    for (const project of page.data) {
      for (const root of project.roots) {
        if (path.isAbsolute(root.path)) projects.push({id:project.id, name:project.name, cwd:root.path});
      }
    }
    cursor = page.nextCursor;
  } while (cursor);
  const state = readSettings(path.join(codexHome, ".codex-global-state.json"));
  for (const entry of state["remote-projects"] ?? []) {
    if (entry.hostId !== hostId || !entry.remotePath || !path.isAbsolute(entry.remotePath)) continue;
    const name = entry.label || path.basename(entry.remotePath);
    if (!projects.some(project => project.cwd === entry.remotePath && project.name === name)) {
      projects.push({id:entry.id, name, cwd:entry.remotePath, desktopOnly:true});
    }
  }
  return projects;
}

export async function chatProjects(hostId) {
  const api = appServer(hostId);
  try { return {projects:await readProjects(api, hostId)}; }
  finally { await api.close(); }
}

const execute = promisify(execFile);

async function hostCommand(hostId, args) {
  try {
    if (hostId === "local") return (await execute(args[0], args.slice(1))).stdout;
    // SSH passes the command through the remote shell. Quote every argument individually.
    const quoted = args.map(arg => "'" + arg.replaceAll("'", "'\"'\"'") + "'").join(" ");
    return (await execute("/usr/bin/ssh", [...sshArguments(hostId), quoted])).stdout;
  } catch (error) {
    throw new Error(error.stderr?.trim() || error.message, {cause:error});
  }
}

async function createChatWorktree(hostId, cwd) {
  const stdout = await hostCommand(hostId, ["sh", "-ec", `
      cd "$2"
      root=$(git rev-parse --show-toplevel) && git rev-parse --verify HEAD >/dev/null || {
        echo "A new worktree needs a Git repository with a commit. Choose Existing project folder to continue here." >&2
        exit 1
      }
      prefix=$(git rev-parse --show-prefix)
      parent="\${CODEX_HOME:-$HOME/.codex}/worktrees/$1"
      mkdir -p "$parent"
      tree="$parent/\${root##*/}"
      git worktree add --quiet --detach "$tree" HEAD >&2 || { rmdir "$parent"; exit 1; }
      printf '%s\\n' "$tree" "$tree/\${prefix%/}"
    `, "taskboard-worktree", randomUUID(), cwd]);
  const [root, directory] = stdout.trimEnd().split("\n");
  return {root, cwd:path.normalize(directory).replace(/\/$/, "")};
}

export async function taskChat({taskId, hostId, threadId, projectId, cwd, commentId, useWorktree = true}) {
  if (!hostId || (!threadId && !(projectId && cwd))) throw new Error("Select a host and project to start a chat.");
  if (threadId && (projectId || cwd)) throw new Error("Choose a saved chat or select a new workspace.");
  const task = loadTask(taskId, commentId);
  const api = appServer(hostId);
  try {
    if (threadId) {
      const saved = taskChatOptions(taskId).chats.find(chat => chat.threadId === threadId && chat.hostId === hostId);
      if (!saved) throw new Error("This chat is not linked to this task on the selected host.");
      const {thread} = await api.request("thread/read", {threadId});
      if (saved.cwd && thread.cwd !== saved.cwd) {
        const same = await api.request("command/exec", {command:["test", saved.cwd, "-ef", thread.cwd]});
        if (same.exitCode !== 0) throw new Error("The saved chat belongs to a different workspace.");
      }
    } else {
      const projects = await readProjects(api, hostId);
      const selected = projects.find(project => project.id === projectId && project.cwd === cwd);
      if (!selected) {
        throw new Error("The selected workspace is no longer available on this host.");
      }
      if (selected.desktopOnly) {
        const result = await api.request("project/create", {name:selected.name, roots:[{path:cwd}],
          idempotencyKey:"joan-taskboard:" + selected.id});
        projectId = result.project.id;
      }
      const worktree = useWorktree ? await createChatWorktree(hostId, cwd) : null;
      try {
        const {thread} = await api.startThread({cwd:worktree?.cwd ?? cwd, projectId, ephemeral:false});
        threadId = thread.id;
        cwd = thread.cwd;
      } catch (error) {
        if (worktree) await hostCommand(hostId, ["git", "-C", cwd, "worktree", "remove", worktree.root]);
        throw error;
      }
      await api.request("thread/inject_items", {threadId,items:[{type:"message",role:"user",
        content:[{type:"input_text",text:task.comment ? task.title + "\n\n" + task.comment : task.title}]}]});
      const db = chatDatabase();
      try {
        db.prepare("INSERT INTO task_chats (task, host, cwd, thread, project) VALUES (?, ?, ?, ?, ?)")
          .run(taskId, hostId, cwd, threadId, projectId);
      } finally { db.close(); }
      await api.request("thread/name/set",{threadId,name:task.title});
    }
    const url = new URL("codex://threads/" + encodeURIComponent(threadId));
    url.searchParams.set("hostId",hostId);
    return {url:String(url),threadId};
  } finally { await api.close(); }
}
