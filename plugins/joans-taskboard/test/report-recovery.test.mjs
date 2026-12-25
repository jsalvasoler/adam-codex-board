import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { TaskboardDatabase } from "../../../server/database.mjs";
import { CodexAppServer } from "../../../server/codex-app-server.mjs";

test("report boundaries, delivery receipts and authoritative membership",async t=>{
  const dir=mkdtempSync(join(tmpdir(),"board-delivery-"));
  const old={...process.env};
  Object.assign(process.env,{HOME:dir,CODEX_HOME:join(dir,".codex"),TASKBOARD_STATE_DIR:dir,TASKBOARD_DATABASE:join(dir,"board.sqlite")});
  const {collectReports,boardActivity,setChatOptions,taskChatOptions}=await import("../routing.mjs");
  const open=()=>new TaskboardDatabase(process.env.TASKBOARD_DATABASE,{sharedProcessAccess:true});
  let board=open();
  const links=new DatabaseSync(join(dir,"chats.sqlite"));
  t.after(()=>{
    board.database.close();
    links.close();
    for (const k of ["HOME","CODEX_HOME","TASKBOARD_STATE_DIR","TASKBOARD_DATABASE"]) {
      if (old[k]==null) delete process.env[k]; else process.env[k]=old[k];
    }
    rmSync(dir,{recursive:true,force:true});
  });
  const actor={type:"user",id:"tester",name:"Tester",avatarUrl:null};
  const turns=new Map(), polled=[];
  const now=Math.ceil(Date.now()/1000)+5;
  let hold;
  t.mock.method(CodexAppServer.prototype,"request",async (method,p)=>{
    if (method==="thread/list" || method==="thread/items/list" || method==="thread/attachment/list") return {data:[]};
    if (method==="thread/read") {
      polled.push(p.threadId);
      return {thread:{id:p.threadId,status:{type:"idle"}}};
    }
    assert.equal(method,"thread/turns/list");
    if (hold && p.threadId===hold.id && p.limit===20) {
      hold.enter();
      await hold.ready;
    }
    const start=Number(p.cursor||0);
    const data=turns.get(p.threadId);
    return {data:data.slice(start,start+p.limit),nextCursor:data.length>start+p.limit?String(start+p.limit):null};
  });
  function fixture(thread,managed=true,report=false) {
    const {id}=board.createTask({projectId:"local",title:thread,description:"",status:"in_progress",
      priority:"none",labels:[],actor,assignee:actor,startDate:null,dueDate:null});
    taskChatOptions(id);
    turns.set(thread,[]);
    if (managed) {
      links.prepare("INSERT INTO task_chats VALUES (?,'local',?,?,'local')").run(id,dir,thread);
      links.prepare("INSERT INTO report_threads VALUES (?,'local',?)").run(thread,id);
      links.prepare("INSERT INTO chat_activity(task,host,thread,initialized,report_back) VALUES (?,'local',?,1,?)").run(id,thread,Number(report));
      links.prepare("INSERT INTO chat_context(task,host,thread) VALUES (?,'local',?)").run(id,thread);
    }
    return {
      id,history:turns.get(thread),activity:()=>boardActivity()[id]?.find(c=>c.threadId===thread),
      options:()=>taskChatOptions(id).chats,task:()=>board.getTask(id),comments:()=>board.listComments(id),
      change:patch=>setChatOptions({taskId:id,hostId:"local",threadId:thread,...patch}),
    };
  }
  const done=(id,status="In Progress",request="")=>({id,status:"completed",startedAt:now,completedAt:now+1,
    items:[{type:"userMessage",content:[{type:"text",text:request}]},
      {type:"agentMessage",phase:"final_answer",text:"**Task update · "+status+"**\n"+id}]});
  const sync=()=>collectReports(board,true);
  const restart=()=>{board.database.close();board=open();};

  await t.test("arming a live turn after a private backlog skips every prior reply",async()=>{
    const f=fixture("running");
    f.history.push({id:"current",status:"inProgress",items:[]},...Array.from({length:26},(_,i)=>done("old-"+i)));
    await f.change({reportBack:true});
    restart();
    await sync();
    assert.equal(f.comments().length,0);
    assert.equal(f.activity().turnId,"old-0");
    assert.equal(f.activity().reportBack,true);
    f.history[0]=done("current");
    await sync();
    f.history.unshift(done("later-private"));
    await sync();
    assert.deepEqual(f.comments().map(c=>c.body),["current"]);
    assert.equal(f.activity().reportBack,false);
  });

  await t.test("arming after a completed head retains its unread state and authorizes only future work",async()=>{
    const f=fixture("next");
    f.history.push(done("unseen"));
    await f.change({reportBack:true});
    await sync();
    assert.equal(f.activity().unread,true);
    assert.equal(f.activity().turnId,"unseen");
    assert.equal(f.comments().length,0);
    f.history.unshift(done("future"));
    await sync();
    assert.deepEqual(f.comments().map(c=>c.body),["future"]);
  });

  await t.test("cancellation during the activity request wins",async()=>{
    const f=fixture("cancel",true,true);
    f.history.push(done("not-public"));
    const entered=Promise.withResolvers(),release=Promise.withResolvers();
    hold={id:"cancel",enter:entered.resolve,ready:release.promise};
    const pending=sync();
    await entered.promise;
    await f.change({reportBack:false});
    release.resolve();
    await pending;
    hold=null;
    await sync();
    assert.equal(f.comments().length,0);
    assert.equal(f.activity().reportBack,false);
  });

  await t.test("in-chat cancellation can steer a turn started before the opt-in",async()=>{
    const f=fixture("steer");
    f.history.push({id:"steered",status:"inProgress",startedAt:1,items:[]});
    await f.change({reportBack:true});
    f.history[0]={...done("steered","Done","/report cancel"),startedAt:1};
    await sync();
    assert.equal(f.comments().length,0);
    assert.equal(f.activity().reportBack,false);
  });

  await t.test("Done heading cannot complete a card and an explicit manual close preserves unread",async()=>{
    const f=fixture("completion",true,true);
    f.history.push(done("summary","Done"));
    await sync();
    assert.equal(f.task().status,"in_progress");
    assert.equal(f.comments().length,1);
    board.moveTask(f.id,f.task().version,"done",undefined,undefined,undefined,actor);
    await sync();
    assert.equal(f.activity().unread,true);
    await f.change({readTurnId:"summary"});
    assert.equal(f.activity().unread,false);
  });

  await t.test("failed writes roll back, recovery after commit never duplicates the report",async()=>{
    const f=fixture("recovery",true,true);
    f.history.push(done("durable","Review"));
    for (const target of ["BEFORE INSERT ON comments","AFTER INSERT ON comments","AFTER UPDATE ON tasks"]) {
      board.database.exec(`CREATE TRIGGER stop_write ${target} BEGIN SELECT RAISE(ABORT,'fixture interruption'); END`);
      await sync();
      board.database.exec("DROP TRIGGER stop_write");
      assert.equal(f.task().status,"in_progress");
      assert.equal(f.comments().length,0);
      restart();
    }
    links.exec("CREATE TRIGGER stop_checkpoint BEFORE UPDATE OF checkpoint ON chat_activity WHEN NEW.thread='recovery' BEGIN SELECT RAISE(ABORT,'fixture interruption'); END");
    await sync();
    links.exec("DROP TRIGGER stop_checkpoint");
    assert.equal(f.task().status,"in_review");
    assert.equal(f.comments().length,1);
    const [saved]=f.comments();
    board.deleteComment(saved.id,saved.version);
    restart();
    await sync();
    assert.equal(f.comments().length,0);
    assert.equal(f.activity().reportBack,false);
    assert.equal(f.activity().unread,true);
  });

  await t.test("last binding removal hides cached metadata, retires polling and rebaselines on relink",async()=>{
    const f=fixture("comment",false);
    const comment=()=>board.createComment(f.id,{actor,body:"Link",threadBinding:{
      threadId:"comment",codexHostId:"local",codexProjectId:"local",codexProjectKind:"local",workspacePath:dir}});
    const a=comment(),b=comment();
    links.prepare("INSERT INTO task_chat_lineage VALUES (?,'local','comment',NULL,'Saved title',?)").run(f.id,dir);
    await sync();
    board.deleteComment(a.id,a.version);
    f.history.unshift(done("still-linked"));
    await sync();
    assert.equal(f.activity().turnId,"still-linked");
    board.deleteComment(b.id,b.version);
    assert.equal(f.activity(),undefined);
    assert.equal(f.options().length,0);
    await assert.rejects(f.change({readTurnId:"still-linked"}),/not linked/);
    polled.length=0;
    f.history.unshift(done("while-away"));
    await sync();
    assert.ok(!polled.includes("comment"));
    comment();
    await sync();
    assert.equal(f.activity().unread,false);
    assert.equal(f.options()[0].title,"Saved title");
    links.prepare("INSERT INTO task_chat_lineage VALUES (?,'local','fork','comment','Fork',?)").run(f.id,dir);
    assert.equal(f.options().length,2);
    links.exec("INSERT INTO chat_subagents VALUES('local','fork')");
    assert.equal(f.options().length,1);
  });

  await t.test("legacy managed links survive without a task chat or comment",async()=>{
    const f=fixture("managed");
    links.prepare("DELETE FROM task_chats WHERE task=?").run(f.id);
    assert.equal(f.options()[0].managed,true);
    f.history.unshift(done("kept"));
    await sync();
    assert.equal(f.activity().turnId,"kept");
  });

  await t.test("upgrade disables ambiguous authorizations without skipping private results",async()=>{
    const f=fixture("legacy",true,true);
    f.history.unshift({...done("old-private","Done","/report"),startedAt:1,completedAt:2});
    links.exec("ALTER TABLE chat_activity DROP COLUMN report_boundary");
    restart();
    await sync();
    assert.equal(f.comments().length,0);
    assert.equal(f.activity().reportBack,false);
    assert.equal(f.activity().unread,true);
    f.history.unshift(done("opted-in","In Progress","/report"));
    await sync();
    assert.deepEqual(f.comments().map(c=>c.body),["opted-in"]);
  });
});
