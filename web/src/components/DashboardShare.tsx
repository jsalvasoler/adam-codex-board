import { useState } from "react";
import { dashboardShare } from "../api";

export function DashboardShare() {
  const [open, setOpen] = useState(false);
  const [share, setShare] = useState<{ url: string | null; localOnly: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function load(method: "GET" | "POST" | "DELETE") {
    setBusy(true); setError("");
    try { setShare(await dashboardShare(method)); }
    catch (error) { setError(error instanceof Error ? error.message : String(error)); }
    finally { setBusy(false); }
  }
  return <>
    <button type="button" className="button secondary" onClick={() => { setOpen(true); void load("GET"); }}>Share</button>
    {open && <div className="delete-backdrop" onClick={event => { if (event.target === event.currentTarget && !busy) setOpen(false); }}>
      <section className="delete-dialog project-share-dialog" role="dialog" aria-modal="true" aria-labelledby="project-share-title">
        <h2 id="project-share-title">Share Dashboard</h2>
        <p>Anyone with the link can see all project names, statuses, titles and descriptions. Details, conversations, comments and attachments remain private. Editing is disabled.</p>
        {share?.localOnly && <p>Only local preview is available. A shared address has not been configured.</p>}
        {share?.url && <>
          <input readOnly aria-label="Shared link" value={share.url} onFocus={event => event.target.select()} />
          <a href={share.url} target="_blank" rel="noreferrer">Preview read-only page</a>
        </>}
        {error && <p role="alert" className="project-dialog-error">{error}</p>}
        <div className="project-share-actions">
          {!share?.url && <button className="button primary" disabled={busy || !share} onClick={() => void load("POST")}>Enable sharing</button>}
          {share?.url && <>
            <button className="button primary" disabled={busy || share.localOnly} onClick={() => { void navigator.clipboard.writeText(share.url!).then(() => setError("Link copied"), () => setError("Copy failed. Select and copy the link manually.")); }}>Copy link</button>
            <button className="button secondary" disabled={busy} onClick={() => void load("DELETE")}>Revoke access</button>
          </>}
          <button className="button secondary" disabled={busy} onClick={() => setOpen(false)}>Close</button>
        </div>
      </section>
    </div>}
  </>;
}
