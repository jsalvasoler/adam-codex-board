import { DatabaseSync } from "node:sqlite";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { homedir } from "node:os";
import path from "node:path";
import { CodexAppServer } from "../../server/codex-app-server.mjs";

const home = homedir();
const existingBoard = path.join(home, "repos/adam-codex-board/.data/taskboard.sqlite");
const codexHome = process.env.CODEX_HOME || path.join(home, ".codex");
export const stateDir = path.join(home, "Library/Application Support/JoansTaskboard");
export const boardFile = process.env.TASKBOARD_DATABASE ??
  (existsSync(existingBoard) ? existingBoard : path.join(stateDir, "taskboard.sqlite"));

function readSettings(file) {
  try { return JSON.parse(readFileSync(file,"utf8")); }
  catch (error) { if (error.code === "ENOENT") return {}; throw error; }
}

function listTasks() {
  const state = readSettings(path.join(codexHome, ".codex-global-state.json"));
  const projects = new Map((state["remote-projects"] ?? []).map(project => [project.id, project]));
  const settings = readSettings(path.join(path.dirname(boardFile), "client-storage.json"));
  const identities = JSON.parse(settings["taskboard.projectCodexIdentities.v1"] ?? "{}");
  const paths = JSON.parse(settings["taskboard.deviceWorkspacePaths.v1"] ?? "{}");
  const board = new DatabaseSync(boardFile, { readOnly: true });
  let tasks;
  try {
    tasks = board.prepare(`SELECT t.id, t.identifier || ' · ' || t.title AS title, p.id AS project,
      p.name, p.workspace_path AS cwd, t.worktree_path AS worktree, t.thread_id AS thread,
      t.thread_codex_host_id AS boundHost, t.thread_workspace_path AS boundPath
      FROM tasks t JOIN projects p ON p.id=t.project_id WHERE t.archived_at IS NULL ORDER BY t.identifier`).all();
  } finally { board.close(); }
  return tasks.map(task => {
    const saved = identities[task.project];
    const remote = projects.get(saved?.codexProjectId ?? task.project);
    const hostId = saved?.codexProjectKind === "remote" ? saved.codexHostId : remote?.hostId ?? "local";
    return {...task, cwd:task.worktree || saved?.workspacePath || remote?.remotePath || paths[task.project] || task.cwd, hostId};
  });
}

export function appServer(hostId) {
  if (hostId === "local") {
    const bundled = "/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex";
    return new CodexAppServer({executable:existsSync(bundled) ? bundled : "codex"});
  }
  const state = readSettings(path.join(codexHome, ".codex-global-state.json"));
  const host = (state["codex-managed-remote-connections"] ?? []).find(entry => entry.hostId === hostId);
  const ssh = host?.alias || host?.hostname;
  if (!/^[a-z0-9][a-z0-9._-]*$/i.test(ssh ?? "")) throw new Error("No configured SSH destination for this project.");
  return new CodexAppServer({executable:"/usr/bin/ssh", commandPrefix:["-T","-o","BatchMode=yes","-o","ConnectTimeout=8",
    ...(host.sshPort ? ["-p",String(host.sshPort)] : []), ...(host.identity ? ["-i",host.identity] : []), "--",ssh,
    'if test -x "$HOME/.codex/packages/standalone/current/bin/codex"; then c="$HOME/.codex/packages/standalone/current/bin/codex"; else c=codex; fi; exec "$c"']});
}

async function findProject(api, task) {
  let cursor;
  const matches = [];
  do {
    const page = await api.request("project/list", {cursor, limit:100});
    matches.push(...page.data.filter(project => project.roots.some(root => root.path === task.cwd)));
    cursor = page.nextCursor;
  } while (cursor);
  const primary = matches.filter(p => p.roots[0]?.path === task.cwd);
  const candidates = primary.length ? primary : matches;
  const named = candidates.filter(p => p.name === task.name);
  if (named.length === 1) return named[0].id;
  if (candidates.length === 1) return candidates[0].id;
  if (candidates.length) throw new Error("Several Codex projects match this workspace.");
  const result = await api.request("project/create", {name:task.name, roots:[{path:task.cwd}],
    idempotencyKey:"joan-taskboard:" + (task.project ?? task.cwd)});
  return result.project.id;
}

export async function taskChat(id) {
  const task = listTasks().find(t => t.id === id);
  if (!task?.cwd || !path.isAbsolute(task.cwd)) throw new Error("This task needs a mapped project folder.");
  mkdirSync(stateDir, {recursive:true, mode:0o700});
  const db = new DatabaseSync(path.join(stateDir, "chats.sqlite"));
  const api = appServer(task.hostId);
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS bindings (task TEXT, host TEXT, cwd TEXT, thread TEXT NOT NULL,
      PRIMARY KEY(task,host,cwd))`);
    const deadline = Date.now() + 45_000;
    for (;;) {
      try { db.exec("BEGIN IMMEDIATE"); break; }
      catch (error) {
        if (error.errcode !== 5 || Date.now() >= deadline) throw error;
        await delay(150);
      }
    }
    const key = [task.id,task.hostId,task.cwd];
    let threadId = db.prepare("SELECT thread FROM bindings WHERE task=? AND host=? AND cwd=?").get(...key)?.thread;
    if (!threadId && task.thread && (task.boundHost ?? "local") === task.hostId && (!task.boundPath || task.boundPath === task.cwd)) threadId = task.thread;
    if (threadId) {
      const {thread} = await api.request("thread/read",{threadId});
      if (thread.cwd !== task.cwd) throw new Error("The saved chat belongs to a different workspace.");
    } else {
      const projectId = await findProject(api,task);
      const {thread} = await api.startThread({cwd:task.cwd,projectId,ephemeral:false});
      threadId = thread.id;
      await api.request("thread/inject_items", {threadId,items:[{type:"message",role:"user",
        content:[{type:"input_text",text:task.title}]}]});
      await api.request("thread/name/set",{threadId,name:task.title});
    }
    db.prepare("INSERT OR IGNORE INTO bindings VALUES (?,?,?,?)").run(...key,threadId);
    db.exec("COMMIT");
    const url = new URL("codex://threads/" + encodeURIComponent(threadId));
    url.searchParams.set("hostId",task.hostId);
    return {url:String(url),threadId};
  } finally { db.close(); await api.close(); }
}
