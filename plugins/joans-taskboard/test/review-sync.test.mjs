import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TaskboardDatabase } from "../../../server/database.mjs";
import { parseReview, fetchReviews } from "../github-reviews.mjs";
import { reviewSync } from "../review-sync.mjs";

const user={type:"user",id:"local-user",name:"Test",avatarUrl:null};
const who={requestedReviewer:{login:"viewer"}};
const raw=n=>({id:"pr"+n,number:n,repository:{id:"repo",nameWithOwner:"a/b"},title:"Change "+n,
  url:"https://github.com/a/b/pull/"+n,state:"OPEN",updatedAt:"2026-01-01",isDraft:n===1,
  reviewRequests:{pageInfo:{},nodes:[who]},timelineItems:{nodes:[{...who,id:"event",__typename:"ReviewRequestedEvent"}]},reviews:{nodes:[]}});
const row=n=>parseReview(raw(n),"viewer");
const config={repos:[],autoDone:false};
function fixture(t) {
  const dir=mkdtempSync(join(tmpdir(),"review-sync-"));
  const board=new TaskboardDatabase(join(dir,"tasks.sqlite"));
  t.after(()=>{board.database.close();rmSync(dir,{recursive:true,force:true});});
  const run=(action,rows=[],options={},fetch=async()=>({rows,login:"viewer"}))=>
    reviewSync(board,dir,{...config,action,...options},{fetch,schedule:async()=>{}});
  async function apply(rows,options={}) {
    const {preview}=await run("preview",rows,options);
    return run("apply",rows,{...options,token:preview.token});
  }
  const create=url=>board.createTask({projectId:"local",title:"Manual",description:url,status:"in_progress",
    priority:"none",labels:[],actor:user,assignee:user,startDate:null,dueDate:null});
  return {board,run,apply,create,tasks:()=>board.listTasks({})};
}

test("preview, canonical URL matching, ambiguous selection, dismissal and idempotent imports",async t=>{
  const {create,run,apply,tasks}=fixture(t);
  const existing=create("See [request](https://github.com/A/B/pull/30/files?diff=split)");
  const match=create(row(3).url);
  create(row(3).url);
  const rows=[1,2,3,4,30].map(row);
  const {preview}=await run("preview",rows);
  assert.deepEqual(preview.items.sort((a,b)=>a.row.number-b.row.number).map(i=>i.action),["create","create","choose","create","link"]);
  assert.equal(tasks().length,3);
  await assert.rejects(run("apply",rows.slice(1),{token:preview.token}),/Preview again/);
  const first=await apply(rows,{choices:{"repo#3":match.id,"repo#4":"dismiss"}});
  assert.equal(first.rows.find(r=>r.number===30).taskId,existing.id);
  assert.equal(first.rows.find(r=>r.number===3).taskId,match.id);
  await run("sync",rows);
  assert.deepEqual(tasks().map(t=>t.status).sort(),["backlog","in_progress","in_progress","in_progress","todo"]);
  assert.ok(tasks().every(t=>t.version===1));
});

test("lifecycle respects manual decisions, missing rows, stale events and per-request acknowledgements",async t=>{
  const {board,apply,run,tasks}=fixture(t);
  const [a,b]=[row(1),row(2)];
  const first=await apply([a,b],{autoDone:true});
  const card=n=>board.getTask(first.rows.find(r=>r.number===n).taskId);
  board.updateTask(card(2).id,card(2).version,{status:"in_progress"},undefined,undefined,user);
  await run("ack",[],{key:a.key,event:a.event});
  a.status="Ready";a.updated="2026-02-01";
  b.status="Merged";b.requested=false;
  await run("sync",[a,b]);
  assert.equal(card(1).status,"todo");
  assert.equal(card(2).status,"in_progress");
  await run("sync",[]);
  assert.equal(card(1).status,"todo");
  await run("sync",[{...a,requested:false,status:"Reviewed"}]);
  a.event="again";a.updated="2026-03-01";
  const check=async(action,rows,opts)=>(await run(action,rows,opts)).rows.find(r=>r.number===1);
  assert.equal((await check("sync",[a])).unread,true);
  assert.equal((await check("ack",[],{key:a.key,event:"event"})).unread,true);
  await check("ack",[],{key:a.key,event:"again"});
  assert.equal((await check("sync",[a])).unread,false);
  await run("sync",[{...a,requested:false,status:"Closed",updated:"2026-04-01"}]);
  await run("sync",[a]);
  assert.equal(card(1).status,"done");
  assert.equal(tasks().length,2);
});

