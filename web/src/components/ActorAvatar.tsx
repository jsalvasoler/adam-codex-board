import { useState } from "react";
import codexAgentLogo from "../assets/codex-agent-logo.png";
import type { ActorIdentity } from "../types";

export function ActorAvatar({
  actor,
  className = "",
  title = actor.name,
}: {
  actor: ActorIdentity;
  className?: string;
  title?: string;
}) {
  const [failed, setFailed] = useState<string>();
  const photo = actor.avatarUrl?.trim();
  return (
    <span
      className={`actor-avatar actor-avatar-${actor.type}${className ? ` ${className}` : ""}`}
      aria-hidden="true"
      title={title}
    >
      {actor.type === "agent" ? (
        <img
          className="actor-avatar-image actor-avatar-agent-image"
          src={codexAgentLogo}
          alt=""
        />
      ) : photo && photo !== failed ? (
        <img
          className="actor-avatar-image"
          src={photo}
          key={photo}
          onError={() => setFailed(photo)}
          alt=""
          referrerPolicy="no-referrer"
        />
      ) : Array.from(actor.name.trim())[0] || "?"}
    </span>
  );
}
