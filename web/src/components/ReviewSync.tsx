import { type Dispatch, type SetStateAction, useEffect, useRef, useState } from "react";

type Card = {identifier:string; projectId:string};
export type ReviewRow = {taskId?:string; key:string; repo:string; number:number; title:string; author:string; status:string;
  card?:Card; unread:boolean; event?:string; pending?:boolean};
type Item = {row:ReviewRow; action:string; identifier?:string; matches:(Card & {id:string;title:string;archived:boolean})[]};
export type ReviewState = {login?:string; repos:string[]; autoDone:boolean; minutes:number; enabled:boolean; success?:number;
  warning?:string; error?:string; rows:ReviewRow[]; preview?:{items:Item[]; login:string; token:string}};
const actions:Record<string,string>={expire:"Remove suggestion",link:"Link",choose:"Choose a card",dismiss:"Keep archived",track:"Keep",complete:"Move to Done",promote:"Move to Todo"};
const call=(action:string,args:object={})=>window.taskboardPanel!.call<ReviewState>("github_reviews",{action,...args});
const info=(row:ReviewRow)=>row.repo+"#"+row.number+" · @"+row.author+" · "+row.status;

export function reviewFlagsFor(rows:ReviewRow[]) {
  const flags:Record<string,{status:string;unread:boolean;requests:ReviewRow[]}> = {};
  for (const row of rows) {
    if (!row.taskId || row.pending) continue;
    const flag = flags[row.taskId] ??= {status:row.status,unread:false,requests:[]};
    if (row.unread) {
      if (!flag.unread) flag.status=row.status;
      flag.unread=true;
      flag.requests.push(row);
    }
  }
  return flags;
}

export const acknowledgeReview = (row:ReviewRow) => call("ack",{key:row.key,event:row.event});

