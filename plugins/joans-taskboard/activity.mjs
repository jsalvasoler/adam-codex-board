import { syncThreadPulls } from "./pull-requests.mjs";
import { backgroundMarker } from "./task-context.mjs";

// A task link, an active turn and permission to publish are independent.
const busy = new Set();
const lastSync = new Map();
const owners = new Map();
const key = (host,thread) => JSON.stringify([host,thread]);
const statuses = new Map([["in progress","in_progress"],["review","in_review"],["blocked","blocked"],["done","done"]]);

export function observeTurnEvent(host,thread,event) {
  if (event.params?.threadId !== thread && event.method !== "app-server/terminated") return;
  const id = key(host,thread);
  if (event.method === "thread/status/changed") owners.set(id,event.params.status);
  if (["turn/completed","app-server/terminated"].includes(event.method)) owners.delete(id);
}

function asActivity(row) {
  // A stopped poller can leave a stale active flag in the persisted snapshot.
  const stale = ["working","input"].includes(row.state) && Date.now()-row.checked > 120_000;
  return {hostId:row.host,threadId:row.thread,title:row.title || row.thread.slice(0,8),
    managed:Boolean(row.managed),reportBack:Boolean(row.report_back),state:stale ? "unknown" : row.state,
    unread:Boolean(row.unread),turnId:row.result_turn ?? undefined,preview:row.preview ?? undefined};
}

export function readActivity(db) {
  const result = Object.create(null);
  for (const row of db.prepare(`SELECT a.*,l.title,r.thread AS managed FROM chat_activity a
    LEFT JOIN task_chat_lineage l USING(task,host,thread)
    LEFT JOIN report_threads r USING(task,host,thread)
    LEFT JOIN chat_subagents s USING(host,thread) WHERE s.thread IS NULL`).all()) {
    (result[row.task] ??= []).push(asActivity(row));
  }
  return result;
}

const latestMessage = turn => turn.items.findLast(i=>i.type==="agentMessage" && i.phase!=="commentary")?.text?.trim();
function reportPreference(turn) {
  // Ignore injected references, quoted examples, task content and assistant messages.
  let preference;
  for (const item of turn.items) {
    if (item.type!=="userMessage") continue;
    for (const part of item.content ?? []) {
      if (part.type!=="text" || part.text.startsWith(backgroundMarker)) continue;
      const text=part.text
        .replace(/^\[\$manage-taskboard\]\([^\n]*\/SKILL\.md\) · Read the skill\.[^\n]*\n/,"")
        .replace(/^.*\[\$manage-taskboard\].*Read the skill and adjacent task\.json before work\.\s*/,"").trim();
      if (/^(?:\/report cancel|cancel (?:the )?task report|do not (?:report|post) (?:back )?to the task)[.!]?$/i.test(text)) preference=false;
      else if (/^\/report(?:\s|$)/i.test(text) ||
        /^(?:please )?(?:post|publish|add|send) (?:this|that|these findings|the findings|(?:a |the )?(?:summary|report|results?)) (?:as a comment )?(?:to|on|in) (?:the |this )?(?:task|card|board)[.!]?$/i.test(text) ||
        /(?:^|[.,!]\s+|\band\s+)(?:please )?report back to (?:the |this )?(?:task|card|board)(?: when (?:finished|done|complete))?[.!]?$/i.test(text)) preference=true;
    }
  }
  return preference;
}

function applyTurn(database, db, row, turn, live) {
  const task=database.getTask(row.task);
  if (!task || task.archivedAt || ["done","canceled"].includes(task.status)) return;
  const actor={type:"agent",id:"codex-"+turn.id,name:"Codex",avatarUrl:null};
  const started=turn.startedAt ?? turn.completedAt;
  // Do not let a delayed assignment reverse a newer human decision.
  const newer = database.database.prepare(`SELECT 1 FROM task_activities a,json_each(a.changes) c
    WHERE a.task_id=? AND json_extract(c.value,'$.field')='status'
    AND (a.actor_type='user' OR a.actor_id NOT LIKE 'codex-%')
    AND unixepoch(a.created_at)>=? LIMIT 1`).get(row.task,started ?? 0);
  const preference = reportPreference(turn);
  if (preference!==undefined && (started ?? 0)*1000 >= row.preference_at) row.report_back=Number(preference);
  if (!live && ["interrupted","failed"].includes(turn.status)) row.report_back=0;
  const report = !live && row.report_back && turn.status==="completed" &&
    latestMessage(turn)?.match(/^\*\*Task update · (In Progress|Review|Blocked|Done)\*\*[ \t]*\r?\n([\s\S]+)/im);
  const status = report ? statuses.get(report[1].toLowerCase()) :
    (["todo","backlog"].includes(task.status) && (live || turn.status==="completed") ? "in_progress" : task.status);
  const time=turn.completedAt ?? started ?? 0;
  const previous=db.prepare("SELECT last_completed FROM task_report_times WHERE task=?").get(row.task);
  if (!newer && time >= (previous?.last_completed ?? 0) && status!==task.status)
    database.moveTask(row.task,task.version,status,undefined,undefined,undefined,actor);
  if (!report || !report[2].trim()) return;
  if (!database.database.prepare("SELECT 1 FROM comments WHERE task_id=? AND author_id=?").get(row.task,actor.id)) {
    const threadBinding={threadId:row.thread,codexHostId:row.host,codexProjectId:row.project,
      codexProjectKind:row.host==="local"?"local":"remote",workspacePath:row.cwd};
    database.createComment(row.task,{body:report[2].trim(),threadBinding,actor});
  }
  db.prepare("INSERT OR REPLACE INTO task_report_times VALUES (?,?)").run(row.task,Math.max(time,previous?.last_completed ?? 0));
  db.prepare("INSERT OR IGNORE INTO processed_turns VALUES (?,?)").run(row.thread,turn.id);
  row.report_back=0;
}

