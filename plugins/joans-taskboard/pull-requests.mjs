import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { DatabaseSync } from "node:sqlite";
import { existsSync } from "node:fs";
import { join } from "node:path";

const execute = promisify(execFile);

// Use only explicit links. Never forward a supplied URL or query string to gh.
export function parsePull(value) {
  if (typeof value !== "string") return;
  const match = /^https:\/\/github\.com\/([a-z0-9-]+\/[a-z0-9_.-]+)\/pull\/([1-9]\d*)(?:\/(?:files|commits|checks)?)?(?:[?#]\S*)?$/i.exec(value.trim());
  if (!match || !Number.isSafeInteger(Number(match[2])) || /\/(?:\.|\.\.)$/.test(match[1])) return;
  const repo = match[1].toLowerCase();
  return {repo, number:Number(match[2]), url:`https://github.com/${repo}/pull/${match[2]}`};
}

export function preparePulls(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS manual_pulls (
      task TEXT, url TEXT, PRIMARY KEY(task,url));
    CREATE TABLE IF NOT EXISTS thread_pulls (
      host TEXT, thread TEXT, urls TEXT, PRIMARY KEY(host,thread));
    CREATE TABLE IF NOT EXISTS pull_metadata (
      url TEXT PRIMARY KEY, title TEXT, state TEXT, checked INTEGER, failed INTEGER)`);
}

// Notifications are connection-local. Replace a snapshot only after all pages succeed.
export async function syncThreadPulls(db, api, host, thread) {
  const urls = new Set(), cursors = new Set();
  let cursor;
  try {
    do {
      if (cursors.has(cursor)) return false;
      cursors.add(cursor);
      const page = await api.request("thread/attachment/list", {threadId:thread, cursor, limit:100});
      for (const item of page.data) {
        if (item.attachmentType !== "pull_request") continue;
        const pr = parsePull(item.payload?.url);
        if (pr) urls.add(pr.url);
      }
      cursor = page.nextCursor;
    } while (cursor);
  } catch { return false; } // Offline or an older host. Keep the last complete snapshot.
  db.prepare(`INSERT INTO thread_pulls VALUES (?,?,?) ON CONFLICT(host,thread)
    DO UPDATE SET urls=excluded.urls WHERE urls<>excluded.urls`).run(host,thread,JSON.stringify([...urls]));
  return true;
}

function reviews(dir, task) {
  const file = join(dir,"github-reviews.sqlite");
  if (!existsSync(file)) return [];
  const db = new DatabaseSync(file,{readOnly:true});
  try {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='config'").get()) return [];
    const state = JSON.parse(db.prepare("SELECT value FROM config WHERE id=1").get()?.value ?? "{}");
    return Object.values(state.records ?? {}).filter(r => r.taskId === task && !r.dismissed);
  } finally { db.close(); }
}

export function linkedPulls(db, dir, task, chats) {
  const links = new Map();
  function add(url) {
    const pr = parsePull(url);
    if (!pr) return;
    if (!links.has(pr.url)) links.set(pr.url,{...pr, threads:[], manual:false, review:false});
    return links.get(pr.url);
  }
  for (const row of reviews(dir,task)) {
    const pr = add(row.url);
    if (pr) Object.assign(pr,{review:true, title:row.title,
      state:["Draft","Merged","Closed"].includes(row.status) ? row.status : "Open"});
  }
  for (const {url} of db.prepare("SELECT url FROM manual_pulls WHERE task=?").all(task)) add(url).manual=true;
  const read = db.prepare("SELECT urls FROM thread_pulls WHERE host=? AND thread=?");
  for (const {hostId,threadId,title} of chats) {
    const row = read.get(hostId,threadId);
    if (row) for (const url of JSON.parse(row.urls)) add(url)?.threads.push({hostId,threadId,title});
  }
  const metadata = db.prepare("SELECT title,state,checked,failed FROM pull_metadata WHERE url=?");
  for (const pr of links.values()) {
    if (!pr.review) Object.assign(pr,metadata.get(pr.url));
  }
  return [...links.values()];
}

export function changeManualLink(db,task,action,url) {
  const pr = parsePull(url);
  if (!pr) throw new Error("Enter a GitHub pull request URL such as https://github.com/owner/repo/pull/42.");
  if (action === "attach") db.prepare("INSERT OR IGNORE INTO manual_pulls VALUES (?,?)").run(task,pr.url);
  else if (action === "detach") db.prepare("DELETE FROM manual_pulls WHERE task=? AND url=?").run(task,pr.url);
}

async function fetchMetadata({repo,number}) {
  const {stdout} = await execute("gh",["api","--hostname","github.com",`repos/${repo}/pulls/${number}`,
    "--jq","{title,state,draft,merged}"],{timeout:8000,env:{...process.env,GH_PROMPT_DISABLED:"1",
      PATH:(process.env.PATH || "")+":/opt/homebrew/bin:/usr/local/bin"}});
  const result = JSON.parse(stdout);
  if (!result.title || !["open","closed"].includes(result.state)) throw new Error("Missing pull request details.");
  return {title:result.title,state:result.merged ? "Merged" : result.state==="closed" ? "Closed" : result.draft ? "Draft" : "Open"};
}

const pending = new Map();
export async function refreshMetadata(db,links,force=false,fetch=fetchMetadata) {
  const due = links.filter(pr => !pr.review && (force || !pr.checked || Date.now()-pr.checked > (pr.failed ? 60_000 : 300_000)));
  // Bound concurrent CLI processes and total wait per panel refresh.
  for (let i=0;i<Math.min(12,due.length);i+=3) {
    await Promise.all(due.slice(i,i+3).map(async pr=>{
      if (!pending.has(pr.url)) pending.set(pr.url,fetch(pr).catch(()=>null).finally(()=>pending.delete(pr.url)));
      const info = await pending.get(pr.url);
      db.prepare(`INSERT INTO pull_metadata VALUES (?,?,?,?,?) ON CONFLICT(url) DO UPDATE SET
        title=COALESCE(excluded.title,title),state=COALESCE(excluded.state,state),
        checked=excluded.checked,failed=excluded.failed`).run(pr.url,info?.title??null,info?.state??null,Date.now(),Number(!info));
    }));
  }
}
