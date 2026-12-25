import { useEffect, useRef, useState } from "react";
import type { ChatOptions } from "./TaskChatDialog";

type Pull = {
  url:string; repo:string; number:number; title?:string; state?:string;
  manual:boolean; review:boolean; failed?:number;
  threads:{threadId:string; hostId:string; title?:string}[];
};

export function TaskPullRequests({taskId,options}:{taskId:string;options?:ChatOptions}) {
  const [pulls,setPulls] = useState<Pull[]>();
  const [adding,setAdding] = useState(false);
  const [url,setUrl] = useState("");
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState("");
  const generation = useRef(0);

  useEffect(()=>{
    if (busy) return;
    const token = ++generation.current;
    async function load() {
      const cached = await request(taskId,"list");
      if (token !== generation.current) return;
      setPulls(cached);
      if (cached.some(pr=>!pr.review)) {
        const updated = await request(taskId,"details");
        if (token === generation.current) setPulls(updated);
      }
    }
    // Name refresh and fork discovery both replace options on initial open.
    // Coalesce a burst, but still read the cache immediately on first mount.
    const timer = window.setTimeout(() => void load().catch(()=> {
      if (token === generation.current) setError("Could not load pull requests. Try refreshing.");
    }), options ? 150 : 0);
    return ()=>{window.clearTimeout(timer);generation.current++;};
  },[taskId,options,busy]);

  async function change(action:"attach"|"detach"|"refresh",link?:string) {
    generation.current++;
    setBusy(true);
    setError("");
    try {
      setPulls(await request(taskId,action,link));
      if (action==="attach") { setAdding(false); setUrl(""); }
    } catch (e) { setError(e instanceof Error ? e.message : "Could not update links."); }
    finally { setBusy(false); }
  }

  return <section className="task-pulls" aria-label="Pull requests">
    <div className="thread-heading">
      <h2>Pull requests {pulls && <span>{pulls.length}</span>}</h2>
      <button type="button" className="thread-refresh" disabled={busy} aria-label="Refresh pull requests"
        title="Refresh pull requests" onClick={()=>void change("refresh")}>
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
          <path d="M13.5 7A5.6 5.6 0 1 0 13 10M13.5 2v5H9"/>
        </svg>
      </button>
      <button className="button" type="button" disabled={busy} aria-expanded={adding}
        onClick={()=>{setAdding(!adding);setError("");}}>{adding ? "Cancel" : "＋ Attach"}</button>
    </div>
    {adding && <div className="pull-input">
      <input autoFocus aria-label="GitHub pull request URL" placeholder="GitHub PR URL" value={url}
        disabled={busy} onChange={event=>setUrl(event.target.value)} onKeyDown={event=>{
          if (event.key==="Escape") {event.stopPropagation();setAdding(false);setError("");}
          if (event.key==="Enter") {event.preventDefault();if(url.trim()) void change("attach",url);}
        }}/>
      <button className="button primary" type="button" disabled={busy || !url.trim()}
        onClick={()=>void change("attach",url)}>Attach</button>
    </div>}
    {error && <p role="alert">{error}</p>}
    {pulls?.length===0 && !adding && <p>No pull requests yet</p>}
    {!!pulls?.length && <div className="thread-list pull-list">
      {pulls.map(pr=>{
        const label = pr.repo+"#"+pr.number;
        const sources = [pr.review && "Review request", ...pr.threads.map(t=>t.title || t.threadId.slice(-8)), pr.manual && "Manual"].filter(Boolean);
        return <div className="thread-row" key={pr.url}>
          <a href={pr.url} target="_blank" rel="noopener noreferrer" className="pull-link"
            title={[pr.title,label,...sources].filter(Boolean).join("\n")}>
            <strong>{pr.title || label}</strong>
            <span className="pull-meta">
              <span data-state={pr.state}>{pr.state || "GitHub"}</span>
              {pr.title && <span>{label}</span>}
              {pr.failed && pr.title ? " · Cached" : null}
            </span>
            {(pr.review || pr.threads.length>0) && <span className="pull-source">
              {pr.review && "Review request"}{pr.review && pr.threads.length>0 && " · "}
              {pr.threads.length===1 ? pr.threads[0].title || "Linked thread" : pr.threads.length>1 ? pr.threads.length+" threads" : ""}
            </span>}
          </a>
          {pr.manual && <button className="thread-refresh" type="button" aria-label={"Detach manual link "+label}
            title={sources.length>1 ? "Detach manual link. Automatic sources will remain." : "Detach from task"}
            disabled={busy} onClick={()=>void change("detach",pr.url)}>×</button>}
        </div>;
      })}
    </div>}
    {pulls?.some(pr=>pr.failed) && <p role="status">Some GitHub details are unavailable. Saved links still work.</p>}
  </section>;
}

async function request(taskId:string,action:string,url?:string) {
  const result = await window.taskboardPanel!.call<{pulls:Pull[]}>("task_pull_requests",{taskId,action,url});
  return result.pulls;
}