export function pendingTurn(turn) {
  // A separate local app-server reconstructs running turns as interrupted without an end time.
  return turn?.status==="inProgress" || (turn?.status==="interrupted" && turn.completedAt==null && turn.startedAt!=null);
}

async function newTurns(api,row) {
  const turns=[];
  let cursor;
  do {
    const page=await api.request("thread/turns/list",{threadId:row.thread,sortDirection:"desc",limit:20,cursor,deferImages:true});
    for (const turn of page.data) {
      if (turn.id===row.checkpoint) return turns;
      turns.push(turn);
    }
    cursor=page.nextCursor;
  } while (cursor && row.initialized);
  return turns;
}

async function inspect(api,row,{thread,readState},force) {
  const status=owners.get(key(row.host,row.thread)) ?? thread.status;
  const revision=readState?.revision ?? null;
  const waiting=status?.activeFlags?.some(flag=>["waitingOnApproval","waitingOnUserInput"].includes(flag));
  if (!force && row.initialized && row.updated===thread.updatedAt && row.read_revision===revision &&
      status?.type!=="active" && row.state==="idle" && Date.now()-row.checked<60000) return null;
  const turns=await newTurns(api,row);
  const head=turns[0];
  const running=pendingTurn(head) || status?.type==="active";
  const stale=head?.status==="interrupted" && running && status?.type!=="active" &&
    Date.now()/1000-thread.updatedAt>1800;
  let state=waiting ? "input" : stale ? "unknown" : running ? "working" :
    status?.type==="systemError" || head?.status==="failed" ? "failed" : "idle";
  if (!head && row.state==="failed" && row.unread && !running) state="failed";
  let question;
  if (head?.status==="completed" && row.initialized) {
    // Asynchronous questions may be absent from summary items.
    try {
      const items=await api.request("thread/items/list",{threadId:row.thread,turnId:head.id,limit:10,
        sortDirection:"desc",deferImages:true,deferOutput:{commandExecution:true,mcpToolCall:true}});
      question=items.data.find(({item})=>item?.questions?.length)?.item.questions[0]?.title;
      if (question) state="input";
    } catch { /* Older hosts expose only active flags. */ }
  }
  if (!head && row.async_question && !running) state="input";
  return {state,turns,readState,updated:thread.updatedAt,revision,question};
}

function storeSnapshot(database,db,row,result) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const args=[row.task,row.host,row.thread];
    const current=db.prepare("SELECT * FROM chat_activity WHERE task=? AND host=? AND thread=?").get(...args);
    if (!current || current.checkpoint!==row.checkpoint || current.checked!==row.checked || current.preference_at!==row.preference_at) return;
    const {turns,state,readState,revision,updated,question}=result;
    let {unread,preview,result_turn:turnId,checkpoint}=current;
    let asyncQuestion=current.async_question;
    for (const turn of turns.slice().reverse()) {
      const live=pendingTurn(turn);
      if (row.managed && (row.initialized || live)) applyTurn(database,db,row,turn,live);
      if (live) continue;
      checkpoint=turn.id;
      asyncQuestion=0;
      if (!row.initialized || !["completed","failed"].includes(turn.status)) continue;
      const message=latestMessage(turn);
      if (!message && turn.status!=="failed") continue;
      turnId=turn.id;
      unread=1;
      preview=(message || turn.error?.message || "Run failed").replace(/^\*\*Task update · [^\n]+\n/i,"").trimStart().slice(0,220);
    }
    if (question) { asyncQuestion=1; preview=question.slice(0,220); }
    if (readState && !readState.firstUnread && state!=="failed" && (turnId!==current.result_turn || current.read_revision!==revision)) unread=0;
    db.prepare(`UPDATE chat_activity SET checkpoint=?,initialized=1,state=?,unread=?,result_turn=?,preview=?,
      report_back=?,updated=?,read_revision=?,checked=?,async_question=? WHERE task=? AND host=? AND thread=?`)
      .run(checkpoint,state,Number(unread),turnId,preview,row.report_back,updated ?? null,revision,Date.now(),asyncQuestion,...args);
    db.exec("COMMIT");
  } finally { if (db.isTransaction) db.exec("ROLLBACK"); }
}

