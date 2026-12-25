import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { CodexAppServer } from "../../../server/codex-app-server.mjs";
import { TaskboardDatabase } from "../../../server/database.mjs";

test("retry interrupted chat setup in its original worktree without replaying a turn", async t => {
  const home = mkdtempSync(join(tmpdir(), "board-launch-"));
  const old = { ...process.env };
  t.after(() => {
    for (const name of ["HOME","CODEX_HOME","TASKBOARD_STATE_DIR","TASKBOARD_DATABASE"]) {
      if (old[name] == null) delete process.env[name];
      else process.env[name] = old[name];
    }
    rmSync(home,{recursive:true,force:true});
  });
  const cwd = join(home,"repo");
  Object.assign(process.env, {
    HOME:home, CODEX_HOME:join(home,".codex"), TASKBOARD_STATE_DIR:home,
    TASKBOARD_DATABASE:join(home,"board.sqlite"),
  });
  const { taskChat, taskChatOptions, linkedTaskChats } = await import("../routing.mjs");
  const board = new TaskboardDatabase(process.env.TASKBOARD_DATABASE);
  board.createProject({id:"project",name:"Test",workspacePath:cwd});
  const actor = {type:"user",id:"tester",name:"Tester",avatarUrl:null};
  const task = board.createTask({
    title:"Test task",description:"",status:"todo",priority:"none",labels:[],
    projectId:"project",actor,assignee:actor,startDate:null,dueDate:null,
  });
  board.database.close();
  execFileSync("git",["init","--quiet",cwd]);
  const git = (...args) => execFileSync("git",["-C",cwd,...args],{encoding:"utf8"});
  git("-c","user.name=Tester","-c","user.email=test@example.com","commit","--allow-empty","-m","Initial");

  const threads = new Map();
  let offline=false;
  let injections = 0, submissions = 0;
  t.mock.method(CodexAppServer.prototype,"request",async (method,params) => {
    switch (method) {
      case "project/list": return {data:[{id:"project",roots:[{path:cwd}]}]};
      case "thread/list":
        if (offline) throw new Error("offline");
        return {data:params.archived ? [{id:"fork"},{id:"worker"}] : []};
      case "thread/start": {
        const thread = {id:"test-"+threads.size,cwd:params.cwd,turns:[]};
        threads.set(thread.id,thread);
        return {thread};
      }
      case "thread/name/set":
      case "thread/unsubscribe": return {};
      case "thread/resume":
      case "thread/read": return {thread:threads.get(params.threadId)};
      case "thread/inject_items":
        if (++injections === 1) throw new Error("context interruption");
        return {};
      case "turn/start":
        submissions++;
        if (submissions === 1) throw new Error("Codex app-server rejected 'turn/start': invalid input");
        if (submissions === 2) throw new Error("response lost");
        threads.get(params.threadId).turns.push({id:"accepted"});
        if (submissions === 3) throw new Error("response lost after acceptance");
        return {turn:{id:"accepted"}};
      default: throw new Error("Unexpected request "+method);
    }
  });

  const selection = {taskId:task.id,hostId:"local",cwd,projectId:"project",useWorktree:true};
  await assert.rejects(taskChat(selection),/Chat saved.*context interruption/);
  const [saved] = taskChatOptions(task.id).chats;
  assert.equal(saved.threadId,"test-0");
  assert.notEqual(saved.cwd,cwd);
  writeFileSync(join(saved.cwd,"edits"),"preserve me");
  const recovered = await taskChat(selection);
  assert.equal(recovered.threadId,saved.threadId);
  assert.equal(recovered.cwd,saved.cwd);
  assert.equal(readFileSync(join(recovered.cwd,"edits"),"utf8"),"preserve me");
  assert.equal(git("worktree","list","--porcelain").match(/^worktree /gm).length,2);
  assert.equal(injections,2);
  assert.equal(submissions,0);

  const dispatch = {...selection,prompt:"Start",useWorktree:false};
  await assert.rejects(taskChat(dispatch),/Chat saved.*invalid input/);
  await assert.rejects(taskChat(dispatch),/first turn may have started/);
  await assert.rejects(taskChat(dispatch),/acceptance is still unknown/);
  const unknown = await taskChat({taskId:task.id,hostId:"local",threadId:"test-1"});
  assert.equal(unknown.outcome,"unresolved");
  await assert.rejects(taskChat(dispatch),/acceptance is still unknown/);
  threads.get("test-1").turns.push({id:"manual"});
  const reopened = await taskChat(dispatch);
  assert.equal(reopened.threadId,"test-1");
  assert.equal(submissions,2);
  assert.equal(threads.size,2);
  const one = {...dispatch,requestId:"one",useWorktree:true};
  const first = taskChat(one);
  await assert.rejects(taskChat(one),/already being handled/);
  await assert.rejects(first,/response lost after acceptance/);
  assert.equal((await taskChat(one)).outcome,"accepted");
  assert.equal((await taskChat(one)).threadId,"test-2");
  await assert.rejects(taskChat({...one,prompt:"different"}),/different launch settings/);
  assert.equal(submissions,3);
  assert.equal(git("worktree","list","--porcelain").match(/^worktree /gm).length,3);
  assert.equal((await taskChat({...one,requestId:"two"})).threadId,"test-3");
  assert.equal(submissions,4);
  const idle = {...selection,requestId:"three",useWorktree:false};
  assert.equal((await taskChat(idle)).outcome,"idle");
  assert.equal((await taskChat(idle)).threadId,"test-4");
  assert.equal(threads.size,5);
  threads.set("fork",{id:"fork",cwd,forkedFromId:"test-0"});
  threads.set("worker",{id:"worker",cwd,forkedFromId:"fork",source:{subAgent:{}}});
  const linked=await linkedTaskChats(task.id);
  assert.deepEqual(linked.partialErrors,[]);
  assert.equal(linked.chats.find(c=>c.threadId==="fork").parentThreadId,"test-0");
  assert.ok(!linked.chats.some(c=>c.threadId==="worker"));
  offline=true;
  const stale=await linkedTaskChats(task.id,true);
  assert.match(stale.partialErrors[0],/offline/);
  assert.deepEqual(stale.chats,linked.chats);
});

test("an interrupted reservation is reclaimable after process exit", async t=>{
  const dir=mkdtempSync(join(tmpdir(),"board-claim-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,"test.sqlite");
  const url=new URL("../chat-launch.mjs",import.meta.url).href;
  execFileSync(process.execPath,["--input-type=module","-e",`
    import { DatabaseSync } from "node:sqlite";
    import { pendingLaunch,reserveLaunch } from ${JSON.stringify(url)};
    const db=new DatabaseSync(process.argv[1]);
    db.exec("CREATE TABLE task_chats(task,host,thread,cwd,project)");
    pendingLaunch(db,{taskId:"a",hostId:"local",key:"test"});
    reserveLaunch(db,"test","test");
  `,file]);
  const {DatabaseSync}=await import("node:sqlite");
  const {reserveLaunch}=await import(url);
  const db=new DatabaseSync(file);
  t.after(()=>db.close());
  const release=reserveLaunch(db,"test","test");
  assert.throws(()=>reserveLaunch(db,"test","test"),/already being handled/);
  release();
});