test("pagination, team filtering, known PR lookup, removal vs submission and incomplete fetch",async()=>{
  const pr={...raw(3),reviewRequests:{nodes:[],pageInfo:{}},timelineItems:{nodes:[{...who,createdAt:"2026-02-01",__typename:"ReviewRequestRemovedEvent"}]}};
  assert.equal(parseReview(pr,"viewer").status,"Request removed");
  pr.reviews.nodes=[{submittedAt:"2026-02-02"}];
  assert.equal(parseReview(pr,"viewer").status,"Reviewed");
  const viewer={login:"viewer"};
  const team={...raw(5),reviewRequests:{pageInfo:{},nodes:[{requestedReviewer:{}}]}};
  const page=await fetchReviews({repos:["a/b"],records:{tracked:row(3)}},async(q,v)=>{
    if (!v) return {viewer};
    if (v.ids) return {viewer,nodes:[pr]};
    return {viewer,search:{nodes:v.cursor?[raw(2)]:[team,raw(1)],pageInfo:{hasNextPage:!v.cursor,endCursor:"next"}}};
  });
  assert.deepEqual(page.rows.map(r=>r.status),["Draft","Ready","Reviewed"]);
  assert.throws(()=>parseReview({...pr,reviewRequests:{pageInfo:{hasNextPage:true},nodes:[]}},"viewer"));
  await assert.rejects(fetchReviews({repos:[],login:"other",records:{}},async()=>({viewer})),/account changed/);
});

test("no unattended first run, interval, pause, failure recovery and overlapping processes",async t=>{
  const {apply,run,tasks}=fixture(t);
  await assert.rejects(run("sync"),/Preview/);
  await apply([row(1)]);
  await run("schedule",[],{enabled:true,minutes:5});
  await run("tick",[row(2)]);
  assert.equal(tasks().length,1);
  let release;
  const wait=new Promise(resolve=>{release=resolve;});
  const running=run("sync",[],{},async()=>{await wait;throw new Error("offline");});
  await assert.rejects(run("sync"),/already|running/);
  release();
  await assert.rejects(running,/offline/);
  assert.equal((await run("status")).error,"offline");
  assert.equal(tasks()[0].status,"backlog");
  assert.equal((await run("sync",[row(1),row(2)])).error,null);
  await run("schedule",[],{enabled:false,minutes:5});
  await run("tick",[row(3)]);
  assert.equal(tasks().length,2);
});

test("completion defaults off, repeated events preserve human decisions and deferred matches expire",async t=>{
  const {create,apply,run,tasks,board}=fixture(t);
  const a=row(1), b=row(2), c=row(3);
  create(c.url);create(c.url);
  const initial=await apply([a,b,c]);
  assert.ok(initial.rows.find(r=>r.number===3).pending);
  const card=board.getTask(initial.rows.find(r=>r.number===1).taskId);
  const moved=board.updateTask(card.id,card.version,{status:"blocked"},undefined,undefined,user);
  board.updateTask(card.id,moved.version,{status:"backlog"},undefined,undefined,user);
  const next=await run("sync",[{...a,status:"Ready"},{...b,requested:false,status:"Merged"},
    {...c,requested:false,status:"Request removed"}]);
  assert.equal(next.rows.length,2);
  assert.equal(board.getTask(card.id).status,"backlog");
  assert.equal(board.getTask(next.rows.find(r=>r.number===2).taskId).status,"todo");
  assert.equal(tasks().length,4);
});
