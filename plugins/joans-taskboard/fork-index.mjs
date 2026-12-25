// Indexed rows can omit ancestry. Cache immutable thread/read results by host.
// The normal panel path only checks recent candidates. An explicit refresh
// also reconciles older, archived and idle forks missing from the index.
const cache = new Map();
const inFlight = new Map();
const sources = ["cli","vscode","exec","appServer","unknown","subAgent","subAgentReview",
  "subAgentCompact","subAgentThreadSpawn","subAgentOther"];

export function forkIndex(host, full, dependencies) {
  const running=inFlight.get(host);
  if (running) {
    if (!full || running.full) return running.promise;
    return running.promise.catch(()=>{}).then(()=>forkIndex(host,true,dependencies));
  }
  const old=cache.get(host);
  if (!full && old && Date.now()-old.at < 15_000) return Promise.resolve(old);
  const promise=scan(host,full,old,dependencies).finally(()=>inFlight.delete(host));
  inFlight.set(host,{promise,full});
  return promise;
}

async function scan(host,full,old,{open,rollouts,isSubagent}) {
  const api=open(host);
  const index=new Map(old?.index);
  let unreadable=false;
  try {
    const ids=new Set();
    for (const archived of [false,true]) {
      let cursor;
      do {
        const page=await api.request("thread/list",{
          archived,cursor,limit:full ? 100 : 32,modelProviders:[],useStateDbOnly:true,
          currentAccountOnly:true,sourceKinds:sources,
        });
        for (const thread of page.data) ids.add(thread.id);
        cursor=page.nextCursor;
      } while (full && cursor);
    }
    if (full) for (const id of await rollouts(host)) if (id) ids.add(id);
    const missing=[...ids].filter(id=>!index.has(id));
    const candidates=full ? missing : missing.slice(0,16);
    for (let offset=0;offset<candidates.length;offset+=8) {
      await Promise.all(candidates.slice(offset,offset+8).map(async id=>{
        try {
          const {thread}=await api.request("thread/read",{threadId:id,includeTurns:false});
          if (thread.id!==id) throw new Error("Unexpected thread identity");
          index.set(id,{thread:{id,cwd:thread.cwd,name:thread.name,preview:thread.preview?.slice(0,120)},
            parent:thread.forkedFromId,subagent:isSubagent(thread)});
        } catch { unreadable=true; }
      }));
    }
    // Never serve entries from an earlier account's list when scope changes.
    const visible=new Map();
    for (const id of ids) if (index.has(id)) visible.set(id,index.get(id));
    const result={index:visible,unreadable,at:Date.now()};
    cache.delete(host);
    cache.set(host,{...result,index:new Map([...visible].slice(0,2048))});
    if (cache.size>8) cache.delete(cache.keys().next().value);
    return result;
  } finally { await api.close(); }
}
