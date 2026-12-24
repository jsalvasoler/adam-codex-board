import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { changeManualLink, linkedPulls, parsePull, preparePulls, refreshMetadata, syncThreadPulls } from "../plugins/joans-taskboard/pull-requests.mjs";
import { buildTaskContext, buildTaskReference } from "../plugins/joans-taskboard/task-context.mjs";

const url = "https://github.com/example/sample/pull/42";
const other = "https://github.com/example/other/pull/42";
const chat = {hostId:"local",threadId:"first",title:"Investigate"};
const fork = {...chat,threadId:"fork",parentThreadId:"first"};
const item = url => ({attachmentType:"pull_request",payload:{url}});
function fixture(t) {
  const dir=mkdtempSync(join(tmpdir(),"board-links-"));
  const db=new DatabaseSync(join(dir,"chats.sqlite"));
  t.after(()=>{db.close();rmSync(dir,{recursive:true,force:true});});
  preparePulls(db);
  return {
    db,dir,
    read:(task="one",chats=[chat,fork])=>linkedPulls(db,dir,task,chats),
    sync:(source,request)=>syncThreadPulls(db,{request},source.hostId,source.threadId),
  };
}

test("only explicit GitHub PR URLs are accepted and query data is discarded",()=>{
  assert.equal(parsePull(" https://github.com/Example/Sample/pull/42/files?q=x#comments ").url,url);
  for (const invalid of ["see "+url,url+"x",url.replace("github.com","github.com.invalid"),
    url.replace("example/sample","example/.."),url.replace("pull","issues"),url.replace("https","http"),"javascript:alert(1)"])
    assert.equal(parsePull(invalid),undefined);
});

test("complete native snapshots reconcile removals, failed pages preserve the cache",async t=>{
  const {sync,read}=fixture(t);
  await sync(chat,async (method,{threadId,cursor})=>{
    assert.equal(method,"thread/attachment/list");
    assert.equal(threadId,chat.threadId);
    return cursor ? {data:[item(other)]} : {data:[item(url),item(url),{...item(other),attachmentType:"worktree"}],nextCursor:"next"};
  });
  assert.deepEqual(read().map(p=>p.url),[url,other]);
  assert.equal(read("one",[{...chat,hostId:"other"}]).length,0);
  assert.equal(await sync(chat,async (_,params)=>{
    if (params.cursor) throw Error("offline");
    return {data:[],nextCursor:"second"};
  }),false);
  assert.equal(read().length,2);
  await sync(chat,async()=>({data:[]}));
  assert.deepEqual(read(),[]);
});

test("forks, manual links and review imports are independent sources on each task",async t=>{
  const {sync,read,db,dir}=fixture(t);
  const review = new DatabaseSync(join(dir,"github-reviews.sqlite"));
  t.after(()=>review.close());
  const state=JSON.stringify({records:{pr:{url,taskId:"one",title:"Fix",status:"Ready"}}});
  review.exec("CREATE TABLE config(id INTEGER PRIMARY KEY, value TEXT)");
  review.prepare("INSERT INTO config VALUES(1,?)").run(state);
  for (const source of [chat,fork]) await sync(source,async()=>({data:[item(url)]}));
  for (const task of ["one","one","two"]) changeManualLink(db,task,"attach",url+"#discussion");
  const [pr]=read();
  assert.equal(read().length,1);
  assert.deepEqual(pr.threads.map(t=>t.threadId),["first","fork"]);
  assert.ok(pr.review && pr.manual);
  assert.equal(pr.state,"Open");
  changeManualLink(db,"one","detach",url);
  assert.equal(read()[0].manual,false);
  assert.equal(read("two",[])[0].manual,true);
  assert.equal(read("two",[])[0].review,false);
  assert.equal(read("one",[])[0].title,"Fix");
  assert.equal(review.prepare("SELECT value FROM config").get().value,state);
});

test("failed metadata refresh keeps the last title and never drops a manual link",async t=>{
  const {db,read}=fixture(t);
  changeManualLink(db,"one","attach",url);
  changeManualLink(db,"one","attach",other);
  let count=0;
  const fetch=async pr=>{count++;if(pr.url===other)throw Error("denied");return {title:"Title",state:"Merged"};};
  await refreshMetadata(db,read(),false,fetch);
  await refreshMetadata(db,read(),false,fetch);
  assert.equal(count,2);
  await refreshMetadata(db,read(),true,async()=>{throw Error("offline");});
  const rows=read();
  assert.ok(rows.every(r=>r.failed));
  assert.equal(rows.find(r=>r.url===url).title,"Title");
  changeManualLink(db,"one","detach",url);
  assert.deepEqual(read().map(p=>p.url),[other]);
});

test("confirmed PRs change the task snapshot and remain background context",()=>{
  const base=buildTaskContext("card",{});
  const updated=buildTaskContext("card",{pullRequests:[{url}]});
  assert.notEqual(updated.revision,base.revision);
  assert.ok(buildTaskReference("folder",updated).includes(url));
  assert.equal(updated.reportBack,false);
});
