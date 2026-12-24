import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { CodexAppServer } from "../../../server/codex-app-server.mjs";
import { TaskboardDatabase } from "../../../server/database.mjs";

test("retry interrupted chat setup in its original worktree without replaying a turn", {
  skip: process.platform === "win32",
}, async t => {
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
  const { taskChat, taskChatOptions } = await import("../routing.mjs");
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
  let injections = 0, submissions = 0;
  t.mock.method(CodexAppServer.prototype,"request",async (method,params) => {
    switch (method) {
      case "project/list": return {data:[{id:"project",roots:[{path:cwd}]}]};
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
        throw new Error("response lost");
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
  const reopened = await taskChat(dispatch);
  assert.equal(reopened.threadId,"test-1");
  assert.equal(submissions,2);
  assert.equal(threads.size,2);
});
