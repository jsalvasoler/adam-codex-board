import { useState, type Ref } from "react";
import type { Task } from "../types";
import type { ChatActivity } from "../taskConversations";
import { ActivityLabels, activityRank } from "./ChatActivity";
import type { ReviewRow, reviewFlagsFor } from "./ReviewSync";

const sections = [
  ["input","Needs your input"],
  ["result","Unread results"],
  ["request","New review requests"],
  ["working","Working independently"],
  ["waiting","Waiting on others"],
  ["unknown","Status unavailable"],
] as const;
type Section = typeof sections[number][0];
type Entry = {task:Task; chats:ChatActivity[]; requests:ReviewRow[]};

export function attentionGroups(tasks:Task[], activity:Record<string,ChatActivity[]>,
  reviews:ReturnType<typeof reviewFlagsFor>, offline=false) {
  const groups:Record<Section,Entry[]> = {input:[],result:[],request:[],working:[],waiting:[],unknown:[]};
  for (const task of tasks) {
    const chats=(activity[task.id] ?? []).filter(chat=>activityRank(chat)<4)
      .map(chat=>offline ? {...chat,state:"unknown" as const} : chat)
      .sort((a,b)=>activityRank(a)-activityRank(b));
    const requests=reviews[task.id]?.requests ?? [];
    const key = chats.some(c=>c.state==="input") ? "input"
      : chats.some(c=>c.unread) ? "result"
      : requests.length ? "request"
      : chats.some(c=>c.state==="working") ? "working"
      : task.status==="in_review" ? "waiting"
      : chats.length ? "unknown" : null;
    if (key) groups[key].push({task,chats,requests});
  }
  return {groups,count:groups.input.length+groups.result.length+groups.request.length};
}

// A newer result may arrive while the user is opening a chat.
export function markResultRead(current:Record<string,ChatActivity[]>, taskId:string, seen:ChatActivity) {
  if (!seen.turnId || !current[taskId]) return current;
  return {...current,[taskId]:current[taskId].map(item=>
    item.hostId===seen.hostId && item.threadId===seen.threadId && item.turnId===seen.turnId
      ? {...item,unread:false} : item)};
}

export function AttentionView({scrollRef,groups:{groups,count},onTask,onChat,onReview,offline,reviewError}:{
  scrollRef?:Ref<HTMLDivElement>;
  groups:ReturnType<typeof attentionGroups>;
  onTask:(task:Task)=>void;
  onChat:(taskId:string,chat:ChatActivity,markOnly:boolean)=>Promise<void>;
  onReview:(row:ReviewRow)=>Promise<void>;
  offline:boolean;
  reviewError?:string;
}) {
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  async function act(action:()=>Promise<void>) {
    setBusy(true);
    setError("");
    try { await action(); }
    catch (e) { setError(e instanceof Error ? e.message : "Could not update attention. Please retry."); }
    finally { setBusy(false); }
  }
  return <div ref={scrollRef} className="attention-view" aria-label="Task attention" role="region">
    <div className="attention-content">
      <h1>Attention</h1>
      <p role="status">{offline ? "Reconnecting. Showing saved results." :
        count ? `${count} ${count===1?"task needs":"tasks need"} your attention` :
        "No pending input, unread results or new review requests."}</p>
      {reviewError && <p>Review requests may be out of date. Check PR reviews.</p>}
      {error && <p role="alert">{error}</p>}
      {sections.map(([key,label])=>groups[key].length>0 && <section key={key} aria-label={label} data-group={key}>
        <h2>{label} <span>{groups[key].length}</span></h2>
        <div className="attention-list">
          {groups[key].map(({task,chats,requests})=><article key={task.id}>
            <button type="button" className="attention-task" onClick={()=>onTask(task)}>
              <span>{task.externalKey || task.identifier}</span>
              <strong>{task.title}</strong>
              {task.status==="in_review" && key!=="waiting" && <small>Waiting on others</small>}
              <span aria-hidden="true">›</span>
            </button>
            {chats.map(chat=>{
              const name=chat.title || chat.threadId.slice(-8);
              const host=chat.hostId==="local" ? "This Mac" : chat.hostId;
              const duplicate=chats.some(c=>c!==chat && c.hostId===chat.hostId && c.title===chat.title);
              const source=host+(duplicate ? " · "+chat.threadId.slice(-8) : "");
              const preview=chat.state==="input" || chat.unread ? chat.preview : undefined;
              return <div className="attention-row" key={JSON.stringify([chat.hostId,chat.threadId])}>
                <button className="attention-chat" type="button" disabled={busy}
                  onClick={()=>void act(()=>onChat(task.id,chat,false))} title={`Open ${name} · ${source}`}>
                  <span className="attention-line">
                    <ActivityLabels chats={[chat]}/>
                    {chat.unread && chat.state==="input" && <small>Unread</small>}
                    <strong>{name}</strong><small>{source}</small>
                  </span>
                  {preview && <span className="attention-preview">{preview}</span>}
                </button>
                {chat.unread && chat.turnId && <button className="button" type="button" disabled={busy}
                  aria-label={`Mark result read · ${name} · ${source}`}
                  onClick={()=>void act(()=>onChat(task.id,chat,true))}>Mark read</button>}
              </div>;
            })}
            {requests.map(row=><div className="attention-row" key={row.key}>
              <button type="button" className="attention-chat" onClick={()=>onTask(task)}>
                <span className="attention-line"><span className="activity-label"><i className="task-unread-dot"/>Review requested</span>
                  <strong>{row.repo}#{row.number}</strong><small>{row.status}</small></span>
                {row.title!==task.title && <span className="attention-preview">{row.title}</span>}
              </button>
              <button className="button" type="button" disabled={busy}
                aria-label={`Mark review request read · ${row.repo}#${row.number}`}
                onClick={()=>void act(()=>onReview(row))}>Mark read</button>
            </div>)}
          </article>)}
        </div>
      </section>)}
    </div>
  </div>;
}
