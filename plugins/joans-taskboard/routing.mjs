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
  const rows = state["codex-managed-remote-connections"] ?? [];
  return [...new Map(rows.map(h => [h.hostId,h])).values()];
}

function loadTask(taskId, commentId) {
  const board = new DatabaseSync(boardFile, {readOnly:true});
  try {
    const task = board.prepare(`SELECT description, status, identifier || ' · ' || title AS title, thread_id AS threadId,
      COALESCE(thread_codex_host_id, 'local') AS hostId, thread_workspace_path AS cwd
      FROM tasks WHERE id=?`).get(taskId);
    if (!task) throw new Error("This task could not be found.");
    if (commentId) {
      const comment = board.prepare("SELECT body FROM comments WHERE id=? AND task_id=?").get(commentId,taskId);
      if (!comment) throw new Error("The selected comment does not belong to this task.");
      task.comment = comment.body;
    }
    task.comments = board.prepare("SELECT id, body, created_at FROM comments WHERE task_id=? ORDER BY created_at").all(taskId);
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
    CREATE TABLE IF NOT EXISTS selections (task TEXT PRIMARY KEY, host TEXT, cwd TEXT);
    CREATE TABLE IF NOT EXISTS processed_turns (thread TEXT, turn TEXT, PRIMARY KEY(thread,turn));
    CREATE TABLE IF NOT EXISTS report_threads (thread TEXT PRIMARY KEY, host TEXT, task TEXT);
    CREATE TABLE IF NOT EXISTS task_chats (
      task TEXT NOT NULL, host TEXT NOT NULL, cwd TEXT NOT NULL, thread TEXT NOT NULL,
      project TEXT NOT NULL, PRIMARY KEY(task,host,thread));
    CREATE TABLE IF NOT EXISTS chat_subagents (
      host TEXT NOT NULL, thread TEXT NOT NULL, PRIMARY KEY(host,thread));
    CREATE TABLE IF NOT EXISTS task_chat_lineage (
      task TEXT NOT NULL, host TEXT NOT NULL, thread TEXT NOT NULL,
      parent TEXT, title TEXT, cwd TEXT NOT NULL, PRIMARY KEY(task,host,thread))`);
  return db;
}

export function workspaceOptions(taskId) {
  const hosts = [{id:"local", name:"This Mac"}, ...connections().map(host => ({
    id:host.hostId, name:[host.displayName, host.alias || host.hostname].filter(Boolean).filter((v,i,a)=>a.indexOf(v)===i).join(" · "),
  }))];
  const db = chatDatabase();
  try {
    const preferred = db.prepare("SELECT host AS hostId,cwd FROM selections ORDER BY (task=?) DESC,rowid DESC LIMIT 1").get(taskId);
    const {localCheckout,devbox} = readSettings(path.join(stateDir,"settings.json"));
    const presets = [];
    if (localCheckout) presets.push({label:"Investigate locally",hostId:"local",cwd:localCheckout,useWorktree:false});
    const dev = devbox?.hostname && connections().find(h=>h.hostname===devbox.hostname);
    if (dev && devbox.checkout) presets.push({label:"New devbox worktree",hostId:dev.hostId,cwd:devbox.checkout,useWorktree:true});
    return {hosts,preferred,presets};
  } finally { db.close(); }
}

export function taskChatOptions(taskId, {includeSubagents=false}={}) {
  const task = loadTask(taskId);
  const db = chatDatabase();
  try {
    const chats = db.prepare(`SELECT thread AS threadId, host AS hostId, cwd, project AS projectId
      FROM task_chats WHERE task=? ORDER BY rowid DESC`).all(taskId);
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='bindings'").get()) {
      chats.push(...db.prepare("SELECT thread AS threadId, host AS hostId, cwd FROM bindings WHERE task=? ORDER BY rowid DESC").all(taskId));
    }
    if (task.threadId) chats.push({threadId:task.threadId, hostId:task.hostId, cwd:task.cwd || ""});
    chats.push(...task.commentChats);
    const lineage = db.prepare(`SELECT thread AS threadId, host AS hostId, parent AS parentThreadId, title, cwd
      FROM task_chat_lineage WHERE task=? ORDER BY rowid`).all(taskId);
    const metadata = new Map(lineage.map(row => [JSON.stringify([row.hostId,row.threadId]), row]));
    chats.push(...lineage);
    const hidden = db.prepare("SELECT 1 FROM chat_subagents WHERE host=? AND thread=?");
    const seen = new Set();
    return {...workspaceOptions(taskId), chats:chats.filter(chat => {
      const key = JSON.stringify([chat.hostId, chat.threadId]);
      if (seen.has(key) || (!includeSubagents && hidden.get(chat.hostId,chat.threadId))) return false;
      seen.add(key);
      return true;
    }).map(chat => ({...metadata.get(JSON.stringify([chat.hostId, chat.threadId])), ...chat}))};
  } finally { db.close(); }
}

// Codex also sets forkedFromId on spawned agents. Only parentThreadId and
// the subAgent source distinguish them from regular user-created forks.
function isSubagent(thread) {
  return Boolean(thread.parentThreadId || thread.source?.subAgent || thread.source === "subAgent");
}

function hideSubagent(db,hostId,threadId) {
  db.prepare("INSERT OR IGNORE INTO chat_subagents(host,thread) VALUES (?,?)").run(hostId,threadId);
}

function rememberChatName(db,taskId,hostId,thread) {
  if (isSubagent(thread)) return hideSubagent(db,hostId,thread.id);
  const name = thread.name?.trim();
  const preview = thread.preview?.trim().slice(0,120);
  if (!name && !preview) return;
  db.prepare(`INSERT INTO task_chat_lineage (task,host,thread,parent,title,cwd)
    VALUES (?,?,?,?,?,?) ON CONFLICT(task,host,thread) DO UPDATE SET
    title=COALESCE(?,title,excluded.title), parent=COALESCE(excluded.parent,parent)`)
    .run(taskId,hostId,thread.id,thread.forkedFromId ?? null,name || preview,thread.cwd,name || null);
}

// Return linked names before the much slower search for unlinked forks.
export async function refreshChatNames(taskId) {
  const {chats} = taskChatOptions(taskId);
  await Promise.all([...new Set(chats.map(c=>c.hostId))].map(async hostId=>{
    const api=appServer(hostId);
    try {
      const linked=chats.filter(c=>c.hostId===hostId);
      for (let i=0;i<linked.length;i+=8) {
        const results=await Promise.allSettled(linked.slice(i,i+8).map(({threadId})=>
          api.request("thread/read",{threadId,includeTurns:false})));
        const db=chatDatabase();
        try {
          for (const result of results) {
            if (result.status==="fulfilled") rememberChatName(db,taskId,hostId,result.value.thread);
          }
        } finally {db.close();}
        if (results.every(r=>r.status==="rejected") && !api.child) break;
      }
    } finally {await api.close();}
  }));
  return taskChatOptions(taskId);
}

// Indexed thread/list rows may omit ancestry. thread/read returns the persisted
// fork source. It is immutable, so reuse each successful lookup on later refreshes.
const forkParents = new Map();

async function discoverHostForks(taskId, hostId, roots) {
  const api = appServer(hostId);
  const index = new Map();
  let unreadable = false;
  // Codex UUIDv7 IDs encode the creation millisecond in their first 48 bits.
  // Older threads cannot descend from these roots. Keep same-millisecond peers.
  const timestamp = id => /^[a-f0-9]{8}-[a-f0-9]{4}-7/i.test(id) ? id.slice(0,13).toLowerCase() : "";
  const earliest = roots.map(chat => timestamp(chat.threadId)).sort()[0];
  const candidates = new Map();
  try {
    for (const archived of [false, true]) {
      let cursor;
      do {
        const page = await api.request("thread/list", {
          archived, cursor, limit:100, modelProviders:[], useStateDbOnly:true, currentAccountOnly:true,
          sourceKinds:["cli","vscode","exec","appServer","unknown","subAgent","subAgentReview","subAgentCompact","subAgentThreadSpawn","subAgentOther"],
        });
        for (const thread of page.data) candidates.set(thread.id, thread);
        cursor = page.nextCursor;
      } while (cursor);
    }
    // Forks with no user turn may already have a rollout but still be hidden
    // from thread/list. Use only the filenames, then ask Codex for metadata.
    const rolloutIds = await hostCommand(hostId, ["sh", "-ec", `
      base="\${CODEX_HOME:-$HOME/.codex}"
      for dir in "$base/sessions" "$base/archived_sessions"; do
        if test -d "$dir"; then find "$dir" -type f -name 'rollout-*.jsonl'; fi
      done | sed -nE 's/.*-([[:xdigit:]]{8}-[[:xdigit:]]{4}-[[:xdigit:]]{4}-[[:xdigit:]]{4}-[[:xdigit:]]{12})[.]jsonl$/\\1/p'
    `], {maxBuffer:32 * 1024 * 1024});
    for (const id of [...rolloutIds.trim().split("\n"), ...roots.map(root => root.threadId)]) {
      if (id && !candidates.has(id)) candidates.set(id, {id});
    }
    const entries = [...candidates.values()].filter(thread => {
      const created = timestamp(thread.id);
      return !created || !earliest || created >= earliest;
    });
    for (let offset = 0; offset < entries.length; offset += 8) {
      await Promise.all(entries.slice(offset, offset + 8).map(async thread => {
        const key = JSON.stringify([hostId, thread.id]);
        const cached = forkParents.get(key);
        if (cached) {
          index.set(thread.id, cached);
          return;
        }
        try {
          const result = await api.request("thread/read", {threadId:thread.id, includeTurns:false});
          const {id, cwd, forkedFromId, preview} = result.thread;
          const row = {thread:{id, cwd, name:result.thread.name, preview:preview?.slice(0,120)},
            parent:forkedFromId, subagent:isSubagent(result.thread)};
          index.set(id, row);
          forkParents.set(key, row);
        } catch { unreadable = true; }
      }));
    }
  } finally { await api.close(); }

  const children = new Map();
  for (const {thread, parent} of index.values()) {
    if (!parent) continue;
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(thread.id);
  }
  const pending = new Set(roots.map(chat => chat.threadId));
  const db = chatDatabase();
  try {
    const save = db.prepare(`INSERT INTO task_chat_lineage (task, host, thread, parent, title, cwd)
      VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(task,host,thread) DO UPDATE
      SET parent=COALESCE(excluded.parent,parent), title=COALESCE(title,excluded.title), cwd=excluded.cwd`);
    for (const id of pending) {
      for (const child of children.get(id) ?? []) pending.add(child);
      const row = index.get(id);
      if (row?.subagent) {
        hideSubagent(db,hostId,id);
        continue;
      }
      if (row) save.run(taskId, hostId, id, row.parent ?? null, row.thread.name?.trim() || row.thread.preview?.slice(0,120) || null, row.thread.cwd);
    }
  } finally { db.close(); }
  return unreadable;
}

export async function linkedTaskChats(taskId) {
  const {hosts, chats} = taskChatOptions(taskId);
  const hostIds = [...new Set(chats.map(chat => chat.hostId))];
  const results = await Promise.allSettled(hostIds.map(hostId =>
    discoverHostForks(taskId, hostId, chats.filter(chat => chat.hostId === hostId))));
  const partialErrors = results.flatMap((result, i) => {
    const name = hosts.find(host => host.id === hostIds[i])?.name || hostIds[i];
    if (result.status === "rejected") return [`Could not refresh chats on ${name}. ${result.reason.message}`];
    return result.value ? [`Some chat records on ${name} could not be read.`] : [];
  });
  return {...taskChatOptions(taskId), partialErrors};
}

function sshArguments(hostId) {
  const host = connections().find(entry => entry.hostId === hostId);
  const ssh = host?.alias || host?.hostname;
  if (!/^[a-z0-9][a-z0-9._-]*$/i.test(ssh ?? "")) throw new Error("No configured SSH destination for this project.");
  const sockets=path.join(home,".codex","joan-board-ssh");
  mkdirSync(sockets,{mode:0o700,recursive:true});
  return ["-T","-o","ControlMaster=auto","-o","ControlPersist=90","-o","ControlPath="+sockets+"/%C","-o","BatchMode=yes","-o","ConnectTimeout=20",
    ...(host.sshPort ? ["-p",String(host.sshPort)] : []), ...(host.identity ? ["-i",host.identity] : []), "--",ssh];
}

export function appServer(hostId) {
  if (hostId === "local") {
    const bundled = "/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex";
    return new CodexAppServer({executable:existsSync(bundled) ? bundled : "codex"});
  }
  return new CodexAppServer({executable:"/usr/bin/ssh", daemonProxy:true, commandPrefix:[...sshArguments(hostId),
    'if test -x "$HOME/.codex/packages/standalone/current/bin/codex"; then c="$HOME/.codex/packages/standalone/current/bin/codex"; else c=codex; fi; exec "$c"']});
}

async function readProjects(api, hostId) {
  let cursor;
  const projects = [];
  do {
    const page = await api.request("project/list", {cursor, limit:100});
    for (const project of page.data) {
      for (const root of project.roots) {
        if (path.isAbsolute(root.path)) projects.push({id:project.id, name:project.name, cwd:path.normalize(root.path), primary:root === project.roots[0]});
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
  // Prefer a project's primary root over secondary links to the same checkout.
  const unique = new Map();
  for (const p of projects) {
    const key = path.resolve(p.cwd);
    if (!unique.has(key) || (p.primary && !unique.get(key).primary)) unique.set(key,p);
  }
  return [...unique.values()];
}

export async function chatProjects(hostId) {
  const api = appServer(hostId);
  try { return {projects:await readProjects(api, hostId)}; }
  finally { await api.close(); }
}

const execute = promisify(execFile);

async function hostCommand(hostId, args, options) {
  try {
    if (hostId === "local") return (await execute(args[0], args.slice(1), options)).stdout;
    // SSH passes the command through the remote shell. Quote every argument individually.
    const quoted = args.map(arg => "'" + arg.replaceAll("'", "'\"'\"'") + "'").join(" ");
    return (await execute("/usr/bin/ssh", [...sshArguments(hostId), quoted], options)).stdout;
  } catch (error) {
    throw new Error(error.stderr?.trim() || error.message, {cause:error});
  }
}

async function createChatWorktree(hostId, cwd) {
  const {devbox} = readSettings(path.join(stateDir,"settings.json"));
  const fast = devbox?.worktreeCheckout && devbox.hostname && cwd === devbox.checkout &&
    connections().some(h=>h.hostId===hostId && h.hostname===devbox.hostname);
  const stdout = await hostCommand(hostId, ["sh", "-ec", `
      worktree_id=$1
      check_result=$4
      cd "$2"
      revision=$(git rev-parse --verify HEAD)
      if [ -n "$3" ]; then
        source=$PWD
        cd "$3"
        if [ "$#" -gt 4 ]; then
          shift 4
          "$@" | grep -Fq -- "$check_result" || { echo "Alternate checkout is unavailable" >&2; exit 1; }
        fi
        git cat-file -e "$revision" 2>/dev/null || git fetch --no-tags "$source" "$revision" >&2
      fi
      root=$(git rev-parse --show-toplevel) && git rev-parse --verify HEAD >/dev/null || {
        echo "A new worktree needs a Git repository with a commit. Choose Existing project folder to continue here." >&2
        exit 1
      }
      prefix=$(git rev-parse --show-prefix)
      parent="\${CODEX_HOME:-$HOME/.codex}/worktrees/$worktree_id"
      mkdir -p "$parent"
      tree="$parent/\${root##*/}"
      git worktree add --quiet --detach "$tree" "$revision" >&2 || { rmdir "$parent"; exit 1; }
      printf '%s\\n' "$tree" "$tree/\${prefix%/}"
    `, "taskboard-worktree", randomUUID(), cwd, fast ? devbox.worktreeCheckout : "",
      fast ? devbox.checkoutReadyText ?? "" : "", ...(fast ? devbox.checkoutCheck ?? [] : [])],{maxBuffer:1048576});
  const [root, directory] = stdout.trimEnd().split("\n");
  return {root, source:fast ? devbox.worktreeCheckout : cwd, cwd:path.normalize(directory).replace(/\/$/, "")};
}

export async function taskChat({taskId, hostId, threadId, projectId, cwd, commentId, review=false, prompt, useWorktree = !review}, onTurn) {
  if (!hostId || (!threadId && !(projectId && cwd))) throw new Error("Select a host and project to start a chat.");
  if (threadId && (projectId || cwd)) throw new Error("Choose a saved chat or select a new workspace.");
  const task = loadTask(taskId, commentId);
  const api = appServer(hostId);
  let running = false;
  try {
    if (threadId) {
      const saved = taskChatOptions(taskId,{includeSubagents:true}).chats.find(chat => chat.threadId === threadId && chat.hostId === hostId);
      if (!saved) throw new Error("This chat is not linked to this task on the selected host.");
      const {thread} = await api.request("thread/read", {threadId});
      cwd=thread.cwd;
      const links=chatDatabase();
      const managed=links.prepare("SELECT 1 FROM report_threads WHERE thread=? AND task=? AND host=?").get(threadId,taskId,hostId);
      try { rememberChatName(links,taskId,hostId,thread); } finally { links.close(); }
      if (managed) await prepareContext(hostId,threadId,taskId,task,commentId);
      if (saved.cwd && thread.cwd !== saved.cwd) {
        const same = await api.request("command/exec", {command:["test", saved.cwd, "-ef", thread.cwd]});
        if (same.exitCode !== 0) throw new Error("The saved chat belongs to a different workspace.");
      }
    } else {
      const skillText = taskSkill();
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
      const source = cwd;
      const worktree = useWorktree ? await createChatWorktree(hostId, cwd) : null;
      try {
        const {thread} = await api.startThread({cwd:worktree?.cwd ?? cwd, projectId, ephemeral:false});
        threadId = thread.id;
        cwd = thread.cwd;
      } catch (error) {
        if (worktree) await hostCommand(hostId, ["git", "-C", worktree.source, "worktree", "remove", worktree.root]);
        throw error;
      }
      const folder = await prepareContext(hostId,threadId,taskId,task,commentId,skillText);
      const reference = task.title+" · [$manage-taskboard]("+folder+"/SKILL.md) · Read the skill and adjacent task.json before work.";
      if (!review && !prompt) await api.request("thread/inject_items", {threadId,items:[{type:"message",role:"user",
        content:[{type:"input_text",text:reference}]}]});
      const db = chatDatabase();
      try {
        db.prepare("INSERT INTO task_chats (task, host, cwd, thread, project) VALUES (?, ?, ?, ?, ?)")
          .run(taskId, hostId, cwd, threadId, projectId);
        rememberChatName(db,taskId,hostId,{id:threadId,cwd,name:task.title});
        db.prepare("INSERT OR REPLACE INTO selections VALUES (?,?,?)").run(taskId,hostId,source);
        db.prepare("INSERT INTO report_threads VALUES (?,?,?)").run(threadId,hostId,taskId);
      } finally { db.close(); }
      await api.request("thread/name/set",{threadId,name:task.title});
      if (!review && !prompt) await api.request("thread/unsubscribe",{threadId}).catch(()=>{});
      if (review || prompt) {
        const skill = review && readSettings(path.join(stateDir,"settings.json")).reviewSkill;
        const reviewAction = skill ? "Use $" + skill + " to review" : "Review";
        const text = review ? reviewAction + " the PR identified in this task. If the target is ambiguous, ask me. Do not switch branches or change existing files. "+(prompt||"") : prompt;
        const unsubscribe=api.subscribe(event=>{
          if (event.method==="turn/completed" && event.params.threadId===threadId) {
            unsubscribe();
            void api.request("thread/unsubscribe",{threadId}).catch(()=>{}).finally(()=>api.close());
            onTurn?.();
          }
        });
        await api.startTurn({threadId,input:[{type:"text",text:reference+"\n"+text}]});
        running=true;
        onTurn?.();
      }
    }
    const url = new URL("codex://threads/" + encodeURIComponent(threadId));
    url.searchParams.set("hostId",hostId);
    return {url:String(url),threadId,cwd};
  } finally { if (!running) await api.close(); }
}

const skillDir = new URL(existsSync(new URL("./native-skills/",import.meta.url)) ?
  "./native-skills/manage-taskboard/" : "../skills/manage-taskboard/", import.meta.url);

function taskSkill() {
  const base = readFileSync(new URL("SKILL.md",skillDir),"utf8");
  const {additionalSkill} = readSettings(path.join(stateDir,"settings.json"));
  if (!additionalSkill) return base;
  if (typeof additionalSkill !== "string" || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(additionalSkill)) {
    throw new Error("Set additionalSkill to an installed skill name.");
  }
  const extra = readFileSync(path.join(codexHome,"skills",additionalSkill,"SKILL.md"),"utf8");
  return base.trimEnd()+"\n\n"+extra.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/,"").trimStart();
}

async function prepareContext(hostId,threadId,taskId,task,commentId,skillText=taskSkill()) {
  const files = {
    "SKILL.md":skillText,
    "task.json":JSON.stringify({taskId,title:task.title,description:task.description,status:task.status,comments:task.comments,commentId}),
  };
  const script = `
from pathlib import Path
import sys,json,os
os.umask(0o077)
folder=Path.home()/".codex"/"joan-task-context"/sys.argv[1]
folder.mkdir(parents=True,exist_ok=True)
for name,value in json.load(sys.stdin).items():
    temp=folder/(name+".tmp")
    temp.write_text(value)
    temp.replace(folder/name)
`;
  const args=["python3","-c",script,threadId];
  const cmd=hostId==="local"?args:["/usr/bin/ssh",...sshArguments(hostId),args.map(a=>"'"+a.replaceAll("'","'\"'\"'")+"'").join(" ")];
  const request=execute(cmd[0],cmd.slice(1),{timeout:30000});
  request.child.stdin.on("error",()=>{});
  request.child.stdin.end(JSON.stringify(files));
  await request;
  return "~/.codex/joan-task-context/"+threadId;
}

const busyHosts = new Set();
const lastSync = new Map();
const statuses = new Map([["in progress","in_progress"],["review","in_review"],["blocked","blocked"],["done","done"]]);

function applyTurn(database, row, turn) {
  const links=chatDatabase();
  try {
    links.exec("BEGIN IMMEDIATE");
    if (links.prepare("SELECT 1 FROM processed_turns WHERE thread=? AND turn=?").get(row.thread,turn.id)) return;
    const task=database.getTask(row.task);
    if (!task || task.archivedAt) return;
    const actor={type:"agent",id:"codex-"+turn.id,name:"Codex",avatarUrl:null};
    const final=turn.items.findLast(item=>item.type==="agentMessage" && item.phase!=="commentary");
    const report=turn.status==="completed" && final?.text?.match(/^\*\*Task update\s*·\s*(In Progress|Review|Blocked|Done)\*\*\s*\n([\s\S]+)/im);
    const status=report ? statuses.get(report[1].toLowerCase()) :
      (turn.status==="inProgress" && ["todo","backlog"].includes(task.status) ? "in_progress" : task.status);
    if (status!==task.status && !["done","canceled"].includes(task.status))
      database.moveTask(row.task,task.version,status,undefined,undefined,undefined,actor);
    if (report && report[2].trim() && !database.database.prepare("SELECT 1 FROM comments WHERE task_id=? AND author_id=?").get(row.task,actor.id)) {
      const threadBinding={threadId:row.thread,codexHostId:row.host,codexProjectId:row.project,
        codexProjectKind:row.host==="local"?"local":"remote",workspacePath:row.cwd};
      database.createComment(row.task,{body:report[2].trim(),threadBinding,actor});
    }
    if (report)
      links.prepare("INSERT INTO processed_turns VALUES (?,?)").run(row.thread,turn.id);
    links.exec("COMMIT");
  } finally { links.close(); }
}

export async function collectReports(database, force=false) {
  const db=chatDatabase();
  const rows=db.prepare(`SELECT c.* FROM report_threads r JOIN task_chats c
    ON r.thread=c.thread AND r.host=c.host AND r.task=c.task`).all();
  db.close();
  await Promise.all([...new Set(rows.map(r=>r.host))].map(async host=>{
    if (busyHosts.has(host) || (!force && Date.now()-(lastSync.get(host)||0)<10000)) return;
    busyHosts.add(host); lastSync.set(host,Date.now());
    const api=appServer(host);
    try {
      const changes=[];
      for (const row of rows.filter(r=>r.host===host)) {
        if (!database.database.isOpen) return;
        const task=database.getTask(row.task);
        if (!task || task.archivedAt || ["done","canceled"].includes(task.status)) continue;
        try {
          const result=await api.request("thread/turns/list",{threadId:row.thread,sortDirection:"desc",limit:20});
          for (const turn of result.data) {
            if (turn.status==="inProgress" || turn.items.some(i=>i.type==="agentMessage" && i.text?.includes("Task update")))
              changes.push({row,turn});
          }
        } catch (error) {
          console.error("Cannot sync linked thread",row.thread,error.message);
          if (!api.child) break;
        }
      }
      if (!database.database.isOpen) return;
      changes.sort((a,b)=>(a.turn.completedAt??Infinity)-(b.turn.completedAt??Infinity));
      const seen=chatDatabase();
      try {
        const done=seen.prepare("SELECT 1 FROM processed_turns WHERE thread=? AND turn=?");
        for (const {row,turn} of changes) {
          if (!done.get(row.thread,turn.id)) applyTurn(database,row,turn);
        }
      } finally {seen.close();}
    } finally {busyHosts.delete(host);await api.close();}
  }));
}
