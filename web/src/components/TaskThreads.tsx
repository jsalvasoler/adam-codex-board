import { useEffect, useRef, useState } from "react";
import type { ChatActivity } from "../taskConversations";
import { ActivityLabels, activityRank } from "./ChatActivity";
import type { ChatOptions, LinkedChat } from "./TaskChatDialog";

const keyOf = (chat: LinkedChat) => JSON.stringify([chat.hostId, chat.threadId]);
const nameOf = (chat: LinkedChat) => chat.title?.trim() ||
  (chat.activity?.title !== chat.threadId.slice(0, 8) && chat.activity?.title) || "Untitled thread";
const message = (error: unknown) => error instanceof Error ? error.message : String(error);

type Change = { reportBack?: boolean; adopt?: boolean; readTurnId?: string };

export function reportTitle(options: ChatOptions | undefined, hostId: string, threadId: string) {
  const host = options?.hosts.find(h => h.id === hostId)?.name || hostId;
  const chats = options?.chats ?? [];
  const chat = chats.find(c => c.hostId === hostId && c.threadId === threadId);
  const title = chat && nameOf(chat);
  if (!title || title === "Untitled thread") return `Thread ${threadId.slice(-8)} · ${host}`;
  const matches = chats.filter(c => nameOf(c) === title);
  if (matches.length === 1) return title;
  const sameHost = matches.filter(c => c.hostId === hostId);
  return sameHost.length > 1 ? `${title} · ${host} · ${threadId.slice(-8)}` : `${title} · ${host}`;
}

