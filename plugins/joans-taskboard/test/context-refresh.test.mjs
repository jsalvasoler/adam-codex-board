import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

import { CodexAppServer } from "../../../server/codex-app-server.mjs";
import { TaskboardDatabase } from "../../../server/database.mjs";

test("managed chat context refresh is per chat and never starts a turn", {
  skip: process.platform === "win32",
}, async t => {
  const home=mkdtempSync(join(tmpdir(),"board-refresh-"));
  const old={...process.env};
  Object.assign(process.env,{HOME:home,CODEX_HOME:join(home,".codex"),
    TASKBOARD_STATE_DIR:home,TASKBOARD_DATABASE:join(home,"board.sqlite")});
  const board=new TaskboardDatabase(process.env.TASKBOARD_DATABASE);
  const links=new DatabaseSync(join(home,"chats.sqlite"));
  t.after(()=>{
    board.database.close();
    links.close();
    for (const k of ["HOME","CODEX_HOME","TASKBOARD_STATE_DIR","TASKBOARD_DATABASE"]) {
      if (old[k]==null) delete process.env[k]; else process.env[k]=old[k];
    }
    rmSync(home,{recursive:true,force:true});
  });
  const {taskChat,taskChatOptions,setChatOptions}=await import("../routing.mjs");
  const actor={type:"user",id:"tester",name:"Tester",avatarUrl:null};
  board.createProject({id:"project",name:"Test",workspacePath:home});
  const taskId=board.createTask({projectId:"project",title:"Sample plan",description:"Plan",
    priority:"none",labels:[],status:"todo",actor,assignee:actor,startDate:null,dueDate:null}).id;
  const comment=body=>board.createComment(taskId,{actor,body});
  const first=comment("Proposal: 24");
  const second=comment("Consider more data");
  let next=0, status="idle", head, locked=false, activeOnResume=false;
  const injected=[];
  t.mock.method(CodexAppServer.prototype,"request",async (method,p)=>{
    const thread={id:p.threadId,cwd:home,status:{type:status}};
    switch(method) {
      case "project/list": return {data:[{id:"project",roots:[{path:home}]}]};
      case "thread/start": return {thread:{...thread,id:"test-"+(++next)}};
      case "thread/turns/list": return {data:head?[head]:[]};
      case "thread/resume":
        if (locked) throw new Error("thread already has an active writer");
        if (activeOnResume) thread.status.type="active";
        return {thread};
      case "thread/read": return {thread};
      case "thread/name/set":
      case "thread/unsubscribe": return {};
      case "thread/inject_items":
        injected.push({id:p.threadId,text:p.items[0].content[0].text});
        return {};
      default: throw new Error("Unexpected request "+method);
    }
  });
  async function create(commentId) {
    const {threadId}=await taskChat({hostId:"local",taskId,projectId:"project",cwd:home,useWorktree:false,commentId});
    return {hostId:"local",taskId,threadId};
  }
  const file=chat=>join(home,".codex","joan-task-context",chat.threadId,"task.json");
  const read=chat=>JSON.parse(readFileSync(file(chat),"utf8"));
  const a=await create(first.id);
  const b=await create(second.id);
  const initial=read(a);
  assert.equal(initial.authorType,actor.type);
  assert.equal(initial.author,actor.name);
  assert.equal(initial.comments[0].authorType,actor.type);
  assert.equal(initial.comments[0].author,actor.name);
  await taskChat(a);
  assert.equal(injected.length,2);
  const decision=comment("Confirmed: 37 to cover all groups. Owner unknown.");
  await taskChat(a);
  await taskChat(a);
  assert.equal(injected.length,3);
  assert.equal(injected.at(-1).id,a.threadId);
  assert.ok(injected.at(-1).text.includes(read(a).revision));
  assert.ok(injected.at(-1).text.includes(decision.body));
  assert.notEqual(read(a).revision,initial.revision);
  assert.equal(read(a).commentId,first.id);
  assert.equal(read(b).commentId,second.id);
  assert.notEqual(read(b).revision,read(a).revision);
  await taskChat(b);
  assert.equal(read(b).commentId,second.id);

  // Before per-chat persistence the selection existed only on the destination.
  links.prepare("DELETE FROM chat_context WHERE thread=?").run(a.threadId);
  writeFileSync(file(a),JSON.stringify({taskId,commentId:first.id}));
  await taskChat(a);
  assert.equal(read(a).commentId,first.id);
  board.deleteComment(first.id,first.version);
  await taskChat(a);
  assert.equal(read(a).commentId,first.id);
  assert.equal(read(a).commentDeleted,true);
  assert.ok(!JSON.stringify(read(a)).includes(first.body));
  await assert.rejects(taskChat({...a,commentId:"not-in-task"}),/does not belong/);
  await setChatOptions({...a,commentId:decision.id,reportBack:true});
  assert.equal(read(a).reportBack,true);
  assert.ok(injected.at(-1).text.includes(read(a).revision));
  assert.equal(read(a).commentId,decision.id);
  await setChatOptions({...a,reportBack:false});
  assert.equal(read(a).commentId,decision.id);
  await taskChat({...a,commentId:null});
  await taskChat(a);
  assert.equal(read(a).commentId,null);
  assert.equal(taskChatOptions(taskId).chats.find(c=>c.threadId===b.threadId).commentId,second.id);

  const prior=read(b);
  const delivered=injected.length;
  board.database.prepare("UPDATE comments SET author_name='Second author' WHERE id=?").run(second.id);
  status="active";
  await taskChat(b);
  await assert.rejects(setChatOptions({...b,refreshContext:true}),/Wait for the current turn/);
  status="notLoaded";
  head={status:"interrupted",startedAt:1,completedAt:null};
  await taskChat(b);
  assert.deepEqual(read(b),prior);
  assert.equal(injected.length,delivered);

  head=undefined;
  activeOnResume=true;
  await taskChat(b);
  assert.deepEqual(read(b),prior);
  activeOnResume=false;
  locked=true;
  await taskChat(b);
  assert.notEqual(read(b).revision,prior.revision);
  assert.equal(read(b).comments.find(c=>c.id===second.id).author,"Second author");
  assert.equal(injected.length,delivered);
  locked=false;
  await setChatOptions({...b,refreshContext:true});
  await taskChat(b);
  assert.equal(injected.length,delivered+1);
  assert.ok(injected.at(-1).text.includes(read(b).revision));
});
