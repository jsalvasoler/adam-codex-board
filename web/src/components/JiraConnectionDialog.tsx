import { useEffect, useState, type FormEvent } from "react";

import type { JiraConnection } from "../types";

interface JiraConnectionDialogProps {
  connection: JiraConnection | null;
  saving: boolean;
  error: string | null;
  onClose: () => void;
  onSave: (input: {
    baseUrl: string;
    username: string;
    password: string;
    projects: string[];
  }) => Promise<void>;
}

export function JiraConnectionDialog({
  connection,
  saving,
  error,
  onClose,
  onSave,
}: JiraConnectionDialogProps) {
  const [baseUrl, setBaseUrl] = useState(connection?.baseUrl ?? "http://");
  const [username, setUsername] = useState(connection?.username ?? "");
  const [password, setPassword] = useState("");
  const [projectsText, setProjectsText] = useState(connection?.projects.join(", ") ?? "");

  useEffect(() => {
    setBaseUrl(connection?.baseUrl ?? "http://");
    setUsername(connection?.username ?? "");
    setPassword("");
    setProjectsText(connection?.projects.join(", ") ?? "");
  }, [connection]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await onSave({
      baseUrl: baseUrl.trim(),
      username: username.trim(),
      password,
      projects: projectsText
        .split(/[,，\n]+/)
        .map((project) => project.trim())
        .filter(Boolean),
    });
  }

  return (
    <div
      className="delete-backdrop"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget && !saving) onClose();
      }}
    >
      <form
        className="delete-dialog project-create-dialog jira-connection-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="jira-connection-title"
        onSubmit={(event) => void submit(event)}
        onKeyDown={(event) => {
          if (event.key === "Escape" && !saving) onClose();
        }}
      >
        <h2 id="jira-connection-title">
          {connection?.configured ? "Jira settings" : "Connect Jira"}
        </h2>
        <label>
          <span>{"Jira URL"}</span>
          <input
            autoFocus
            required
            inputMode="url"
            maxLength={2048}
            placeholder="http://jira.internal"
            value={baseUrl}
            onChange={(event) => setBaseUrl(event.target.value)}
          />
        </label>
        {/^http:\/\//i.test(baseUrl.trim()) && (
          <p className="jira-http-warning">
            {"HTTP sends the username and password in cleartext over the network."}
          </p>
        )}
        <label>
          <span>{"Jira projects (name or key, multiple allowed)"}</span>
          <input
            maxLength={2600}
            placeholder="DMARTECH, JP"
            value={projectsText}
            onChange={(event) => setProjectsText(event.target.value)}
          />
        </label>
        <label>
          <span>{"Username / Email"}</span>
          <input
            required={!connection?.configured}
            autoComplete="username"
            maxLength={254}
            placeholder={connection?.configured ? "Leave blank to keep unchanged" : ""}
            value={username}
            onChange={(event) => setUsername(event.target.value)}
          />
        </label>
        <label>
          <span>{"Password / API token"}</span>
          <input
            required={!connection?.configured}
            type="password"
            autoComplete="current-password"
            maxLength={4096}
            placeholder={connection?.configured ? "Leave blank to keep unchanged" : ""}
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
        </label>
        <p>{"For Jira Cloud, use your Atlassian email and API token."}</p>
        {connection?.configured && connection.displayName && (
          <p>{"Current account: "}{connection.displayName}</p>
        )}
        {error && <p className="project-dialog-error" role="alert">{error}</p>}
        <div>
          <button className="button secondary" type="button" disabled={saving} onClick={onClose}>
            {"Cancel"}
          </button>
          <button
            className="button primary"
            type="submit"
            disabled={
              saving
              || !baseUrl.trim()
              || (!username.trim() && !connection?.configured)
              || (!password && !connection?.configured)
            }
          >
            {saving
              ? "Connecting…"
              : connection?.configured
                ? "Save and sync"
                : "Connect and sync"}
          </button>
        </div>
      </form>
    </div>
  );
}