export function TaskThreads({ onOptions, taskId, revision, activity, onActivityChange, onNew, opening }: {
  onOptions?: (data: {taskId: string; options: ChatOptions}) => void;
  taskId: string;
  revision: number;
  activity?: ChatActivity[];
  onActivityChange: (chats: ChatActivity[]) => void;
  onNew: (review: boolean) => void;
  opening: boolean;
}) {
  const [options, setOptions] = useState<ChatOptions>();
  const [expanded, setExpanded] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const lastRetry = useRef(0);
  const list = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const fullScan = retry !== lastRetry.current;
    lastRetry.current = retry;
    let active = true;
    let pending = false;
    const fetch = (args = {}) => window.taskboardPanel!.call<ChatOptions>("task_chat_options", {taskId, ...args});
    function show(next: ChatOptions) {
      if (!active) return;
      onOptions?.({taskId, options:next});
      // Preserve row positions during refreshes, even if a fork becomes managed.
      setOptions(previous => {
        if (!previous) return next;
        const remaining = new Map(next.chats.map(chat => [keyOf(chat), chat]));
        const ordered: LinkedChat[] = [];
        for (const old of previous.chats) {
          const chat = remaining.get(keyOf(old));
          if (chat) ordered.push(chat);
          remaining.delete(keyOf(old));
        }
        return {...next, chats: [...ordered, ...remaining.values()]};
      });
    }
    async function refresh(cachedOnly = false) {
      if (pending) return;
      pending = true;
      setRefreshing(true);
      if (!cachedOnly) setError("");
      try {
        const cached = await fetch();
        show(cached);
        if (cachedOnly) return;
        if (!active || !cached.chats.length) return;
        show(await fetch({refreshNames:true}));
        if (active) show(await fetch(fullScan ? {discoverForks:true,fullScan:true} : {discoverForks:true}));
      } catch (e) {
        if (active) setError(message(e));
      } finally {
        pending = false;
        if (active) setRefreshing(false);
      }
    }
    void refresh();
    // External dispatches update the local index. Avoid periodic host scans.
    const check = () => { if (!document.hidden) void refresh(true); };
    const timer = window.setInterval(check, 30_000);
    document.addEventListener("visibilitychange", check);
    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
    };
  }, [taskId, revision, retry, onOptions]);

  async function act(chat: LinkedChat, change?: Change) {
    setBusy(true);
    setError("");
    const target = {taskId, hostId:chat.hostId, threadId:chat.threadId};
    try {
      if (!change) {
        await window.taskboardPanel!.call("open_board_task_chat", {
          ...target, readTurnId:chat.activity?.unread ? chat.activity.turnId : undefined,
        });
      } else {
        const result = await window.taskboardPanel!.call<ChatOptions>("set_chat_options", {...target,...change});
        onActivityChange(result.chats.flatMap(item => item.activity ? [item.activity] : []));
        setOptions(old => old && {...old, chats:old.chats.map(item =>
          result.chats.find(entry => keyOf(entry) === keyOf(item)) ?? item)});
      }
      setExpanded(undefined);
    } catch (e) { setError(message(e)); }
    finally { setBusy(false); }
  }

  const chats = (options?.chats ?? []).map(chat => {
    const live = activity?.find(a => a.threadId === chat.threadId && a.hostId === chat.hostId);
    return live ? {...chat, activity:live, managed:live.managed ?? chat.managed,
      reportBack:live.reportBack ?? chat.reportBack} : chat;
  });
  const disabled = opening || busy;
  return <section className="task-threads" aria-label="Threads">
    <div className="thread-heading">
      <h2>Threads {options && <span>{chats.length}</span>}</h2>
      <button type="button" className="thread-refresh" aria-label="Refresh threads" title="Refresh threads"
        disabled={refreshing || disabled} onClick={() => setRetry(value => value + 1)}>
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
          <path d="M13.5 7A5.6 5.6 0 1 0 13 10M13.5 2v5H9"/>
        </svg>
      </button>
      <button type="button" className="button primary" disabled={disabled} onClick={() => onNew(false)}>
        <span aria-hidden="true">＋ </span>New thread
      </button>
    </div>
    {!chats.length && <p role="status">{options ? "No threads yet" : refreshing ? "Loading threads…" : "Threads unavailable"}</p>}
    {!!chats.length && <div className="thread-list" ref={list} onKeyDown={e => {
      if (expanded && e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        list.current?.querySelector<HTMLButtonElement>('[aria-expanded="true"]')?.focus();
        setExpanded(undefined);
      }
    }}>
      {chats.map((chat,index) => {
        const key = keyOf(chat);
        const name = nameOf(chat);
        const host = options?.hosts.find(h => h.id === chat.hostId)?.name.split(" · ")[0] || chat.hostId;
        const parent = chats.find(c => c.hostId === chat.hostId && c.threadId === chat.parentThreadId);
        const duplicate = chats.some(c => c !== chat && c.hostId === chat.hostId && nameOf(c) === name);
        const live = chat.activity;
        const shown = expanded === key;
        return <div key={key} className="thread-row" role="group" aria-label={name}>
          <button type="button" className="thread-open" disabled={disabled} onClick={() => void act(chat)}
            title={[name,host,chat.cwd,chat.threadId].join("\n")}>
            <strong>{name}</strong>
            <span className="thread-meta">
              {live && activityRank(live)<4 ? <ActivityLabels chats={[live]} /> :
                <span>{live?.state==="failed" ? "Run failed" : live?.turnId ? "Completed" : "Idle"}</span>}
              <span>{host}</span>
              {!chat.managed && <span>Linked only</span>}
              {chat.reportBack && <span>Report on</span>}
            </span>
            {duplicate && <span className="thread-subtitle">#{index+1} · {chat.cwd?.split("/").filter(Boolean).slice(-2).join("/") || host}</span>}
            {chat.parentThreadId && <span className="thread-subtitle">{parent ? "From "+nameOf(parent) : "Fork"}</span>}
            {live?.preview && <span className="thread-preview">{live.preview}</span>}
          </button>
          <button type="button" className="thread-more" aria-label={"Options for "+name} aria-expanded={shown}
            disabled={disabled} onClick={e => {
              setExpanded(shown ? undefined : key);
              const row = e.currentTarget.parentElement;
              if (!shown) requestAnimationFrame(() => row?.scrollIntoView?.({block:"nearest"}));
            }}>•••</button>
          {shown && <div className="thread-actions">
            {chat.managed ? <label><input type="checkbox" checked={chat.reportBack} disabled={disabled}
              onChange={e => void act(chat,{reportBack:e.target.checked})}/>Report back when finished</label> :
              <button type="button" className="button" disabled={disabled} onClick={() => void act(chat,{adopt:true})}>Manage chat</button>}
            {live?.unread && live.turnId && <button type="button" className="button" disabled={disabled}
              onClick={() => void act(chat,{readTurnId:live.turnId})}>Mark as read</button>}
            <small>{chat.cwd} · {chat.threadId}</small>
          </div>}
        </div>;
      })}
    </div>}
    {options?.partialErrors?.map(text => <p role="status" key={text}>{text}</p>)}
    {error && <p role="alert">{error}</p>}
    <button className="button thread-review" type="button" disabled={disabled} onClick={() => onNew(true)}>Review PR…</button>
  </section>;
}
