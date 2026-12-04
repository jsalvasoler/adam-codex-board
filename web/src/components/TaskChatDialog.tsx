import { useEffect, useRef, useState } from "react";

export interface ChatOptions {
  hosts: { id: string; name: string }[];
  chats: { threadId: string; hostId: string; cwd: string; projectName?: string }[];
}
interface Project { id: string; name: string; cwd: string }
export type ChatTarget = { hostId: string; threadId: string } | { hostId: string; projectId: string; cwd: string; useWorktree: boolean };

export function TaskChatDialog({ options, title, newChat, onOpen, onClose }: {
  options: ChatOptions;
  title: string;
  newChat: boolean;
  onOpen: (target: ChatTarget) => Promise<void>;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [creating, setCreating] = useState(newChat || !options.chats.length);
  const [hostId, setHostId] = useState("");
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectKey, setProjectKey] = useState("");
  const [useWorktree, setUseWorktree] = useState(true);
  const [loading, setLoading] = useState(false);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => {
    if (!hostId) return;
    let active = true;
    setLoading(true);
    window.taskboardPanel!.call<{projects: Project[]}>("chat_projects", {hostId})
      .then(({projects}) => { if (active) setProjects(projects); })
      .catch(e => { if (active) setError(e.message); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [hostId]);
  async function open(target: ChatTarget) {
    setError("");
    setOpening(true);
    try { await onOpen(target); onClose(); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); setOpening(false); }
  }
  const workspaceKey = (p: Project) => JSON.stringify([p.id, p.cwd]);
  const project = projects.find(p => workspaceKey(p) === projectKey);
  return <dialog ref={dialog} className="task-chat-dialog" aria-labelledby="chat-picker-title"
    onCancel={event => { event.preventDefault(); if (!opening) onClose(); }}>
    <h2 id="chat-picker-title">{creating ? "Start a task chat" : "Task chats"}</h2>
    <p>{title}</p>
    {creating ? <>
      <label>Host<select aria-label="Host" value={hostId} disabled={opening} onChange={e => {
        setProjects([]); setProjectKey(""); setError(""); setHostId(e.target.value);
      }}>
        <option value="" disabled>Choose a host</option>
        {options.hosts.map(h => <option key={h.id} value={h.id}>{h.name}</option>)}
      </select></label>
      <label>Codex project<select aria-label="Codex project" value={projectKey} disabled={!hostId || loading || opening} onChange={e => setProjectKey(e.target.value)}>
        <option value="" disabled>{loading ? "Loading projects…" : "Choose a project"}</option>
        {projects.map(p => <option key={workspaceKey(p)} value={workspaceKey(p)}>{p.name} · {p.cwd}</option>)}
      </select></label>
      <label>Working directory<select aria-label="Working directory" value={useWorktree ? "new" : "existing"} disabled={opening}
        onChange={e => setUseWorktree(e.target.value === "new")}>
        <option value="new">New Git worktree</option>
        <option value="existing">Existing project folder</option>
      </select></label>
      {hostId && !loading && !error && !projects.length && <p>No Codex projects on this host.</p>}
    </> : options.chats.map(c => <button key={c.hostId + c.threadId} type="button" className="button"
      disabled={opening} onClick={() => void open({hostId:c.hostId,threadId:c.threadId})}>
      {options.hosts.find(h => h.id === c.hostId)?.name || c.hostId} · {c.cwd} · {c.threadId.slice(-8)}
    </button>)}
    {error && <p role="alert">{error}</p>}
    <footer><button type="button" className="button" onClick={onClose} disabled={opening}>Cancel</button>
      {creating ? <button type="button" className="button primary" disabled={!project || opening}
        onClick={() => project && void open({hostId,projectId:project.id,cwd:project.cwd,useWorktree})}>{opening ? "Opening…" : "Start chat"}</button>
        : <button type="button" className="button primary" disabled={opening} onClick={() => setCreating(true)}>New chat…</button>}
    </footer>
  </dialog>;
}