export function ReviewSync({onOpen,state,setState}:{
  onOpen:(card:Card)=>void;
  state?:ReviewState;
  setState:Dispatch<SetStateAction<ReviewState|undefined>>;
}) {
  const dialog=useRef<HTMLDialogElement>(null);
  const latest=useRef(state);
  latest.current=state;
  const [repos,setRepos]=useState("");
  const [done,setDone]=useState(false);
  const [minutes,setMinutes]=useState(15);
  const [choices,setChoices]=useState<Record<string,string>>({});
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  useEffect(()=>{
    let stopped=false;
    const poll=async()=>{
      if (dialog.current?.open || document.hidden) return;
      const before=latest.current;
      try {
        const next=await call("status");
        if (!stopped && !dialog.current?.open) setState(old=>old!==before || JSON.stringify(old)===JSON.stringify(next)?old:next);
      } catch { /* A manual open retries and shows the error. */ }
    };
    void poll();
    const timer=setInterval(poll,30000);
    return ()=>{stopped=true;clearInterval(timer);};
  },[]);
  const scope=repos.trim().toLowerCase().split(/[\s,]+/).filter(Boolean);
  const changed=done!==state?.autoDone || [...new Set(scope)].sort().join()!==state?.repos.join();
  const preview=state?.preview;
  const count=state?.rows.filter(r=>r.unread).length||0;
  async function run(action:string,args:object={}) {
    setBusy(true);setError("");
    try {
      const result=await call(action,args);
      setState(result);
      if (action!=="preview") {
        setRepos(result.repos.join(", "));setDone(result.autoDone);setMinutes(result.minutes);
      }
      setChoices({});
    } catch (e) {
      setError(e instanceof Error?e.message:String(e));
      if (action==="apply") setState(current=>current && {...current,preview:undefined});
    } finally {setBusy(false);}
  }
  return <>
    <button className="button review-trigger" onClick={()=>{dialog.current?.showModal();void run("status");}}>
      PR reviews {count>0 && <span aria-label={count+" new requests"}>{count}</span>}{(state?.error || state?.warning) && " !"}
    </button>
    <dialog className="task-chat-dialog review-sync" ref={dialog} aria-labelledby="review-title"
      onCancel={event=>{if(busy) event.preventDefault();}}>
      <h2 id="review-title">GitHub review requests</h2>
      <p>{state?.login?"@"+state.login+" · "+(state.enabled?"Every "+state.minutes+" min":"Manual sync"):"Direct requests only · Uses GitHub CLI on this Mac"}</p>
      {state?.success && <p>Last synced {new Date(state.success).toLocaleString()}</p>}
      {state?.warning && <p role="status">{state.warning}</p>}
      <div className="review-scroll"><fieldset disabled={busy}>
        {!preview && <>
          <label>Repositories
            <input placeholder="All accessible repositories" value={repos} onChange={e=>setRepos(e.target.value)}/>
            <small>Separate owner/repository names with commas. Leave empty for all.</small>
          </label>
          <label className="review-check"><input type="checkbox" checked={done} onChange={e=>setDone(e.target.checked)}/>
            Move automatically managed cards to Done on merge or closure
          </label>
          {state?.login && <div className="review-controls">
            <select aria-label="Background interval" value={minutes} onChange={e=>setMinutes(Number(e.target.value))}>
              {[5,15,30,60,240].map(n=><option key={n} value={n}>Every {n} min</option>)}
            </select>
            {(!state.enabled || state.minutes!==minutes) && <button className="button" disabled={changed}
              onClick={()=>void run("schedule",{minutes,enabled:true})}>{state.enabled?"Update interval":"Enable background sync"}</button>}
            {state.enabled && <button className="button" onClick={()=>void run("schedule",{minutes:state.minutes,enabled:false})}>Pause</button>}
          </div>}
          <p>Sync creates or links cards. It never starts an agent or submits a review.</p>
        </>}
        {preview ? <>
          <h3>Preview for @{preview.login}</h3>
          <p>{preview.items.length} requests checked. {preview.items.filter(i=>i.action==="create" && choices[i.row.key]!=="dismiss").length} new cards.</p>
          <div className="review-rows">{preview.items.map(({row,action,identifier,matches})=>
            <div className="review-row" key={row.key}>
              <strong>{row.title}</strong><small>{info(row)}</small>
              {["create","choose","link"].includes(action) ?
                <select aria-label={"Action for "+row.repo+"#"+row.number} value={choices[row.key]??""}
                  onChange={e=>setChoices({...choices,[row.key]:e.target.value})}>
                  {action==="create" && <option value="">Create in {row.status==="Draft"?"Backlog":"Todo"}</option>}
                  {action==="choose" && <option value="">Decide later</option>}
                  {matches.filter(m=>!m.archived).map(m=><option key={m.id} value={action==="link"?"":m.id}>Link {m.identifier} · {m.title}</option>)}
                  <option value="dismiss">Dismiss this PR</option>
                </select>:<small>{actions[action]} {identifier}</small>}
            </div>)}</div>
        </> : state?.login && <div className="review-rows">
          {state.rows.some(r=>r.pending) && <p>Preview to resolve ambiguous matches.</p>}
          {state.rows.map(row=><div key={row.key} className="review-row">
            <strong>{row.unread && <span className="review-new">New · </span>}{row.title}</strong>
            <small>{info(row)}</small>
            <div className="review-controls">
              {row.card && <button className="button" onClick={()=>{dialog.current?.close();onOpen(row.card!);}}>Open {row.card.identifier}</button>}
              {row.unread && <button className="button" onClick={()=>void run("ack",{key:row.key,event:row.event})}>Mark read</button>}
            </div>
          </div>)}
        </div>}
      </fieldset></div>
      {(error || state?.error) && <p role="alert">{error || state?.error}</p>}
      <footer>
        <button className="button" disabled={busy} onClick={()=>dialog.current?.close()}>Close</button>
        {preview ? <>
          <button className="button" disabled={busy} onClick={()=>setState({...state!,preview:undefined})}>Back</button>
          <button className="button primary" disabled={busy} onClick={()=>void run("apply",{repos:scope,autoDone:done,token:preview.token,choices})}>{busy?"Applying…":"Apply sync"}</button>
        </>:<>
          <button className={"button"+(!state?.login || changed?" primary":"")} disabled={busy}
            onClick={()=>void run("preview",{repos:scope,autoDone:done})}>Preview</button>
          {state?.login && <button className="button primary" disabled={busy||changed} onClick={()=>void run("sync")}>{busy?"Checking…":"Sync now"}</button>}
        </>}
      </footer>
    </dialog>
  </>;
}
