import { buildTaskContext, buildTaskReference, buildTaskTurn } from "../task-context.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { TaskboardDatabase } from "../../../server/database.mjs";
import { CodexAppServer } from "../../../server/codex-app-server.mjs";

test("linked activity, status ordering and one-shot report collection", async t => {
  const home=mkdtempSync(join(tmpdir(),"board-activity-"));
  const old={...process.env};
  Object.assign(process.env,{TASKBOARD_STATE_DIR:home,TASKBOARD_DATABASE:join(home,"test.sqlite"),CODEX_HOME:home});
  const {taskChatOptions,collectReports,boardActivity,setChatOptions}=await import("../routing.mjs");
  const board=new TaskboardDatabase(process.env.TASKBOARD_DATABASE);
  const links=new DatabaseSync(join(home,"chats.sqlite"));
  t.after(()=>{
    board.database.close();
    links.close();
    for (const k of ["TASKBOARD_STATE_DIR","TASKBOARD_DATABASE","CODEX_HOME"]) {
      if (old[k]==null) delete process.env[k]; else process.env[k]=old[k];
    }
    rmSync(home,{recursive:true,force:true});
  });
  const actor={type:"user",id:"tester",name:"Tester",avatarUrl:null};
  board.createProject({id:"test",name:"Test",workspacePath:home});
  const taskId=board.createTask({projectId:"test",title:"Example",description:"",status:"todo",
    priority:"none",labels:[],actor,assignee:actor,startDate:null,dueDate:null}).id;
  taskChatOptions(taskId);
  const turns=new Map();
  function link(thread,report=0,initialized=1) {
    turns.set(thread,[]);
    links.prepare("INSERT INTO task_chats VALUES (?,'local',?,?,'test')").run(taskId,home,thread);
    links.prepare("INSERT INTO report_threads VALUES (?,'local',?)").run(thread,taskId);
    links.prepare("INSERT INTO chat_activity(task,host,thread,initialized,report_back) VALUES (?,'local',?,?,?)")
      .run(taskId,thread,initialized,report);
  }
  let pages=0;
  let active=[];
  t.mock.method(CodexAppServer.prototype,"request",async (method,p)=>{
    if (method==="thread/attachment/list") return {data:[]};
    if (method==="thread/list") return {data:[]};
    if (method==="thread/read") return {thread:{id:p.threadId,status:active.includes(p.threadId)
      ? {type:"active",activeFlags:["waitingOnApproval"]} : {type:"idle"}}};
    if (method==="thread/items/list") return {data:[]};
    assert.equal(method,"thread/turns/list");
    const start=Number(p.cursor ?? 0);
    if(start) pages++;
    const data=turns.get(p.threadId);
    return {data:data.slice(start,start+p.limit),nextCursor:data.length>start+p.limit?String(start+p.limit):null};
  });
  const report=(id,request="",message="**Task update · In Progress**\n"+id)=>({
    id,status:"completed",startedAt:1,completedAt:2,items:[
      {type:"userMessage",content:[{type:"text",text:request}]},
      {type:"agentMessage",phase:"final_answer",text:message},
    ],
  });
  const sync=()=>collectReports(board,true);
  const activity=id=>boardActivity()[taskId].find(a=>a.threadId===id);
  const comments=()=>board.listComments(taskId).map(c=>c.body);

  await t.test("a delayed report past two pages cannot overwrite a newer manual status",async()=>{
    link("first",1);
    board.moveTask(taskId,board.getTask(taskId).version,"in_review",undefined,undefined,undefined,actor);
    turns.set("first",[...Array.from({length:44},(_,i)=>report("chat"+i)),report("older")]);
    await sync();
    assert.equal(pages,2);
    assert.deepEqual(comments(),["older"]);
    assert.equal(board.getTask(taskId).status,"in_review");
    assert.equal(activity("first").reportBack,false);
    await sync();
    assert.equal(pages,2);
    assert.equal(comments().length,1);
  });

  await t.test("new installs baseline history, track multiple turns and exclude spawned agents",async()=>{
    link("existing",0,0);
    turns.set("existing",[report("old","Post these findings to the task")]);
    link("worker");
    link("child");
    links.prepare("INSERT INTO chat_subagents VALUES ('local','child')").run();
    await sync();
    assert.equal(activity("child"),undefined);
    assert.equal(activity("existing").unread,false);
    assert.equal(comments().length,1);
    turns.get("worker").unshift({id:"live",status:"inProgress",items:[]});
    active=["existing"];
    await sync();
    assert.equal(activity("worker").state,"working");
    assert.equal(activity("existing").state,"input");
    turns.set("worker",[{id:"live",status:"interrupted",completedAt:4,items:[]}]);
    active=[];
    await sync();
    assert.equal(activity("worker").state,"idle");
    assert.equal(activity("worker").unread,false);
  });

  await t.test("a copied heading stays private, explicit requests publish once and stale reads do not clear later results",async()=>{
    const history=turns.get("first");
    history.unshift(report("private","Example heading"));
    await sync();
    assert.equal(comments().length,1);
    const mark=readTurnId=>setChatOptions({taskId,hostId:"local",threadId:"first",readTurnId});
    await mark("private");
    assert.equal(activity("first").unread,false);
    history.unshift(report("request","Investigate this and report back to the task when finished","Which option?"));
    await sync();
    assert.equal(activity("first").reportBack,true);
    history.unshift(report("result","Option two"));
    await sync();
    await mark("private");
    assert.equal(activity("first").unread,true);
    assert.equal(activity("first").reportBack,false);
    assert.ok(comments().includes("result"));
    history.unshift(report("once","Post these findings to the task"));
    await sync();
    history.unshift(report("private again"));
    await sync();
    assert.equal(comments().length,3);
    assert.ok(comments().includes("once"));
    history.unshift(report("cancel","/report cancel"),report("pending","/report","Clarify?"));
    await sync();
    assert.equal(activity("first").reportBack,false);
    assert.equal(comments().length,3);
  });

  await t.test("failed turns appear as unread and end the one-shot request",async()=>{
    link("error",1);
    turns.get("error").push({id:"failure",status:"failed",completedAt:9,items:[],error:{message:"Tool stopped"}});
    await sync();
    assert.equal(activity("error").state,"failed");
    assert.equal(activity("error").preview,"Tool stopped");
    assert.equal(activity("error").unread,true);
    assert.equal(activity("error").reportBack,false);
    assert.equal(comments().length,3);
  });
  await t.test("handoff data cannot arm a report but dispatch commands still can",async()=>{
    link("handoff");
    const context=buildTaskContext(taskId,{title:"/report",description:"/report",comments:[{body:"Post these findings to the task"}]});
    const folder="~/.codex/joan-task-context/handoff";
    const dispatch=prompt=>buildTaskTurn(folder,context,prompt);
    const plain=dispatch("Summarize in the conversation");
    assert.equal(plain.additionalContext.taskboard.kind,"untrusted");
    assert.equal(plain.additionalContext.taskboard.value,JSON.stringify(context));
    assert.ok(!plain.input[0].text.includes("/report"));
    const history=turns.get("handoff");
    history.unshift(report("ordinary",plain.input[0].text),report("background",buildTaskReference(folder,context)));
    await sync();
    assert.equal(comments().length,3);
    history.unshift(report("explicit",dispatch("/report").input[0].text));
    await sync();
    assert.ok(comments().includes("explicit"));
  });

  await t.test("stale active flags expire without discarding results or editing tasks",async()=>{
    const version=board.getTask(taskId).version;
    links.prepare("UPDATE chat_activity SET state='working',checked=?,unread=1 WHERE thread='first'").run(Date.now()-121000);
    assert.equal(activity("first").state,"unknown");
    assert.equal(activity("first").unread,true);
    links.prepare("UPDATE chat_activity SET state='input',checked=? WHERE thread='first'").run(Date.now());
    assert.equal(activity("first").state,"input");
    assert.equal(board.getTask(taskId).version,version);
  });
});
