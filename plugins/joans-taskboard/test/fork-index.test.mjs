import assert from "node:assert/strict";
import { test } from "node:test";
import { forkIndex } from "../fork-index.mjs";

test("task opens share bounded host reads and explicit refresh recovers older and idle forks",async()=>{
  let reads=0,lists=0,walks=0,closed=0;
  const ids=Array.from({length:501},(_,i)=>String(i));
  const service={
    isSubagent:t=>!!t.parentThreadId,
    rollouts:async()=>{walks++;return ["idle"];},
    open:()=>({
      close:async()=>{closed++;},
      async request(method,{archived,cursor=0,limit,threadId:id}) {
        if (method==="thread/list") {
          lists++;
          if (archived) return {data:[{id:"archived"}]};
          return {data:ids.slice(cursor,cursor+limit).map(id=>({id})),nextCursor:cursor+limit<ids.length?cursor+limit:null};
        }
        assert.equal(method,"thread/read");reads++;
        return {thread:{id,cwd:"/test",forkedFromId:"root",parentThreadId:id==="1"?"root":null}};
      },
    }),
  };
  const discover=full=>forkIndex("test",full,service);
  const [a,b]=await Promise.all([discover(false),discover(false)]);
  assert.equal(a,b);
  assert.equal(a.index.get("1").subagent,true);
  await discover(false);
  assert.deepEqual({reads,lists,walks,closed},{reads:16,lists:2,walks:0,closed:1});
  const full=await discover(true);
  for(const id of ["idle","archived","500"]) assert.equal(full.index.get(id).parent,"root");
  assert.deepEqual({reads,walks,closed},{reads:503,walks:1,closed:2});
});
