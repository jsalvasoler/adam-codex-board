import { useEffect, useRef, useState } from "react";

export interface ChatOptions {
  preferred?: { hostId: string; cwd: string };
  presets: {label:string; hostId:string; cwd:string; useWorktree:boolean}[];
  hosts: { id: string; name: string }[];
  partialErrors?: string[];
  chats: { threadId: string; hostId: string; cwd: string; title?: string; parentThreadId?: string }[];
}
interface Project { id: string; name: string; cwd: string }
export type ChatTarget = { hostId: string; threadId: string } | { hostId: string; projectId: string; cwd: string; useWorktree: boolean; review?: boolean };

export function TaskChatDialog({ taskId, options: initialOptions, title, review, newChat, onOpen, onClose }: {
  taskId: string;
  options: ChatOptions;
  title: string;
  review: boolean;
  newChat: boolean;
  onOpen: (target: ChatTarget) => Promise<void>;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [creating, setCreating] = useState(newChat);
  const [options, setOptions] = useState(initialOptions);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState("");
  const refresh = useRef<() => void>(() => {});
  useEffect(() => {
    if (creating) return;
    let active = true;
    let pending = false;
    async function refreshList() {
      if (pending || document.hidden) return;
      pending = true;
      setRefreshing(true);
      try {
        const named = await window.taskboardPanel!.call<ChatOptions>("task_chat_options", {taskId, refreshNames:true});
        if (!active) return;
        setOptions(named);
        const latest = await window.taskboardPanel!.call<ChatOptions>("task_chat_options", {taskId, discoverForks:true});
        if (active) { setOptions(latest); setRefreshError(""); }
      } catch (e) {
        if (active) setRefreshError(e instanceof Error ? e.message : String(e));
      } finally {
        pending = false;
        if (active) setRefreshing(false);
      }
    }
    refresh.current = refreshList;
    void refreshList();
    const timer = window.setInterval(refreshList, 30_000);
    document.addEventListener("visibilitychange", refreshList);
    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refreshList);
    };
  }, [taskId, creating]);
  const preferred = initialOptions.preferred;
  const [hostId, setHostId] = useState(preferred?.hostId ?? "");
  const [wanted, setWanted] = useState(preferred?.cwd ?? "");
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectKey, setProjectKey] = useState("");
  const [useWorktree, setUseWorktree] = useState(!review);
  const [loading, setLoading] = useState(false);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => {
    if (!creating || !hostId || !options.hosts.some(h => h.id === hostId)) return;
    let active = true;
    setLoading(true);
    window.taskboardPanel!.call<{projects: Project[]}>("chat_projects", {hostId})
      .then(({projects}) => { if (active) setProjects(projects); })
      .catch(e => { if (active) setError(e.message); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [hostId, creating]);
  async function open(target: ChatTarget) {
    setError("");
    setOpening(true);
    try { await onOpen(target); onClose(); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); setOpening(false); }
  }
  const workspaceKey = (p: Project) => JSON.stringify([p.id, p.cwd]);
  const project = projects.find(p => projectKey ? workspaceKey(p) === projectKey : p.cwd === wanted);
  const missingHost = hostId && !options.hosts.some(h => h.id === hostId);
  return <dialog ref={dialog} className="task-chat-dialog" aria-labelledby="chat-picker-title"
    onCancel={event => { event.preventDefault(); if (!opening) onClose(); }}>
    <h2 id="chat-picker-title">{creating ? (review ? "Review PR" : "New thread") : "Linked chats"}</h2>
    <p>{title}</p>
    {creating ? <>
      <div style={{display:"flex", gap:8, flexWrap:"wrap"}}>
        {options.presets.map(p => <button key={p.label} className="button" type="button" disabled={opening}
          onClick={() => {
            if (hostId !== p.hostId) setProjects([]);
            setHostId(p.hostId); setWanted(p.cwd); setProjectKey(""); setError(""); setUseWorktree(p.useWorktree);
          }}>{p.label}</button>)}
      </div>
      {missingHost && <p role="alert">Saved host unavailable. Choose a host.</p>}
      {!missingHost && wanted && !project && !loading && projects.length > 0 && <p role="alert">Saved checkout unavailable. Choose a project.</p>}
      <label>Host<select aria-label="Host" value={hostId} disabled={opening} onChange={e => {
        setProjects([]); setWanted(""); setProjectKey(""); setError(""); setHostId(e.target.value);
      }}>
        <option value="" disabled>Choose a host</option>
        {options.hosts.map(h => <option key={h.id} value={h.id}>{h.name}</option>)}
      </select></label>
      <label>Codex project<select aria-label="Codex project" value={project ? workspaceKey(project) : ""} disabled={!hostId || loading || opening} onChange={e => setProjectKey(e.target.value)}>
        <option value="" disabled>{loading ? "Loading projects…" : "Choose a project"}</option>
        {projects.map(p => <option key={workspaceKey(p)} value={workspaceKey(p)}>{p.name} · {p.cwd}</option>)}
      </select></label>
      <label>Working directory<select aria-label="Working directory" value={useWorktree ? "new" : "existing"} disabled={opening}
        onChange={e => setUseWorktree(e.target.value === "new")}>
        <option value="new">New Git worktree</option>
        <option value="existing">Existing project folder</option>
      </select></label>
      {hostId && !loading && !error && !projects.length && <p>No Codex projects on this host.</p>}
    </> : <>
      <div className="linked-chat-list">
        {options.chats.map(chat => {
          const parent = chat.parentThreadId && options.chats.find(other =>
            other.hostId === chat.hostId && other.threadId === chat.parentThreadId);
          const host = options.hosts.find(entry => entry.id === chat.hostId);
          return <button key={chat.hostId + chat.threadId} type="button" className="linked-chat-row"
            title={chat.cwd} disabled={opening} onClick={() => void open({hostId:chat.hostId, threadId:chat.threadId})}>
            <strong>{chat.title || (refreshing ? "Loading chat name…" : "Chat name unavailable")}</strong>
            <span>{host?.name || chat.hostId} · {chat.threadId.slice(-8)}</span>
            {chat.parentThreadId && <span>From {parent && parent.title || chat.parentThreadId.slice(-8)}</span>}
          </button>;
        })}
      </div>
      {!options.chats.length && <p role="status">{refreshing ? "Checking linked chats…" : "No linked chats yet."}</p>}
      {options.partialErrors?.map(message => <p role="status" key={message}>{message}</p>)}
      {refreshError && <p role="alert">{refreshError}</p>}
    </>}
    {error && <p role="alert">{error}</p>}
    <footer><button type="button" className="button" onClick={onClose} disabled={opening}>{creating ? "Cancel" : "Close"}</button>
      {!creating && <button type="button" className="button" disabled={refreshing || opening} onClick={() => refresh.current()}>{refreshing ? "Refreshing…" : "Refresh"}</button>}
      {creating ? <button type="button" className="button primary" disabled={!project || opening}
        onClick={() => project && void open({hostId,projectId:project.id,cwd:project.cwd,useWorktree,review})}>{opening ? "Opening…" : review ? "Start review" : "Create thread"}</button>
        : <button type="button" className="button primary" disabled={opening} onClick={() => setCreating(true)}>New chat…</button>}
    </footer>
  </dialog>;
}
