import { useEffect, useRef, useState } from "react";
import type { ChatActivity } from "../taskConversations";

export interface LinkedChat {
  threadId: string;
  hostId: string;
  cwd: string;
  title?: string;
  parentThreadId?: string;
  managed: boolean;
  reportBack: boolean;
  activity?: ChatActivity;
}

export interface ChatOptions {
  preferred?: { hostId: string; cwd: string };
  presets: {label:string; hostId:string; cwd:string; useWorktree:boolean}[];
  hosts: { id: string; name: string }[];
  partialErrors?: string[];
  chats: LinkedChat[];
}
interface Project { id: string; name: string; cwd: string }
export type ChatTarget = { requestId?: string; hostId: string; projectId: string; cwd: string; useWorktree: boolean; review?: boolean; reportBack: boolean };

export function TaskChatDialog({ options, title, review, onOpen, onClose }: {
  options: ChatOptions;
  title: string;
  review: boolean;
  onOpen: (target: ChatTarget) => Promise<void>;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [reportBack, setReportBack] = useState(false);
  const preferred = options.preferred;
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
    if (!hostId || !options.hosts.some(h => h.id === hostId)) return;
    let active = true;
    setLoading(true);
    window.taskboardPanel!.call<{projects: Project[]}>("chat_projects", {hostId})
      .then(({projects}) => { if (active) setProjects(projects); })
      .catch(e => { if (active) setError(e.message); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [hostId, options.hosts]);
  const request = useRef<{key:string; id:string} | null>(null);
  async function open(target: ChatTarget) {
    setError("");
    setOpening(true);
    const key = JSON.stringify(target);
    if (request.current?.key !== key) request.current = {key, id:crypto.randomUUID()};
    try { await onOpen({...target, requestId:request.current.id}); onClose(); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); setOpening(false); }
  }
  const workspaceKey = (p: Project) => JSON.stringify([p.id, p.cwd]);
  const project = projects.find(p => projectKey ? workspaceKey(p) === projectKey : p.cwd === wanted);
  const missingHost = hostId && !options.hosts.some(h => h.id === hostId);
  return <dialog ref={dialog} className="task-chat-dialog" aria-labelledby="chat-picker-title"
    onCancel={event => { event.preventDefault(); if (!opening) onClose(); }}>
    <h2 id="chat-picker-title">{review ? "Review PR" : "New thread"}</h2>
    <p>{title}</p>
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
    <label className="chat-report-choice">
      <input type="checkbox" checked={reportBack} disabled={opening} onChange={event => setReportBack(event.target.checked)} />
      Report back when finished
    </label>
    <p className="chat-report-help">{reportBack ? "Post one summary on this task, then return to chat only." : "Replies stay in the chat. You can request a summary later."}</p>
    {hostId && !loading && !error && !projects.length && <p>No Codex projects on this host.</p>}
    {error && <p role="alert">{error}</p>}
    <footer>
      <button type="button" className="button" onClick={onClose} disabled={opening}>Cancel</button>
      <button type="button" className="button primary" disabled={!project || opening}
        onClick={() => project && void open({hostId,projectId:project.id,cwd:project.cwd,useWorktree,review,reportBack})}>
        {opening ? "Opening…" : review ? "Start review" : "Create thread"}
      </button>
    </footer>
  </dialog>;
}
