import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { mkdirSync } from "node:fs";
import { DEFAULT_PROJECT_ID } from "../../shared/domain.mjs";
import { fetchReviews } from "./github-reviews.mjs";

const actor={type:"user",id:"github-review-sync",name:"GitHub reviews",avatarUrl:null};
const defaults=()=>({repos:[],minutes:15,enabled:false,autoDone:false,records:{}});
const digest=value=>createHash("sha256").update(JSON.stringify(value)).digest("hex");
const closed=row=>["Merged","Closed"].includes(row.status);
const inScope=(state,row)=>!state.repos.length || state.repos.includes(row.repo.toLowerCase());

function urlIndex(db) {
  const index=new Map();
  for (const card of db.prepare("SELECT id,identifier,project_id AS projectId,title,description,archived_at FROM tasks WHERE external_source IS NULL").all()) {
    const urls=new Set(Array.from((card.title+"\n"+card.description).matchAll(/https?:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)\b/gi),
      m=>m[1].toLowerCase()+"#"+m[2]));
    for (const url of urls) {
      if (!index.has(url)) index.set(url,[]);
      index.get(url).push({id:card.id,identifier:card.identifier,projectId:card.projectId,title:card.title,archived:!!card.archived_at,multiple:urls.size>1});
    }
  }
  return index;
}

// Commit the identity of each importer-owned card alongside the card itself.
// If the separate sync config fails to commit, recover ownership by immutable
// review ID and account. A URL match alone can never grant ownership.
const receiptKey=(login,key)=>digest([login,key]);
function plan(board,state,rows) {
  const receipts=board.database.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='review_imports'").get()
    ? board.database.prepare("SELECT task, status FROM review_imports WHERE identity=?") : null;
  const index=urlIndex(board.database);
  return rows.flatMap(row=>{
    const old=state.records[row.key];
    if (old?.dismissed || (old && old.updated>row.updated) || (!old && !row.requested)) return [];
    if (old?.pending && !row.requested) return [{row,action:"expire",matches:[]}];
    const receipt=receipts?.get(receiptKey(state.login,row.key));
    const owner=old?.taskId || receipt?.task;
    const card=owner && board.getTask(owner);
    if (owner && (!card || card.archivedAt)) return [{row,action:"dismiss",matches:[]}];
    const matches=card?[]:index.get(row.repo.toLowerCase()+"#"+row.number)??[];
    const ambiguous=matches.length>1 || matches[0]?.multiple;
    let action=card?"track":ambiguous?"choose":matches[0]?.archived?"dismiss":matches.length?"link":"create";
    const managedStatus=receipt && receipt.task===owner && (!old?.taskId || old.managed)
      ? receipt.status : old?.managed;
    let managed=Boolean(managedStatus && card && card.status===managedStatus);
    if (managed && board.database.prepare(`SELECT 1 FROM task_activities a,json_each(a.changes) c
      WHERE a.task_id=? AND a.actor_id!=? AND json_extract(c.value,'$.field')='status' LIMIT 1`).get(card.id,actor.id))
      managed=false;
    const fresh=row.requested && (!old?.requested || (row.event && row.event!==old.event));
    if (managed && !card.recurrence) {
      if (closed(row) && state.autoDone && card.status!=="done") action="complete";
      else if (row.status==="Ready" && (card.status==="backlog" || (fresh && card.status==="done"))) action="promote";
    }
    return [{row,action,matches,managed:managed ? managedStatus : null,fresh:Boolean(fresh),taskId:card?.id,version:card?.version,identifier:card?.identifier}];
  });
}

function apply(board,state,items,choices) {
  for (const item of items) {
    const {row,action,matches,fresh}=item;
    if (action==="expire") {delete state.records[row.key];continue;}
    const old=state.records[row.key];
    const choice=choices?.[row.key];
    const record={...row,taskId:item.taskId,managed:item.managed,
      unread:fresh || Boolean(old?.unread),event:row.event || old?.event};
    if (choice==="dismiss" || action==="dismiss") {
      record.dismissed=true;
      record.unread=false;
    } else if (action==="choose" || action==="link") {
      const match=choice ? matches.find(m=>m.id===choice) : action==="link"?matches[0]:null;
      if (match && !match.archived) record.taskId=match.id;
      else record.pending=true;
    } else if (action==="create") {
      const status=row.status==="Draft"?"backlog":"todo";
      const task=board.createTask({projectId:DEFAULT_PROJECT_ID,title:("Review "+row.repo+"#"+row.number+" · "+row.title).slice(0,240),
        description:row.url+"\n\nReview requested from @"+state.login+" on a pull request by @"+row.author+".",
        priority:"none",labels:[],status,actor,assignee:{type:"user",id:"local-user",name:state.login,avatarUrl:null},startDate:null,dueDate:null});
      record.taskId=task.id;
      record.managed=status;
    } else if (action==="promote" || action==="complete") {
      record.managed=action==="complete"?"done":"todo";
      board.updateTask(item.taskId,item.version,{status:record.managed},undefined,undefined,actor);
    }
    if (record.managed && ["create","promote","complete"].includes(action) && !record.dismissed) {
      board.database.prepare("INSERT OR REPLACE INTO review_imports(identity,task,status) VALUES(?,?,?)")
        .run(receiptKey(state.login,row.key),record.taskId,record.managed);
    }
    if (!row.requested) record.unread=false;
    state.records[row.key]=record;
  }
}