function trackedChats(database,db) {
  const links=db.prepare(`SELECT task,host,thread FROM task_chats UNION
    SELECT task,host,thread FROM task_chat_lineage`).all();
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='bindings'").get())
    links.push(...db.prepare("SELECT task,host,thread FROM bindings").all());
  links.push(...database.database.prepare(`SELECT id AS task,COALESCE(thread_codex_host_id,'local') AS host,
    thread_id AS thread FROM tasks WHERE thread_id IS NOT NULL UNION
    SELECT task_id,COALESCE(thread_codex_host_id,'local'),thread_id FROM comments WHERE thread_id IS NOT NULL`).all());
  const active=new Set(database.database.prepare("SELECT id FROM tasks WHERE archived_at IS NULL AND status NOT IN ('done','canceled')").all().map(t=>t.id));
  const add=db.prepare("INSERT OR IGNORE INTO chat_activity(task,host,thread) VALUES (?,?,?)");
  for (const {task,host,thread} of links) if (active.has(task)) add.run(task,host,thread);
  const rows=db.prepare(`SELECT a.*,c.cwd,c.project,r.thread AS managed FROM chat_activity a
    LEFT JOIN task_chats c USING(task,host,thread) LEFT JOIN report_threads r USING(task,host,thread)
    LEFT JOIN chat_subagents s USING(host,thread) WHERE s.thread IS NULL`).all();
  const clear=db.prepare("UPDATE chat_activity SET state='idle',unread=0 WHERE task=? AND host=? AND thread=?");
  return rows.filter(r=>{
    if (active.has(r.task)) return true;
    if (r.state!=="idle" || r.unread) clear.run(r.task,r.host,r.thread);
    return false;
  });
}

async function syncHost(database,db,api,rows,force) {
  const unknown=db.prepare("UPDATE chat_activity SET state='unknown' WHERE task=? AND host=? AND thread=?");
  for (let offset=0;offset<rows.length;offset+=50) {
    const group=rows.slice(offset,offset+50);
    const snapshots=new Map();
    if (group.length>1) {
      // Read status and receipts in batches. Threads omitted by the index use thread/read.
      try {
        const page=await api.request("thread/list",{includedThreadIds:group.map(r=>r.thread),
          limit:group.length,useStateDbOnly:true,currentAccountOnly:true,modelProviders:[]});
        for (const thread of page.data) snapshots.set(thread.id,{thread,readState:page.readStates?.[thread.id]});
      } catch (error) { if (!api.child) throw error; }
    }
    for (let i=0;i<group.length;i+=4) {
      if (!database.database.isOpen) return;
      let disconnected=false;
      await Promise.all(group.slice(i,i+4).map(async row=>{
        try {
          const snapshot=snapshots.get(row.thread) ?? await api.request("thread/read",{threadId:row.thread,includeTurns:false});
          const thread=snapshot.thread;
          if (thread.parentThreadId || thread.source?.subAgent || thread.source==="subAgent") {
            db.prepare("INSERT OR IGNORE INTO chat_subagents(host,thread) VALUES (?,?)").run(row.host,row.thread);
            return;
          }
          const result=await inspect(api,row,snapshot,force);
          if (result && database.database.isOpen) {
            storeSnapshot(database,db,row,result);
            await syncThreadPulls(db,api,row.host,row.thread).catch(()=>{});
          }
        } catch (error) {
          if (api.child===null) disconnected=true;
          unknown.run(row.task,row.host,row.thread);
          console.error("Cannot sync linked thread",row.thread,error.message);
        }
      }));
      if (disconnected) throw new Error("Chat host disconnected");
    }
  }
}

export async function collectActivity(database,force,openLinks,appServer) {
  const db=openLinks();
  try {
    const groups=Map.groupBy(trackedChats(database,db),r=>r.host);
    await Promise.all([...groups].map(async ([host,rows])=>{
      if (busy.has(host) || (!force && Date.now()-(lastSync.get(host)||0)<7500)) return;
      busy.add(host);
      lastSync.set(host,Date.now());
      let api;
      try {
        api=appServer(host);
        await syncHost(database,db,api,rows,force);
      } catch(error) {
        db.prepare("UPDATE chat_activity SET state='unknown' WHERE host=?").run(host);
        console.error("Cannot sync host",host,error.message);
      } finally {busy.delete(host);await api?.close();}
    }));
  } finally {db.close();}
}
