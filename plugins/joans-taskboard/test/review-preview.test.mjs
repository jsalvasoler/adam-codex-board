import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

test("the dashboard preview calls the read-only CLI without scheduling or importing", {
  skip:process.platform==="win32",
},async t=>{
  const dir=mkdtempSync(join(tmpdir(),"review-preview-"));
  const client=new Client({name:"test",version:"1"});
  t.after(async()=>{await client.close();rmSync(dir,{recursive:true,force:true});});
  writeFileSync(join(dir,"gh"),`#!/usr/bin/env node
const input=JSON.parse(require("fs").readFileSync(0,"utf8"));
if (!input.query.startsWith("query")) process.exit(1);
console.log(JSON.stringify({data:{viewer:{login:"viewer"},search:{issueCount:0,nodes:[],pageInfo:{hasNextPage:false}}}}));
`,{mode:0o700});
  await client.connect(new StdioClientTransport({command:process.execPath,
    args:[fileURLToPath(new URL("../server.mjs",import.meta.url))],
    env:{HOME:dir,PATH:dir+":"+process.env.PATH,TASKBOARD_STATE_DIR:dir,TASKBOARD_DATABASE:join(dir,"test.sqlite")}}));
  async function call(name,args={}) {
    const result=await client.callTool({name,arguments:args});
    assert.ok(!result.isError,result.content[0]?.text);
    return result.structuredContent;
  }
  const {preview}=await call("github_reviews",{action:"preview"});
  assert.equal(preview.login,"viewer");
  assert.equal((await call("list_tasks")).tasks.length,0);
  assert.equal((await call("github_reviews",{action:"status"})).enabled,false);
  assert.equal(existsSync(join(dir,"review-worker.mjs")),false);
  assert.equal(existsSync(join(dir,"Library/LaunchAgents")),false);
});
