import type { ChatActivity, TaskCardPresentation } from "../taskConversations";

export function activityRank(activity?: ChatActivity) {
  if (activity?.state === "input") return 0;
  if (activity?.unread) return 1;
  if (activity?.state === "working") return 2;
  if (activity?.state === "unknown") return 3;
  return 4;
}

export function ActivityLabels({ chats }: { chats: ChatActivity[] }) {
  const working = chats.filter(chat => chat.state === "working").length;
  const waiting = chats.filter(chat => chat.state === "input").length;
  const results = chats.filter(chat => chat.unread && chat.state !== "input");
  const failed = results.filter(chat => chat.state === "failed").length;
  const ready = results.length - failed;
  const unknown = chats.some(chat => chat.state === "unknown");
  return <>
    {waiting > 0 && <span className="activity-label needs-input">
      <i className={chats.some(chat => chat.state === "input" && chat.unread) ? "task-unread-dot" : "activity-input-dot"} />
      {waiting > 1 ? waiting + " need input" : "Needs input"}
    </span>}
    {failed > 0 && <span className="activity-label has-failed">
      <i className="task-unread-dot" />
      {failed > 1 ? failed + " runs failed" : "Run failed"}
    </span>}
    {ready > 0 && <span className="activity-label has-result">
      <i className="task-unread-dot" />
      {ready > 1 ? ready + " new results" : "New result"}
    </span>}
    {working > 0 && <span className="activity-label is-working">
      {working > 1 ? working + " agents working" : "Agent working"}
    </span>}
    {unknown && <span className="activity-label is-unknown">Status unknown</span>}
  </>;
}

export function ChatActivityButton({ activity, detail = false }: {
  activity?: TaskCardPresentation["linkedActivity"];
  detail?: boolean;
}) {
  if (!activity) return null;
  const visible = activity.chats.filter(chat => activityRank(chat) < 4);
  if (!visible.length && !activity.review) return null;
  const titles = visible.map(chat => chat.title || chat.threadId.slice(-8)).join(", ");
  return <>
    {activity.review && <span className="chat-activity-labels" title="GitHub review status">
      <span className="activity-label">{activity.review.unread && <i className="task-unread-dot" />}
        {activity.review.unread ? "Review requested · " : "PR · "}{activity.review.status}
      </span>
    </span>}
    {visible.length>0 && <button type="button" className="chat-activity-button" title={"Linked chats · " + titles}
    onKeyDown={event => event.stopPropagation()}
    onClick={event => {event.stopPropagation(); activity.open();}}>
    <ActivityLabels chats={visible} />
    {detail && <span className="activity-chat-names">{titles}</span>}
  </button>}
  </>;
}