function view(board,state) {
  const {records,...config}=state;
  const rows=Object.values(records).filter(row=>inScope(state,row) && !row.dismissed).map(row=>{
    const card=row.taskId && board.database.prepare("SELECT identifier,project_id AS projectId FROM tasks WHERE id=? AND archived_at IS NULL").get(row.taskId);
    return {...row,card,unread:row.unread && Boolean(card || row.pending)};
  }).sort((a,b)=>Number(b.unread)-Number(a.unread) || b.updated.localeCompare(a.updated));
  return {...config,rows};
}

// A separate SQLite writer lock serializes the dashboard and the scheduled job
// without locking the task database during network calls.
export async function reviewSync(board,dir,input,{fetch=fetchReviews,schedule}={}) {
  mkdirSync(dir,{recursive:true,mode:0o700});
  const db=new DatabaseSync(join(dir,"github-reviews.sqlite"));
  try {
    db.exec("PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS config(id INTEGER PRIMARY KEY, value TEXT)");
    const write=input.action!=="status";
    if (write) db.exec("BEGIN IMMEDIATE");
    const state=JSON.parse(db.prepare("SELECT value FROM config WHERE id=1").get()?.value??"null")??defaults();
    const save=()=>{
      db.prepare("INSERT OR REPLACE INTO config VALUES(1,?)").run(JSON.stringify(state));
      db.exec("COMMIT");
    };
    if (!write) return view(board,state);
    if (input.action==="ack") {
      const row=state.records[input.key];
      if (row && row.event===input.event) row.unread=false;
    } else if (input.action==="schedule") {
      if (input.enabled && !state.login) throw new Error("Preview and apply the first sync before enabling background checks.");
      await schedule(input.enabled,input.minutes);
      state.minutes=input.minutes;
      state.enabled=input.enabled;
    } else {
      const preview=input.action==="preview",confirm=input.action==="apply";
      if (input.action==="tick" && (!state.enabled || Date.now()-state.attempt<(state.minutes*60-5)*1000)) return;
      if (!preview && !confirm && !state.login) throw new Error("Preview the first sync.");
      const repos=(preview||confirm)?[...new Set(input.repos.map(r=>r.toLowerCase()))].sort():state.repos;
      const autoDone=(preview||confirm)?input.autoDone:state.autoDone;
      let page;
      try {page=await fetch({...state,repos});}
      catch (error) {
        if (!preview && !confirm) {
          state.error=error.message;
          state.attempt=Date.now();
          save();
        }
        throw error;
      }
      if (typeof board==="function") board=board();
      const warning=page.unavailable?.length
        ? `Could not access ${page.unavailable.length} known pull request(s). Their saved state is unchanged.` : null;
      if (!preview) board.database.exec("BEGIN IMMEDIATE");
      try {
        const items=plan(board,{...state,login:page.login,repos,autoDone},page.rows.sort((a,b)=>a.key.localeCompare(b.key)));
        const token=digest([page.login,repos,autoDone,items,page.unavailable ?? []]);
        if (preview) return {...view(board,state),warning,preview:{login:page.login,items,token}};
        if (confirm && input.token!==token) throw new Error("Review requests or cards changed. Preview again.");
        Object.assign(state,{login:page.login,repos,autoDone,warning});
        board.database.exec("CREATE TABLE IF NOT EXISTS review_imports(identity TEXT PRIMARY KEY, task TEXT NOT NULL, status TEXT NOT NULL)");
        apply(board,state,items,confirm?input.choices:{});
        board.database.exec("COMMIT");
      } finally {
        if (!preview && board.database.isTransaction) board.database.exec("ROLLBACK");
      }
      state.attempt=state.success=Date.now();
      state.error=null;
    }
    save();
    return view(board,state);
  } catch (error) {
    if (error.errcode===5) throw new Error("Another review sync is running. Try again shortly.");
    throw error;
  } finally {db.close();}
}
