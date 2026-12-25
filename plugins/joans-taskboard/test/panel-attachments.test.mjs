import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, existsSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TaskboardDatabase } from "../../../server/database.mjs";
import { savePanelAttachments, readPanelAttachment } from "../panel-attachments.mjs";

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(),"panel-attachments-"));
  const db = new TaskboardDatabase(join(dir,"tasks.sqlite"));
  t.after(()=>{db.database.close(); rmSync(dir,{recursive:true,force:true});});
  const actor = {type:"user",id:"local-user",name:"Test",avatarUrl:null};
  const save = input => savePanelAttachments(db,dir,actor,input);
  return {dir,db,save};
}
function file() {
  return {id:randomUUID(),filename:"demo.bin",kind:"attachment",contentType:"application/octet-stream",data:"AP8="};
}
function link(f) {
  return "[demo.bin](api/attachments/"+f.id+"/download)";
}

test("a lost response and retries of task, comment and edit uploads reuse the saved owners", t=>{
  const {db,dir,save} = setup(t);
  const a=file(), b=file(), c=file(), d=file();
  const taskInput={action:"create_task",draft:JSON.stringify({title:"Example",description:link(a)}),files:[a]};
  const task=save(taskInput);
  assert.equal(save(taskInput).id,task.id);
  assert.equal(db.listTasks({}).length,1);
  const edit={action:"edit_task",target:task.id,draft:JSON.stringify({
    version:task.version,description:link(a)+" unchanged\n"+link(b),
  }),files:[b]};
  const updated=save(edit);
  assert.equal(save(edit).version,updated.version);
  assert.equal(db.listAttachments(task.id).length,2);
  assert.deepEqual(readPanelAttachment(db,dir,a.id),{data:a.data,contentType:a.contentType});
  const post={action:"add_comment",target:task.id,draft:JSON.stringify({body:link(c)}),files:[c]};
  const comment=save(post);
  assert.equal(save(post).id,comment.id);
  const patch={action:"edit_comment",target:comment.id,draft:JSON.stringify({
    version:comment.version,body:link(c)+"\n"+link(d),
  }),files:[d]};
  assert.equal(save(patch).attachments.length,2);
  assert.equal(save(patch).version,comment.version+1);
  assert.equal(db.listComments(task.id).length,1);
  assert.throws(()=>save({...patch,files:[{...d,data:"AA=="}]}),/earlier upload/);
});

test("interrupted batch rolls back owner, metadata and new bytes without removing existing files", t=>{
  const {db,dir,save} = setup(t);
  const a=file(), b=file();
  const input={action:"create_task",draft:JSON.stringify({title:"Draft",description:link(a)+" "+link(b)}),files:[a,b]};
  writeFileSync(join(dir,b.id),"existing");
  assert.throws(()=>save(input),{code:"EEXIST"});
  assert.equal(db.listTasks({}).length,0);
  assert.equal(db.getAttachment(a.id),null);
  assert.equal(existsSync(join(dir,a.id)),false);
  assert.equal(readFileSync(join(dir,b.id),"utf8"),"existing");
  rmSync(join(dir,b.id));
  assert.equal(save(input).title,"Draft");
});

test("rejects malformed or oversized submissions before writing and limits reads to board IDs", t=>{
  const {db,dir,save} = setup(t);
  const a=file();
  const input={action:"create_task",draft:JSON.stringify({title:"Example",description:link(a)}),files:[a]};
  for (const change of [{filename:"../a"}, {data:"@@"}, {id:"../a"}])
    assert.throws(()=>save({...input,files:[{...a,...change}]}));
  assert.throws(()=>save({...input,files:Array(11).fill(a)}));
  assert.throws(()=>readPanelAttachment(db,dir,"../tasks.sqlite"));
  assert.equal(db.listTasks({}).length,0);
});
