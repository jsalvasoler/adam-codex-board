import assert from "node:assert/strict";
import { test } from "node:test";
import { buildTaskContext, buildTaskReference, buildTaskTurn } from "../task-context.mjs";

const folder="~/.codex/joan-task-context/thread";
const task={
  title:"Compare options",description:"The proposal is superseded.",status:"todo",
  author:"Tester",authorType:"user",created_at:"2026-01-01",updated_at:"2026-01-02",
  comments:[{id:"decision",body:"Confirmed: option B",author:"Reviewer",authorType:"user",
    created_at:"2026-01-03",updated_at:"2026-01-04"}],
  commentChats:[{threadId:"private-link"}],
};

test("idle handoff includes the full snapshot, selection and attribution without routing internals",()=>{
  const context=buildTaskContext("task",task,"decision");
  const reference=buildTaskReference(folder,context);
  assert.ok(reference.includes(folder+"/SKILL.md"));
  assert.ok(reference.includes(folder+"/task.json"));
  assert.equal(reference.split("\n").at(-1),JSON.stringify(context));
  assert.deepEqual(context.comments,task.comments);
  assert.equal(context.authorType,"user");
  assert.equal(context.commentId,"decision");
  assert.equal(context.commentChats,undefined);
  assert.equal(buildTaskContext("task",task).revision,buildTaskContext("task",task,null).revision);
  assert.notEqual(context.revision,buildTaskContext("task",task,null).revision);
});

test("large multibyte snapshots stay intact on disk and use a compact pointer in both launch modes",()=>{
  const description="€".repeat(6000);
  const context=buildTaskContext("task",{...task,description},"decision");
  assert.equal(context.description,description);
  const pointer={taskId:"task",revision:context.revision,commentId:"decision",fullSnapshot:"task.json"};
  const inline=buildTaskReference(folder,context).split("\n").at(-1);
  assert.deepEqual(JSON.parse(inline),pointer);
  assert.equal(buildTaskTurn(folder,context,"Run").additionalContext.taskboard.value,inline);
});
