import { editDecision, type EditBaseline } from "../taskEdits";
import { savePanelFiles, readPanelFile } from "../nativeAttachments";
import { TaskPullRequests } from "./TaskPullRequests";
import { locale } from "../i18n";
import type { ChatOptions } from "./TaskChatDialog";
import { TaskThreads, reportTitle } from "./TaskThreads";
import type { ChatActivity, TaskCardPresentation } from "../taskConversations";
import { ChatActivityButton } from "./ChatActivity";
import { agentPlatformLabel, sessionResumeCommand } from "../agentSessions";
import {
  appendUnreferencedAttachments,
  resolveInlineAttachments,
  uploadInlineAttachments,
} from "../inlineAttachments";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
} from "react";
import { taskboardStorage } from "../storage";
import {
  ApiError,
  attachmentDownloadUrl,
  createComment,
  deleteComment,
  getTask,
  listAttachments,
  listComments,
  listTaskActivities,
  resolveTaskboardUrl,
  uploadAttachment,
  uploadCommentAttachment,
  updateComment,
} from "../api";
import {
  taskPriorityLabel,
  taskStatusLabel,
} from "../i18n";
import { TASK_PRIORITIES, TASK_STATUSES } from "../types";
import type {
  ActorIdentity,
  AgentPlatform,
  Attachment,
  Comment,
  CodexThreadBinding,
  DevelopmentContext,
  DevelopmentScan,
  IssueRelationOrigin,
  IssueRelationType,
  Recurrence,
  Task,
  TaskChangeActivity,
  TaskDraft,
  TaskPriority,
  TaskRelationSummary,
  TaskStatus,
} from "../types";
import {
  CODEX_AGENT_ACTOR,
  actorKey,
  assigneeTargetForActor,
} from "../actors";
import { ActorAvatar } from "./ActorAvatar";
import { STATUS_DETAILS } from "./BoardColumn";
import { LabelPicker } from "./LabelPicker";
import { LinearIcon } from "./LinearIcon";
import {
  AttachmentIcon,
  BlockingRelationIcon,
  BranchIcon,
  CodexResumeIcon,
  ConversationIcon,
  DeleteIcon,
  DueDateIcon,
  EditIcon,
  LabelIcon,
  MoreIcon,
  NewConversationIcon,
  PriorityIcon,
  ProjectIcon,
  RecurrenceIcon,
  RelationIcon,
  StatusIcon,
} from "./SemanticIcons";
import {
  createInlineMediaSegments,
  inlineMediaFiles,
  inlineMediaImages,
  inlineMediaText,
  serializeInlineMedia,
  type InlineMediaSegment,
} from "../documentModel";
import { InlineMediaComposer, type InlineMediaComposerHandle } from "./InlineMediaComposer";
import {
  IssueParentLink,
  IssueRelationSidebar,
  IssueSubIssues,
  type RelationMutationResult,
} from "./IssueRelations";
import { TaskPropertyPicker } from "./TaskPropertyPicker";
import { buildIssueUrl } from "../issueRoute";
import { postEmbeddedHostMessage } from "../embeddedHost.mjs";
import copyIdIcon from "../assets/figma-taskboard/copy-id.svg";
import copyLinkIcon from "../assets/figma-taskboard/copy-link.svg";
import { DescriptionDocument } from "./DescriptionDocument";

type TaskDetailError = string;

interface TaskDetailProps {
  projectOptions: { id: string; label: string }[];
  onSelectProject: (task: Task, projectId: string) => Promise<Task>;
  onCreateProject: (name: string) => Promise<string>;
  task: Task;
  tasks: Task[];
  referenceTasks: Task[];
  currentUser: ActorIdentity;
  availableLabels: string[];
  developmentScan: DevelopmentScan;
  developmentScanLoading: boolean;
  commentsRevision: number;
  attachmentsRevision: number;
  onCreateLabel: (label: string) => Promise<void>;
  onDeleteLabel: (label: string) => Promise<void>;
  onCreateChild: (parent: Task) => void;
  onUpdate: (task: Task, changes: Partial<TaskDraft>) => Promise<Task>;
  onOpenTask: (task: TaskRelationSummary) => void;
  onAddRelation: (
    task: Task,
    type: IssueRelationType,
    relatedTaskId: string,
    origin?: IssueRelationOrigin,
  ) => Promise<RelationMutationResult>;
  onRemoveRelation: (
    task: Task,
    type: IssueRelationType,
    relatedTaskId: string,
    origin?: IssueRelationOrigin,
  ) => Promise<RelationMutationResult>;
  onOpenThread: (binding: CodexThreadBinding) => void;
  onOpenLegacyLocalThread: (threadId: string) => void;
  linkedActivity?: TaskCardPresentation["linkedActivity"];
  onActivityChange: (chats: ChatActivity[]) => void;
  threadRevision: number;
  onNewChat?: (task: Task, review?: boolean) => void;
  onOpenInThread: (task: Task) => void;
  onDiscussComment: (task: Task, commentId: string) => Promise<void>;
  onCopy: (text: string, announcement: string) => void;
  openingThread: boolean;
  onError: (message: TaskDetailError | null) => void;
}

function messageFor(error: unknown): TaskDetailError {
  if (error instanceof ApiError) return error.message;
  if (error instanceof Error) return error.message;
  return "The action could not be completed. Try again.";
}

function issueMessageFor(error: unknown): TaskDetailError {
  if (error instanceof ApiError && error.code === "VERSION_CONFLICT") {
    return "This issue changed elsewhere. Refresh and try again.";
  }
  return messageFor(error);
}

function exactTime(value: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(value));
}

function relativeTime(value: string, locale: string): string {
  const seconds = Math.round((new Date(value).getTime() - Date.now()) / 1000);
  const formatter = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  if (Math.abs(seconds) < 60) return formatter.format(seconds, "second");
  const minutes = Math.round(seconds / 60);
  if (Math.abs(minutes) < 60) return formatter.format(minutes, "minute");
  const hours = Math.round(minutes / 60);
  if (Math.abs(hours) < 24) return formatter.format(hours, "hour");
  const days = Math.round(hours / 24);
  if (Math.abs(days) < 30) return formatter.format(days, "day");
  return new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" }).format(new Date(value));
}

function resizeTextarea(element: HTMLTextAreaElement | null) {
  if (!element) return;
  element.style.height = "0px";
  element.style.height = `${element.scrollHeight}px`;
}

async function downloadAttachmentFile(attachment: Attachment) {
  const host = new URL(document.baseURI).searchParams.get("host");
  if (host === "codex" && window.parent !== window) {
    postEmbeddedHostMessage({
      type: "taskboard:open-attachment",
      payload: {
        attachmentId: attachment.id,
        filename: attachment.filename,
      },
    });
    return;
  }

  const response = window.taskboardPanel
    ? new Response(await readPanelFile(attachment.id))
    : await fetch(resolveTaskboardUrl(attachmentDownloadUrl(attachment)));
  if (!response.ok) {
    throw new ApiError(response.status, await response.json().catch(() => ({})));
  }
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement("a");
  link.href = url;
  link.download = attachment.filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function contextValue(context: DevelopmentContext | null): string {
  return context ? JSON.stringify(context) : "";
}

function contextLabel(
  context: DevelopmentContext,
): string {
  if (context.type === "branch") return context.branch;
  const folder = context.path.split(/[\\/]/).filter(Boolean).at(-1) ?? context.path;
  return `${context.branch ?? "detached"} · ${folder}`;
}

const ACTIVITY_FIELD_LABELS: Record<string, string> = {
  projectId: "project",
  title: "title",
  description: "description",
  status: "status",
  priority: "priority",
  labels: "labels",
  assignee: "assignee",
  developmentContext: "development context",
  startDate: "start date",
  dueDate: "due date",
  recurrence: "recurrence",
  archivedAt: "archive status",
  relation: "relation",
};

const RELATION_LABELS: Record<IssueRelationType, string> = {
  parent: "Parent issue",
  blocks: "Blocks",
  blocked_by: "Blocked by",
  related: "Related issue",
};

function activityValue(
  field: string,
  value: unknown,
  locale: string,
): string {
  if (field === "archivedAt") {
    return typeof value === "string"
      ? `Archived (${exactTime(value, locale)})`
      : "Not archived";
  }
  if (value === null || value === "") return "Not set";
  if (field === "status" && typeof value === "string" && value in STATUS_DETAILS) {
    return taskStatusLabel(value as TaskStatus);
  }
  if (field === "priority" && typeof value === "string" && TASK_PRIORITIES.includes(value as TaskPriority)) {
    return taskPriorityLabel(value as TaskPriority);
  }
  if (field === "labels" && Array.isArray(value)) {
    return value.length > 0
      ? value.join(", ")
      : "No labels";
  }
  if (field === "assignee" && typeof value === "object") {
    const actor = value as ActorIdentity;
    return `${actor.name} @${actor.id}`;
  }
  if (field === "developmentContext" && typeof value === "object") {
    const context = value as { type: string; branch?: string | null; path?: string | null };
    if (context.type === "branch") return context.branch ?? "Not set";
    const folder = context.path?.split(/[\\/]/).filter(Boolean).at(-1);
    return `${context.branch ?? "detached"}${folder ? ` · ${folder}` : ""}`;
  }
  if (field === "recurrence" && typeof value === "object") {
    const recurrence = value as Recurrence;
    const units: Record<Recurrence["unit"], string> = {
      day: "day",
      week: "week",
      month: "month",
      year: "year",
    };
    const unit = units[recurrence.unit];
    return `Every ${recurrence.interval === 1 ? "" : `${recurrence.interval} `}${unit}${recurrence.interval === 1 ? "" : "s"}`;
  }
  if (field === "relation" && typeof value === "object") {
    const relation = value as {
      type: IssueRelationType;
      identifier: string;
      externalKey?: string | null;
      title: string;
    };
    const label = RELATION_LABELS[relation.type];
    return `${label} ${relation.externalKey ?? relation.identifier} · ${relation.title}`;
  }
  if (Array.isArray(value)) return value.join(", ");
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

function ActivityChangeIcon({ field, before, after }: {
  field: string;
  before: unknown;
  after: unknown;
}) {
  const value = after ?? before;
  if (field === "status" && typeof value === "string" && value in STATUS_DETAILS) {
    return <StatusIcon status={value as TaskStatus} color="currentColor" size={14} />;
  }
  if (field === "priority" && typeof value === "string" && TASK_PRIORITIES.includes(value as TaskPriority)) {
    return <PriorityIcon priority={value as TaskPriority} color="currentColor" size={14} />;
  }
  if (field === "relation" && typeof value === "object") {
    const relation = value as { type?: IssueRelationType };
    if (relation.type === "blocked_by" || relation.type === "blocks") {
      return <BlockingRelationIcon type={relation.type} color="currentColor" size={14} />;
    }
    return <RelationIcon color="currentColor" size={14} />;
  }
  if (field === "projectId") return <ProjectIcon color="currentColor" size={14} />;
  if (field === "labels") return <LabelIcon color="currentColor" size={14} />;
  if (field === "assignee") return <LinearIcon name="myIssues" />;
  if (field === "developmentContext") return <BranchIcon color="currentColor" size={14} />;
  if (field === "startDate") return <DueDateIcon color="currentColor" size={14} />;
  if (field === "dueDate") return <DueDateIcon color="currentColor" size={14} />;
  if (field === "recurrence") return <RecurrenceIcon color="currentColor" size={14} />;
  if (field === "archivedAt") return <DeleteIcon color="currentColor" size={14} />;
  return <EditIcon color="currentColor" size={14} />;
}

function ConversationLink({
  name,
  threadId,
  agentPlatform,
  onOpen,
  onCopy,
}: {
  name?: string;
  threadId: string;
  agentPlatform?: AgentPlatform;
  onOpen?: () => void;
  onCopy: (text: string, announcement: string) => void;
}) {
  const platform = agentPlatform ?? "codex";
  const label = agentPlatformLabel(platform);
  const action = name ? `View conversation · ${name}` : "View conversation";
  const command = sessionResumeCommand(platform, threadId);
  return (
    <div className="issue-conversation-actions">
      {agentPlatform ? (
        <span className="issue-conversation-link" title={`${label}: ${threadId}`}>
          <ConversationIcon color="currentColor" size={16} />
          <strong>{label}</strong>
          <span className="issue-conversation-session-id">{threadId}</span>
        </span>
      ) : (
        <button
          className="issue-conversation-link"
          type="button"
          title={action}
          onClick={onOpen}
        >
          <ConversationIcon color="currentColor" size={16} />
          <strong>{action}</strong>
        </button>
      )}
      <button
        className="issue-conversation-copy"
        type="button"
        title={`${"Copy resume command (POSIX shell)"}: ${command}`}
        aria-label={agentPlatform
          ? `Copy ${label} resume command`
          : undefined}
        onClick={() => onCopy(
          command,
          `${label} resume command copied.`,
        )}
      >
        {agentPlatform
          ? <img src={copyIdIcon} width={16} height={16} alt="" />
          : <CodexResumeIcon />}
        <span>{"Copy terminal command"}</span>
      </button>
    </div>
  );
}

export function TaskDetail({
  projectOptions,
  onSelectProject,
  onCreateProject,
  task,
  tasks,
  referenceTasks,
  currentUser,
  availableLabels,
  developmentScan,
  developmentScanLoading,
  commentsRevision,
  attachmentsRevision,
  onCreateLabel,
  onDeleteLabel,
  onCreateChild,
  onUpdate,
  onOpenTask,
  onAddRelation,
  onRemoveRelation,
  onOpenThread,
  onOpenLegacyLocalThread,
  linkedActivity,
  onActivityChange,
  threadRevision,
  onNewChat,
  onOpenInThread,
  onDiscussComment,
  onCopy,
  openingThread,
  onError,
}: TaskDetailProps) {
  const [currentTask, setCurrentTask] = useState(task);
  const [compact, setCompact] = useState(() => window.matchMedia("(max-width: 760px)").matches);
  useEffect(() => {
    const query = window.matchMedia("(max-width: 760px)");
    const update = () => setCompact(query.matches);
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  const [index, setIndex] = useState<{taskId: string; options: ChatOptions}>();
  const threads = onNewChat && <>
    <TaskThreads onOptions={setIndex} taskId={currentTask.id} revision={threadRevision}
      activity={linkedActivity?.chats} onActivityChange={onActivityChange} opening={openingThread}
      onNew={review => onNewChat(currentTask, review)} />
    <TaskPullRequests key={currentTask.id} taskId={currentTask.id}
      options={index?.taskId === currentTask.id ? index.options : undefined}/>
  </>;
  const [title, setTitle] = useState(task.title);
  const [description, setDescription] = useState(task.description);
  const [descriptionSegments, setDescriptionSegments] = useState<InlineMediaSegment[]>(
    () => createInlineMediaSegments(task.description, referenceTasks),
  );
  const [editingDescription, setEditingDescription] = useState(false);
  const [propertyMenu, setPropertyMenu] = useState<
    "status" | "priority" | "assignee" | "labels" | "development" | "recurrence" | null
  >(null);
  const [savingProperty, setSavingProperty] = useState<string | null>(null);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const descriptionAttachments = useMemo(
    () => attachments.filter((attachment) => attachment.taskId === currentTask.id),
    [attachments, currentTask.id],
  );
  const descriptionDocument = useMemo(
    () => appendUnreferencedAttachments(description, descriptionAttachments),
    [description, descriptionAttachments],
  );
  const [attachmentsError, setAttachmentsError] = useState<TaskDetailError | null>(null);
  const [comments, setComments] = useState<Comment[]>([]);
  const [taskActivities, setTaskActivities] = useState<TaskChangeActivity[]>([]);
  const [commentsLoading, setCommentsLoading] = useState(true);
  const [commentsError, setCommentsError] = useState<TaskDetailError | null>(null);
  const [commentSegments, setCommentSegments] = useState<InlineMediaSegment[]>(
    () => createInlineMediaSegments(
      taskboardStorage.getItem(`taskboard.comment-draft.${task.id}`) ?? "",
      referenceTasks,
    ),
  );
  const [changeStatusToTodo, setChangeStatusToTodo] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [newProjectName, setNewProjectName] = useState("");
  const [creatingProject, setCreatingProject] = useState(false);
  const [activeMenuId, setActiveMenuId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingSegments, setEditingSegments] = useState<InlineMediaSegment[]>(
    () => createInlineMediaSegments(),
  );
  const [savingCommentId, setSavingCommentId] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<Comment | null>(null);
  const [deleting, setDeleting] = useState(false);
  const titleRef = useRef<HTMLTextAreaElement>(null);
  const descriptionComposerRef = useRef<InlineMediaComposerHandle>(null);
  const descriptionScrollPositionRef = useRef<{ element: HTMLElement; top: number } | null>(null);
  const descriptionCaretRef = useRef<{ text: string; offset: number; occurrence: number } | null>(null);
  const composerRef = useRef<InlineMediaComposerHandle>(null);
  const editingComposerRef = useRef<InlineMediaComposerHandle>(null);
  const editingCommentScrollPositionRef = useRef<{ element: HTMLElement; top: number } | null>(null);
  const attachmentInputRef = useRef<HTMLInputElement>(null);
  const descriptionAttachmentPickerOpenRef = useRef(false);
  const commentAttachmentInputRef = useRef<HTMLInputElement>(null);
  const editCommentAttachmentInputRef = useRef<HTMLInputElement>(null);
  const pendingCommentRef = useRef<{
    comment: Comment;
    uploadedAttachments: Map<string, Attachment>;
  } | null>(null);
  const editingUploadedAttachmentsRef = useRef<Map<string, Attachment>>(new Map());
  // A removed fallback can leave text equal to the stored body but different
  // from the document the user started editing. That still needs a body PATCH.
  const titleBaseline = useRef<EditBaseline | null>(null);
  const descriptionBaseline = useRef<EditBaseline>(task);
  const commentBaseline = useRef("");
  const [titleConflict, setTitleConflict] = useState(false);
  const [descriptionConflict, setDescriptionConflict] = useState(false);
  const descriptionEditValueRef = useRef("");
  const commentEditValueRef = useRef("");
  const draft = serializeInlineMedia(commentSegments);
  const commentInlineImages = inlineMediaImages(commentSegments);
  const commentInlineFiles = inlineMediaFiles(commentSegments);
  const editingDraft = serializeInlineMedia(editingSegments);
  const displayIdentifier = currentTask.externalKey ?? currentTask.identifier;
  const editingInlineImages = inlineMediaImages(editingSegments);
  const editingInlineFiles = inlineMediaFiles(editingSegments);

  useEffect(() => {
    const taskChanged = currentTask.id !== task.id;
    setCurrentTask(task);
    if (taskChanged || titleBaseline.current === null) setTitle(task.title);
    if (taskChanged || !editingDescription) {
      setDescription(task.description);
      setDescriptionSegments(createInlineMediaSegments(task.description, referenceTasks));
    }
    if (taskChanged) {
      titleBaseline.current = null;
      setTitleConflict(false);
      setDescriptionConflict(false);
      setEditingDescription(false);
      setChangeStatusToTodo(false);
    }
  }, [task]);

  useEffect(() => {
    resizeTextarea(titleRef.current);
  }, [title]);

  useLayoutEffect(() => {
    if (!editingDescription) return;
    const position = descriptionScrollPositionRef.current;
    descriptionScrollPositionRef.current = null;
    const caret = descriptionCaretRef.current;
    descriptionCaretRef.current = null;
    if (caret) {
      descriptionComposerRef.current?.focusAtText(caret.text, caret.offset, caret.occurrence);
    } else {
      descriptionComposerRef.current?.focus();
    }
    if (position) {
      position.element.scrollTop = position.top;
      requestAnimationFrame(() => {
        position.element.scrollTop = position.top;
      });
    }
  }, [editingDescription]);

  useLayoutEffect(() => {
    if (!editingId) return;
    const position = editingCommentScrollPositionRef.current;
    editingCommentScrollPositionRef.current = null;
    editingComposerRef.current?.focus();
    if (position) {
      position.element.scrollTop = position.top;
      requestAnimationFrame(() => {
        position.element.scrollTop = position.top;
      });
    }
  }, [editingId]);

  useEffect(() => {
    const controller = new AbortController();
    setCommentsError(null);
    void Promise.all([
      listComments(task.id, controller.signal),
      listTaskActivities(task.id, controller.signal),
    ]).then(
      ([nextComments, nextActivities]) => {
        if (controller.signal.aborted) return;
        setComments(nextComments);
        setTaskActivities(nextActivities);
        setCommentsLoading(false);
      },
      (error) => {
        if (controller.signal.aborted || (error as Error).name === "AbortError") return;
        setCommentsError(messageFor(error));
        setCommentsLoading(false);
      },
    );
    return () => controller.abort();
  }, [commentsRevision, task.activityKey, task.id]);

  useEffect(() => {
    const controller = new AbortController();
    setAttachmentsError(null);
    void listAttachments(task.id, controller.signal).then(
      (nextAttachments) => {
        if (controller.signal.aborted) return;
        setAttachments(nextAttachments.filter((attachment) => !attachment.commentId));
      },
      (error) => {
        if (controller.signal.aborted || (error as Error).name === "AbortError") return;
        setAttachmentsError(messageFor(error));
      },
    );
    return () => controller.abort();
  }, [attachmentsRevision, task.id]);

  useEffect(() => {
    function receiveAttachmentOpenError(event: MessageEvent) {
      if (event.source !== window.parent || !event.data || typeof event.data !== "object") return;
      if (event.data.type !== "taskboard:attachment-open-error") return;
      setAttachmentsError(typeof event.data.payload?.error === "string"
        ? event.data.payload.error
        : "Could not open the attachment. Try again.");
    }
    window.addEventListener("message", receiveAttachmentOpenError);
    return () => window.removeEventListener("message", receiveAttachmentOpenError);
  }, []);

  useEffect(() => {
    const key = `taskboard.comment-draft.${task.id}`;
    const text = inlineMediaText(commentSegments);
    if (text) taskboardStorage.setItem(key, text);
    else taskboardStorage.removeItem(key);
  }, [commentSegments, task.id]);

  useEffect(() => {
    function handleShortcut(event: globalThis.KeyboardEvent) {
      if (event.key.toLowerCase() !== "r" || event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (target?.matches("input, textarea, select, [contenteditable='true']")) return;
      event.preventDefault();
      composerRef.current?.focus();
    }
    window.addEventListener("keydown", handleShortcut);
    return () => window.removeEventListener("keydown", handleShortcut);
  }, []);

  useEffect(() => {
    if (!activeMenuId) return;
    function closeMenu(event: PointerEvent) {
      const target = event.target as HTMLElement;
      if (!target.closest(`[data-comment-menu-root="${activeMenuId}"]`)) setActiveMenuId(null);
    }
    function closeWithEscape(event: globalThis.KeyboardEvent) {
      if (event.key === "Escape") setActiveMenuId(null);
    }
    document.addEventListener("pointerdown", closeMenu);
    window.addEventListener("keydown", closeWithEscape);
    return () => {
      document.removeEventListener("pointerdown", closeMenu);
      window.removeEventListener("keydown", closeWithEscape);
    };
  }, [activeMenuId]);

  async function selectTaskProject(projectId: string) {
    setSavingProperty("project");
    onError(null);
    try { setCurrentTask(await onSelectProject(currentTask, projectId)); }
    catch (error) { onError(issueMessageFor(error)); }
    finally { setSavingProperty(null); }
  }

  async function createTaskProject() {
    if (!newProjectName.trim()) return;
    setSavingProperty("project");
    onError(null);
    try {
      const id = await onCreateProject(newProjectName.trim());
      setCreatingProject(false);
      setNewProjectName("");
      setCurrentTask(await onSelectProject(currentTask, id));
    } catch (error) { onError(issueMessageFor(error)); }
    finally { setSavingProperty(null); }
  }

  async function saveTask(changes: Partial<TaskDraft>, property: string) {
    setSavingProperty(property);
    onError(null);
    try {
      const saved = await onUpdate(currentTask, changes);
      setCurrentTask(saved);
      if (titleBaseline.current === null) setTitle(saved.title);
      if (!editingDescription) setDescription(saved.description);
      return saved;
    } catch (error) {
      onError(issueMessageFor(error));
      return null;
    } finally {
      setSavingProperty(null);
    }
  }

  function openDatePicker(
    field: "startDate" | "dueDate",
    event: MouseEvent<HTMLLabelElement>,
  ) {
    const input = event.currentTarget.querySelector("input");
    if (!input || input.disabled) return;
    event.preventDefault();
    if (new URL(document.baseURI).searchParams.get("host") !== "codex" || window.parent === window) {
      input.showPicker();
      return;
    }

    const requestId = crypto.randomUUID();
    const rect = input.getBoundingClientRect();
    function receiveDate(event: MessageEvent) {
      if (event.source !== window.parent || event.data?.type !== "taskboard:date-picker-response") return;
      const payload = event.data.payload;
      if (payload?.requestId !== requestId || typeof payload.value !== "string") return;
      window.removeEventListener("message", receiveDate);
      const value = payload.value || null;
      void saveTask(
        field === "startDate"
          ? { startDate: value }
          : { dueDate: value, ...(value ? {} : { recurrence: null }) },
        field,
      );
    }
    window.addEventListener("message", receiveDate);
    postEmbeddedHostMessage({
      type: "taskboard:date-picker-request",
      payload: {
        requestId,
        value: input.value,
        rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
      },
    });
  }

  async function applyRelationMutation(
    mutation: () => Promise<RelationMutationResult>,
  ): Promise<RelationMutationResult> {
    onError(null);
    try {
      const result = await mutation();
      const nextCurrent = result.task.id === currentTask.id
        ? result.task
        : result.relatedTask.id === currentTask.id
          ? result.relatedTask
          : null;
      if (nextCurrent) setCurrentTask(nextCurrent);
      return result;
    } catch (error) {
      onError(issueMessageFor(error));
      throw error;
    }
  }

  async function addMentionRelations(
    anchor: Task,
    segments: InlineMediaSegment[],
  ): Promise<Task> {
    let current = anchor;
    const relatedIds = new Set(current.relations.related.map((relation) => relation.id));
    for (const segment of segments) {
      if (segment.type !== "issue-reference" || !segment.taskId) continue;
      const relatedTaskId = segment.taskId;
      if (
        relatedTaskId === current.id
        || segment.projectId !== current.projectId
        || relatedIds.has(relatedTaskId)
      ) continue;
      const result = await applyRelationMutation(
        () => onAddRelation(current, "related", relatedTaskId, "mention"),
      );
      current = result.task;
      relatedIds.add(relatedTaskId);
    }
    return current;
  }

  function mentionTaskIds(segments: InlineMediaSegment[]): Set<string> {
    return new Set(segments.flatMap((segment) => (
      segment.type === "issue-reference" && segment.taskId ? [segment.taskId] : []
    )));
  }

  function removedMentionTaskIds(
    previous: InlineMediaSegment[],
    next: InlineMediaSegment[],
  ): Set<string> {
    const nextIds = mentionTaskIds(next);
    return new Set([...mentionTaskIds(previous)].filter((taskId) => !nextIds.has(taskId)));
  }

  async function removeUnreferencedMentionRelations(
    anchor: Task,
    candidates: Set<string>,
  ): Promise<Task> {
    if (candidates.size === 0) return anchor;
    const savedComments = await listComments(anchor.id);
    const referencedIds = mentionTaskIds(createInlineMediaSegments(anchor.description, referenceTasks));
    for (const comment of savedComments) {
      for (const taskId of mentionTaskIds(createInlineMediaSegments(comment.body, referenceTasks))) {
        referencedIds.add(taskId);
      }
    }

    let current = anchor;
    for (const relatedTaskId of candidates) {
      if (
        referencedIds.has(relatedTaskId)
        || !current.relations.related.some((relation) => relation.id === relatedTaskId)
      ) continue;
      const relatedTask = await getTask(relatedTaskId);
      if (
        mentionTaskIds(createInlineMediaSegments(relatedTask.description, referenceTasks))
          .has(anchor.id)
      ) continue;
      const relatedComments = await listComments(relatedTaskId);
      if (relatedComments.some((comment) => (
        mentionTaskIds(createInlineMediaSegments(comment.body, referenceTasks)).has(anchor.id)
      ))) continue;
      const result = await applyRelationMutation(
        () => onRemoveRelation(current, "related", relatedTaskId, "mention"),
      );
      current = result.task;
    }
    return current;
  }

  function handleTitleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      event.currentTarget.blur();
    }
    if (event.key === "Escape") {
      discardTitle();
      event.currentTarget.blur();
    }
  }

  function discardTitle() {
    titleBaseline.current = null;
    setTitleConflict(false);
    setTitle(currentTask.title);
  }

  async function saveTitle(overwrite = false) {
    const baseline = titleBaseline.current;
    const normalized = title.trim();
    const decision = baseline && editDecision(baseline, currentTask, "title", normalized);
    if (!decision || decision === "unchanged") {
      discardTitle();
      return;
    }
    if (!normalized) {
      discardTitle();
      onError("Issue title cannot be empty.");
      return;
    }
    if (!overwrite && decision === "conflict") {
      setTitleConflict(true);
      return;
    }
    const saved = await saveTask({ title: normalized }, "title");
    if (saved) {
      titleBaseline.current = null;
      setTitleConflict(false);
      setTitle(saved.title);
    }
  }

  function beginDescriptionEdit() {
    descriptionBaseline.current = currentTask;
    setDescriptionConflict(false);
    const segments = createInlineMediaSegments(
      descriptionDocument, referenceTasks, descriptionAttachments,
    );
    descriptionEditValueRef.current = serializeInlineMedia(segments).trim();
    setDescriptionSegments(segments);
    setEditingDescription(true);
  }

  async function saveDescription(overwrite = false) {
    if (savingProperty === "description") return;
    const draftDescription = serializeInlineMedia(descriptionSegments).trim();
    const inlineImages = inlineMediaImages(descriptionSegments);
    const inlineFiles = inlineMediaFiles(descriptionSegments);
    const decision = editDecision(descriptionBaseline.current, currentTask, "description",
      draftDescription, descriptionEditValueRef.current, inlineImages.length + inlineFiles.length > 0);
    if (decision === "unchanged") {
      setDescription(currentTask.description);
      setEditingDescription(false);
      return;
    }
    if (!overwrite && decision === "conflict") {
      setDescriptionConflict(true);
      return;
    }
    const removedMentionIds = removedMentionTaskIds(
      createInlineMediaSegments(currentTask.description, referenceTasks),
      descriptionSegments,
    );

    setSavingProperty("description");
    onError(null);
    try {
      const pending = [...inlineImages,...inlineFiles];
      let saved: Task;
      if (window.taskboardPanel && pending.length) {
        saved = await savePanelFiles<Task>("edit_task", currentTask.id,
          {version:currentTask.version, description:draftDescription}, pending);
      } else {
        const uploaded = await uploadInlineAttachments(pending,
          (file, kind) => uploadAttachment(currentTask.id, file, kind));
        const description = resolveInlineAttachments(draftDescription, pending, uploaded).trim();
        saved = await onUpdate(currentTask, {description});
      }
      setCurrentTask(saved);
      setDescription(saved.description);
      const nextAttachments = await listAttachments(saved.id);
      setAttachments(nextAttachments);
      const savedWithAddedRelations = await addMentionRelations(saved, descriptionSegments);
      const savedWithRelations = await removeUnreferencedMentionRelations(
        savedWithAddedRelations,
        removedMentionIds,
      );
      setCurrentTask(savedWithRelations);
      setDescription(savedWithRelations.description);
      setDescriptionSegments(createInlineMediaSegments(
        savedWithRelations.description,
        referenceTasks,
        nextAttachments,
      ));
      setEditingDescription(false);
    } catch (error) {
      onError(messageFor(error));
    } finally {
      setSavingProperty(null);
    }
  }

  async function submitComment() {
    const body = draft.trim();
    if ((!body && commentInlineImages.length === 0 && commentInlineFiles.length === 0) || submitting) return;
    setSubmitting(true);
    setCommentsError(null);
    try {
      const pending = [...commentInlineImages, ...commentInlineFiles];
      let nextComment: Comment;
      if (window.taskboardPanel && pending.length) {
        nextComment = await savePanelFiles<Comment>("add_comment", task.id, {body}, pending);
      } else {
        if (!pendingCommentRef.current) {
          pendingCommentRef.current = {
            comment: await createComment(task.id, body),
            uploadedAttachments: new Map(),
          };
        }
        const { comment, uploadedAttachments } = pendingCommentRef.current;
        const uploaded: Attachment[] = [];
        for (const item of pending) {
          let attachment = uploadedAttachments.get(item.id);
          if (!attachment) {
            attachment = await uploadCommentAttachment(
              comment.id, item.file, item.type === "pending-image" ? "inline" : "attachment",
            );
            uploadedAttachments.set(item.id, attachment);
          }
          uploaded.push(attachment);
        }
        const resolvedBody = resolveInlineAttachments(body, pending, uploaded);
        nextComment = resolvedBody !== comment.body
          ? await updateComment(comment, resolvedBody)
          : comment;
      }
      // This submission is complete before the existing status/mention work.
      pendingCommentRef.current = null;
      setComments((current) => current.some((item) => item.id === nextComment.id)
        ? current.map((item) => item.id === nextComment.id ? nextComment : item)
        : [...current, nextComment]);
      setCommentSegments(createInlineMediaSegments());
      if (commentAttachmentInputRef.current) commentAttachmentInputRef.current.value = "";
      let relationAnchor = await getTask(currentTask.id);
      if (changeStatusToTodo && relationAnchor.status !== "todo") {
        const saved = await onUpdate(relationAnchor, { status: "todo" });
        setCurrentTask(saved);
        relationAnchor = saved;
        setChangeStatusToTodo(false);
      }
      const savedWithRelations = await addMentionRelations(relationAnchor, commentSegments);
      setCurrentTask(savedWithRelations);
      await onDiscussComment(savedWithRelations, nextComment.id);
      requestAnimationFrame(() => composerRef.current?.focus());
    } catch (error) {
      setCommentsError(messageFor(error));
    } finally {
      setSubmitting(false);
    }
  }

  function handleSubmitShortcut(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      void submitComment();
    }
  }

  function beginEdit(comment: Comment, source: HTMLElement) {
    if (savingCommentId !== null) return;
    const scrollContainer = source.closest<HTMLElement>(".issue-detail-scroll");
    editingCommentScrollPositionRef.current = scrollContainer
      ? { element: scrollContainer, top: scrollContainer.scrollTop }
      : null;
    editingUploadedAttachmentsRef.current.clear();
    setEditingId(comment.id);
    const segments = createInlineMediaSegments(
      appendUnreferencedAttachments(comment.body, comment.attachments),
      referenceTasks,
      comment.attachments,
    );
    commentBaseline.current = comment.body;
    commentEditValueRef.current = serializeInlineMedia(segments).trim();
    setEditingSegments(segments);
    setActiveMenuId(null);
  }

  function endCommentEdit() {
    setEditingId(null);
    editingUploadedAttachmentsRef.current.clear();
  }

  async function saveComment(comment: Comment) {
    const body = editingDraft.trim();
    if (
      (body === comment.body || body === commentEditValueRef.current)
      && editingInlineImages.length === 0
      && editingInlineFiles.length === 0
    ) {
      endCommentEdit();
      return;
    }
    if (commentBaseline.current !== comment.body) {
      setCommentsError("This comment changed elsewhere. Copy your draft and reopen the comment before saving.");
      return;
    }
    const removedMentionIds = removedMentionTaskIds(
      createInlineMediaSegments(comment.body, referenceTasks),
      editingSegments,
    );
    setSavingCommentId(comment.id);
    setCommentsError(null);
    try {
      const pending = [...editingInlineImages, ...editingInlineFiles];
      let updated: Comment;
      if (window.taskboardPanel && pending.length) {
        updated = await savePanelFiles<Comment>("edit_comment", comment.id, {body, version:comment.version}, pending);
      } else {
        const uploaded: Attachment[] = [];
        for (const item of pending) {
          let attachment = editingUploadedAttachmentsRef.current.get(item.id);
          if (!attachment) {
            attachment = await uploadCommentAttachment(
              comment.id, item.file, item.type === "pending-image" ? "inline" : "attachment",
            );
            editingUploadedAttachmentsRef.current.set(item.id, attachment);
          }
          uploaded.push(attachment);
        }
        const resolvedBody = resolveInlineAttachments(body, pending, uploaded).trim();
        updated = await updateComment(comment, resolvedBody);
      }
      setComments((current) => current.map((item) => item.id === updated.id ? updated : item));
      const relationAnchor = await getTask(currentTask.id);
      const savedWithAddedRelations = await addMentionRelations(relationAnchor, editingSegments);
      const savedWithRelations = await removeUnreferencedMentionRelations(
        savedWithAddedRelations,
        removedMentionIds,
      );
      setCurrentTask(savedWithRelations);
      endCommentEdit();
    } catch (error) {
      setCommentsError(messageFor(error));
    } finally {
      setSavingCommentId(null);
    }
  }

  async function confirmDelete() {
    if (!pendingDelete || deleting) return;
    const removedMentionIds = mentionTaskIds(
      createInlineMediaSegments(pendingDelete.body, referenceTasks),
    );
    setDeleting(true);
    setCommentsError(null);
    try {
      await deleteComment(pendingDelete);
      setComments((current) => current.filter((comment) => comment.id !== pendingDelete.id));
      setPendingDelete(null);
      const savedWithRelations = await removeUnreferencedMentionRelations(
        currentTask,
        removedMentionIds,
      );
      setCurrentTask(savedWithRelations);
    } catch (error) {
      setCommentsError(messageFor(error));
    } finally {
      setDeleting(false);
    }
  }

  const handleAttachmentDownload = useCallback((
    event: MouseEvent<HTMLAnchorElement>,
    attachment: Attachment,
  ) => {
    event.preventDefault();
    event.stopPropagation();
    setAttachmentsError(null);
    void downloadAttachmentFile(attachment).catch((error) => {
      setAttachmentsError(messageFor(error));
    });
  }, []);

  const developmentOptions = [...developmentScan.contexts];
  if (
    currentTask.developmentContext
    && !developmentOptions.some((context) => contextValue(context) === contextValue(currentTask.developmentContext))
  ) {
    developmentOptions.unshift(currentTask.developmentContext);
  }
  const displayAssignee = currentTask.assignee.type === currentUser.type
    && currentTask.assignee.id === currentUser.id
    ? currentUser
    : currentTask.assignee;
  const assigneeOptions = [displayAssignee, currentUser, CODEX_AGENT_ACTOR]
    .filter((actor, index, actors) => (
      actors.findIndex((candidate) => actorKey(candidate) === actorKey(actor)) === index
    ));
  const activityTimeline = [
    ...taskActivities.flatMap((activity) => activity.changes.map((change, index) => ({
      kind: "change" as const,
      id: `${activity.id}-${index}`,
      createdAt: activity.createdAt,
      activity,
      change,
    }))),
    ...comments.map((comment) => ({
      kind: "comment" as const,
      id: comment.id,
      createdAt: comment.createdAt,
      comment,
    })),
  ].sort((left, right) => (
    left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id)
  ));

  return (
    <section
      className="issue-detail"
      aria-label={`${displayIdentifier} issue details`}
    >
      <div className="issue-detail-scroll">
        <div className="issue-detail-layout">
          <div className="issue-detail-main">
            <article className="issue-editor" aria-label="Issue content">
              <div className="issue-editor-content">
                <textarea
                  ref={titleRef}
                  className="issue-title-input"
                  rows={1}
                  value={title}
                  aria-label="Issue title"
                  onFocus={() => { titleBaseline.current ??= currentTask; }}
                  disabled={savingProperty === "title"}
                  onChange={(event) => {
                    setTitle(event.target.value.replace(/\n/g, ""));
                    resizeTextarea(event.currentTarget);
                  }}
                  onKeyDown={handleTitleKeyDown}
                  onBlur={() => void saveTitle()}
                />
                {titleConflict && <div role="alert">
                  Title changed elsewhere. Latest title: {currentTask.title}
                  <button type="button" className="button" onClick={discardTitle}>Use latest title</button>
                  <button type="button" className="button" disabled={savingProperty !== null}
                    onClick={() => void saveTitle(true)}>Save my title</button>
                </div>}
                <IssueParentLink
                  task={currentTask}
                  tasks={tasks}
                  onOpenTask={onOpenTask}
                  onAddRelation={(anchor, type, relatedTaskId) => applyRelationMutation(
                    () => onAddRelation(anchor, type, relatedTaskId),
                  )}
                  onRemoveRelation={(anchor, type, relatedTaskId) => applyRelationMutation(
                    () => onRemoveRelation(anchor, type, relatedTaskId),
                  )}
                />
                {compact && threads}
                {editingDescription ? (
                  <div
                    className="issue-description-composer"
                    onMouseDownCapture={(event) => {
                      if (
                        event.target instanceof Element
                        && event.target.closest(
                          ".inline-media-image > button, .inline-media-attachment > button, .issue-description-attach-button",
                        )
                      ) event.preventDefault();
                    }}
                    onBlur={(event) => {
                      if (descriptionAttachmentPickerOpenRef.current) return;
                      if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
                      void saveDescription();
                    }}
                  >
                    {descriptionConflict && <div role="alert">
                      Description changed elsewhere. Latest description: {currentTask.description}
                      <button type="button" className="button" onClick={() => {
                        setDescription(currentTask.description);
                        setEditingDescription(false);
                      }}>Use latest description</button>
                      <button type="button" className="button" disabled={savingProperty !== null}
                        onClick={() => void saveDescription(true)}>Save my description</button>
                    </div>}
                    <InlineMediaComposer
                      ref={descriptionComposerRef}
                      segments={descriptionSegments}
                      mentionTasks={tasks}
                      referenceTasks={referenceTasks}
                      completionContext={{
                        projectId: currentTask.projectId,
                        surface: "issue-description",
                      }}
                      placeholder="Add description…"
                      ariaLabel="Issue description"
                      disabled={savingProperty === "description"}
                      allowAttachments
                      onChange={setDescriptionSegments}
                      onError={onError}
                      onKeyDown={(event) => {
                        if (event.key === "Escape") {
                          event.preventDefault();
                          event.stopPropagation();
                          setDescriptionSegments(createInlineMediaSegments(
                            currentTask.description,
                            referenceTasks,
                            attachments,
                          ));
                          setDescription(currentTask.description);
                          setEditingDescription(false);
                        }
                      }}
                    />
                    <button
                      className="comment-attach-button issue-description-attach-button"
                      type="button"
                      disabled={savingProperty === "description"}
                      aria-label="Add description attachments"
                      title="Add attachments"
                      onClick={() => {
                        const input = attachmentInputRef.current;
                        if (!input) return;
                        descriptionAttachmentPickerOpenRef.current = true;
                        input.click();
                      }}
                    >
                      <AttachmentIcon color="currentColor" />
                    </button>
                    <input
                      ref={(input) => {
                        attachmentInputRef.current = input;
                        if (!input) return;
                        input.oncancel = () => {
                          descriptionAttachmentPickerOpenRef.current = false;
                          requestAnimationFrame(() => descriptionComposerRef.current?.focus());
                        };
                      }}
                      type="file"
                      multiple
                      hidden
                      onChange={(event) => {
                        descriptionAttachmentPickerOpenRef.current = false;
                        if (event.currentTarget.files) {
                          descriptionComposerRef.current?.addFiles(event.currentTarget.files);
                        }
                        event.currentTarget.value = "";
                        requestAnimationFrame(() => descriptionComposerRef.current?.focus());
                      }}
                    />
                  </div>
                ) : (
                  <div
                    className={`issue-description-read${descriptionDocument ? "" : " empty"}`}
                    role="button"
                    tabIndex={0}
                    aria-label="Edit issue description"
                    onClick={(event) => {
                      if (event.target instanceof Element && event.target.closest("a, button, video")) return;
                      if (window.getSelection()?.isCollapsed === false) return;
                      descriptionCaretRef.current = null;
                      const range = event.currentTarget.ownerDocument.caretRangeFromPoint(
                        event.clientX,
                        event.clientY,
                      );
                      const node = range?.startContainer;
                      if (range && node?.nodeType === Node.TEXT_NODE && event.currentTarget.contains(node)) {
                        const value = node.textContent ?? "";
                        const walker = event.currentTarget.ownerDocument.createTreeWalker(
                          event.currentTarget,
                          NodeFilter.SHOW_TEXT,
                        );
                        let occurrence = 0;
                        while (walker.nextNode() && walker.currentNode !== node) {
                          if (walker.currentNode.textContent === value) occurrence += 1;
                        }
                        descriptionCaretRef.current = {
                          text: value,
                          offset: range.startOffset,
                          occurrence,
                        };
                      }
                      const scrollContainer = event.currentTarget.closest<HTMLElement>(".issue-detail-scroll");
                      descriptionScrollPositionRef.current = scrollContainer
                        ? { element: scrollContainer, top: scrollContainer.scrollTop }
                        : null;
                      beginDescriptionEdit();
                    }}
                    onKeyDown={(event) => {
                      if (event.target !== event.currentTarget) return;
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        descriptionCaretRef.current = null;
                        const scrollContainer = event.currentTarget.closest<HTMLElement>(".issue-detail-scroll");
                        descriptionScrollPositionRef.current = scrollContainer
                          ? { element: scrollContainer, top: scrollContainer.scrollTop }
                          : null;
                        beginDescriptionEdit();
                      }
                    }}
                  >
                    {descriptionDocument
                      ? <DescriptionDocument
                          value={descriptionDocument}
                          referenceTasks={referenceTasks}
                          onOpenTask={onOpenTask}
                          attachments={descriptionAttachments}
                          enableImagePreview
                          onOpenAttachment={handleAttachmentDownload}
                          onCopyAttachmentPath={onCopy}
                        />
                      : "Add description…"}
                  </div>
                )}
                {(currentTask.agentSession || currentTask.threadBinding || currentTask.legacyLocalThreadId) && (
                  <div
                    className="issue-conversation-list"
                    aria-label="Conversations for this issue"
                  >
                    {currentTask.agentSession && (
                      <ConversationLink
                        agentPlatform={currentTask.agentSession.platform}
                        threadId={currentTask.agentSession.sessionId}
                        onCopy={onCopy}
                      />
                    )}
                    {(currentTask.threadBinding || currentTask.legacyLocalThreadId) && (
                      <ConversationLink
                        threadId={currentTask.threadBinding?.threadId ?? currentTask.legacyLocalThreadId!}
                        onOpen={() => currentTask.threadBinding
                          ? onOpenThread(currentTask.threadBinding)
                          : onOpenLegacyLocalThread(currentTask.legacyLocalThreadId!)}
                        onCopy={onCopy}
                      />
                    )}
                  </div>
                )}
              </div>
              {attachmentsError && (
                <div className="attachments-error" role="alert">
                  {attachmentsError}
                </div>
              )}
            </article>

            <IssueSubIssues
              task={currentTask}
              tasks={tasks}
              onCreateChild={() => onCreateChild(currentTask)}
              onOpenTask={onOpenTask}
              onAddRelation={(anchor, type, relatedTaskId) => applyRelationMutation(
                () => onAddRelation(anchor, type, relatedTaskId),
              )}
              onRemoveRelation={(anchor, type, relatedTaskId) => applyRelationMutation(
                () => onRemoveRelation(anchor, type, relatedTaskId),
              )}
            />

            <section className="activity-section" aria-labelledby="activity-heading">
              <header className="activity-heading">
                <h2 id="activity-heading">{"Activity"}</h2>
                <span>{activityTimeline.length}</span>
              </header>

              <div className="activity-stream">
                <div className={`activity-entry activity-created is-${currentTask.creatorType}`}>
                  <span className="activity-rail-icon activity-creator-icon" aria-hidden="true">
                    <ActorAvatar
                      className="comment-avatar"
                      actor={{
                        type: currentTask.creatorType,
                        id: currentTask.creatorId,
                        name: currentTask.creatorName,
                        avatarUrl: currentTask.creatorAvatarUrl,
                      }}
                    />
                  </span>
                  <p>
                    <strong>{currentTask.creatorName}</strong>
                    {" created this issue"}
                    <time title={exactTime(currentTask.createdAt, locale)}>{relativeTime(currentTask.createdAt, locale)}</time>
                  </p>
                </div>

                {commentsLoading ? (
                  <div className="comments-loading" aria-label="Loading activity" aria-busy="true"><i /><i /></div>
                ) : activityTimeline.map((item) => {
                  if (item.kind === "change") {
                    const { activity, change } = item;
                    const fieldLabel = ACTIVITY_FIELD_LABELS[change.field] ?? change.field;
                    const beforeValue = activityValue(
                      change.field,
                      change.before,
                      locale,
                    );
                    const afterValue = activityValue(
                      change.field,
                      change.after,
                      locale,
                    );
                    return (
                      <article
                        className={`activity-entry activity-change is-${activity.actorType}`}
                        key={item.id}
                      >
                        <span className="activity-rail-icon" aria-hidden="true">
                          <ActivityChangeIcon
                            field={change.field}
                            before={change.before}
                            after={change.after}
                          />
                        </span>
                        <p>
                          <strong>{activity.actorName}</strong>
                          {" "}
                          {change.field === "description" ? (
                            <>{"updated the description"}</>
                          ) : change.field === "relation" && change.before === null ? (
                            <>{"added "}<span className="activity-change-value">{afterValue}</span></>
                          ) : change.field === "relation" && change.after === null ? (
                            <>{"removed "}<span className="activity-change-value">{beforeValue}</span></>
                          ) : ((
                            <>
                              {`changed ${fieldLabel} from `}
                              <span className="activity-change-value">{beforeValue}</span>
                              {" to "}
                              <span className="activity-change-value">{afterValue}</span>
                            </>
                          ))}
                          <time title={exactTime(activity.createdAt, locale)}>{relativeTime(activity.createdAt, locale)}</time>
                        </p>
                      </article>
                    );
                  }
                  const comment = item.comment;
                  const source = comment.authorType === "agent" && comment.threadBinding
                    ? reportTitle(index?.taskId === currentTask.id ? index.options : undefined,
                        comment.threadBinding.codexHostId, comment.threadBinding.threadId)
                    : undefined;
                  const commentBody = appendUnreferencedAttachments(comment.body, comment.attachments);
                  const commentActor: ActorIdentity = comment.authorType === currentUser.type
                    && comment.authorId === currentUser.id
                    ? currentUser
                    : {
                        type: comment.authorType,
                        id: comment.authorId,
                        name: comment.authorName,
                        avatarUrl: comment.authorAvatarUrl,
                      };
                  return (
                  <article
                    className={`comment-entry is-${comment.authorType}`}
                    key={comment.id}
                    id={`comment-${comment.id}`}
                  >
                    <div className="comment-card">
                      <header className="comment-header">
                        <ActorAvatar
                          className="comment-avatar"
                          actor={commentActor}
                        />
                        <strong title={source}>{commentActor.name}{source && ` · ${source}`}</strong>
                        <time title={exactTime(comment.createdAt, locale)}>{relativeTime(comment.createdAt, locale)}</time>
                        {comment.version > 1 && (
                          <span
                            className="comment-edited"
                            title={`Edited ${exactTime(comment.updatedAt, locale)}`}
                          >
                            {"Edited"}
                          </span>
                        )}
                        {editingId !== comment.id && (
                          <div className="comment-actions" data-comment-menu-root={comment.id}>
                            <button
                              type="button"
                              className="comment-menu-trigger"
                              aria-label="Comment actions"
                              aria-haspopup="menu"
                              aria-expanded={activeMenuId === comment.id}
                              onClick={() => setActiveMenuId((current) => current === comment.id ? null : comment.id)}
                            >
                              <MoreIcon color="currentColor" />
                            </button>
                            {activeMenuId === comment.id && (
                              <div className="comment-action-menu" role="menu">
                                <button
                                  type="button"
                                  role="menuitem"
                                  disabled={savingCommentId !== null}
                                  onClick={(event) => beginEdit(comment, event.currentTarget)}
                                >
                                  <EditIcon color="currentColor" />
                                  {"Edit comment"}
                                </button>
                                <button
                                  type="button"
                                  role="menuitem"
                                  className="danger"
                                  onClick={() => { setPendingDelete(comment); setActiveMenuId(null); }}
                                >
                                  <DeleteIcon color="currentColor" />
                                  {"Delete comment"}
                                </button>
                              </div>
                            )}
                          </div>
                        )}
                      </header>

                      {editingId === comment.id ? (
                        <div className="comment-edit-form">
                          <InlineMediaComposer
                            ref={editingComposerRef}
                            className="comment-inline-media"
                            segments={editingSegments}
                            mentionTasks={tasks}
                            referenceTasks={referenceTasks}
                            completionContext={{
                              projectId: currentTask.projectId,
                              surface: "comment",
                            }}
                            placeholder="Edit comment"
                            ariaLabel="Edit comment"
                            disabled={savingCommentId === comment.id}
                            allowAttachments
                            onChange={setEditingSegments}
                            onError={setCommentsError}
                            onKeyDown={(event) => {
                              if (event.key === "Escape") {
                                event.preventDefault();
                                event.stopPropagation();
                                endCommentEdit();
                                return;
                              }
                              if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                                event.preventDefault();
                                void saveComment(comment);
                              }
                            }}
                          />
                          <div className="comment-edit-actions">
                            <div className="composer-footer-leading">
                              <button
                                className="comment-attach-button"
                                type="button"
                                disabled={savingCommentId === comment.id}
                                aria-label="Add comment attachments"
                                title="Add attachments"
                                onClick={() => editCommentAttachmentInputRef.current?.click()}
                              >
                                <AttachmentIcon color="currentColor" />
                              </button>
                              <input
                                ref={editCommentAttachmentInputRef}
                                type="file"
                                multiple
                                hidden
                                onChange={(event) => {
                                  if (event.currentTarget.files) {
                                    editingComposerRef.current?.addFiles(event.currentTarget.files);
                                  }
                                  event.currentTarget.value = "";
                                }}
                              />
                            </div>
                            <div>
                              <button
                                className="button secondary"
                                type="button"
                                disabled={savingCommentId === comment.id}
                                onClick={endCommentEdit}
                              >
                                {"Cancel"}
                              </button>
                              <button
                                className="button primary"
                                type="button"
                                disabled={savingCommentId === comment.id}
                                onClick={() => void saveComment(comment)}
                              >
                                {savingCommentId === comment.id
                                  ? "Saving…"
                                  : "Save"}
                              </button>
                            </div>
                          </div>
                        </div>
                      ) : (
                        commentBody && (
                          <div className="comment-body">
                            <DescriptionDocument
                              value={commentBody}
                              referenceTasks={referenceTasks}
                              onOpenTask={onOpenTask}
                              attachments={comment.attachments}
                              enableImagePreview
                              onOpenAttachment={handleAttachmentDownload}
                              onCopyAttachmentPath={onCopy}
                            />
                          </div>
                        )
                      )}
                      {(comment.agentSession || comment.threadBinding || comment.legacyLocalThreadId) && (
                        <div className="comment-conversation-link">
                          {comment.agentSession && (
                            <ConversationLink
                              agentPlatform={comment.agentSession.platform}
                              threadId={comment.agentSession.sessionId}
                              onCopy={onCopy}
                            />
                          )}
                          {(comment.threadBinding || comment.legacyLocalThreadId) && (
                            <ConversationLink
                              name={source}
                              threadId={comment.threadBinding?.threadId ?? comment.legacyLocalThreadId!}
                              onOpen={() => comment.threadBinding
                                ? onOpenThread(comment.threadBinding)
                                : onOpenLegacyLocalThread(comment.legacyLocalThreadId!)}
                              onCopy={onCopy}
                            />
                          )}
                        </div>
                      )}
                    </div>
                  </article>
                  );
                })}
              </div>

              {commentsError && (
                <div className="comments-error" role="alert">
                  {commentsError}
                </div>
              )}

              <form className="comment-composer" onSubmit={(event) => { event.preventDefault(); void submitComment(); }}>
                <div className="composer-author">
                  <ActorAvatar
                    className="comment-avatar"
                    actor={currentUser}
                  />
                  <strong>{currentUser.name}</strong>
                </div>
                <InlineMediaComposer
                  ref={composerRef}
                  className="comment-inline-media"
                  disabled={submitting}
                  segments={commentSegments}
                  mentionTasks={tasks}
                  referenceTasks={referenceTasks}
                  completionContext={{
                    projectId: currentTask.projectId,
                    surface: "comment",
                  }}
                  placeholder="Leave a comment…"
                  ariaLabel="Leave a comment"
                  allowAttachments
                  onChange={setCommentSegments}
                  onError={setCommentsError}
                  onKeyDown={handleSubmitShortcut}
                />
                <footer className="composer-footer">
                  <div className="composer-footer-leading">
                    <button
                      className="comment-attach-button"
                      type="button"
                      disabled={submitting}
                      aria-label="Add comment attachments"
                      title="Add attachments"
                      onClick={() => commentAttachmentInputRef.current?.click()}
                    >
                      <AttachmentIcon color="currentColor" />
                    </button>
                    <input
                      ref={commentAttachmentInputRef}
                      type="file"
                      multiple
                      hidden
                      onChange={(event) => {
                        if (event.currentTarget.files) {
                          composerRef.current?.addFiles(event.currentTarget.files);
                        }
                        event.currentTarget.value = "";
                      }}
                    />
                  </div>
                  <div>
                    {currentTask.status !== "todo" && <div className="comment-status-action">
                      <span>{"Change status to Todo"}</span>
                      <button
                        type="button"
                        className={`board-setting-switch${changeStatusToTodo ? " is-on" : ""}`}
                        role="switch"
                        aria-checked={changeStatusToTodo}
                        disabled={submitting}
                        onClick={() => setChangeStatusToTodo((current) => !current)}
                      >
                        <span aria-hidden="true" />
                      </button>
                    </div>}
                    <button
                      className="button primary"
                      type="submit"
                      disabled={(
                        !draft.trim()
                        && commentInlineImages.length === 0
                        && commentInlineFiles.length === 0
                      ) || submitting}
                    >
                      {submitting ? "Posting…" : "Comment"}
                    </button>
                  </div>
                </footer>
              </form>
            </section>
          </div>

          <aside className="issue-properties" aria-label="Issue properties">
            {!compact && threads}
            <div className="detail-primary-actions">
              {!onNewChat && <button
                className="detail-open-thread-action"
                type="button"
                disabled={openingThread}
                onClick={() => onOpenInThread(currentTask)}
              >
                <NewConversationIcon color="currentColor" />
                <span>{openingThread
                  ? "Opening…"
                  : "Open task conversation"}</span>
              </button>}
              <ChatActivityButton activity={linkedActivity} detail />
              {currentTask.externalUrl && (
                <a
                  className="detail-copy-action detail-external-action"
                  href={currentTask.externalUrl}
                  target="_blank"
                  rel="noreferrer"
                >
                  <span className="detail-copy-action-icon" aria-hidden="true">
                    <LinearIcon name="openExternal" />
                  </span>
                  <span className="detail-copy-action-label">{"Open Jira"}</span>
                </a>
              )}
              <button
                className="detail-copy-action"
                type="button"
                title={`Copy issue ID ${displayIdentifier}`}
                onClick={() => onCopy(
                  displayIdentifier,
                  `${displayIdentifier} copied.`,
                )}
              >
                <span className="detail-copy-action-icon" aria-hidden="true"><img src={copyIdIcon} alt="" /></span>
                <span className="detail-copy-action-label">{"Copy ID"}</span>
                <span className="detail-copy-identifier">{displayIdentifier}</span>
              </button>
              <button
                className="detail-copy-action"
                type="button"
                onClick={() => onCopy(
                  buildIssueUrl(
                    document.baseURI,
                    currentTask.projectId,
                    currentTask.identifier,
                  ).href,
                  "Issue link copied.",
                )}
              >
                <span className="detail-copy-action-icon" aria-hidden="true"><img src={copyLinkIcon} alt="" /></span>
                <span className="detail-copy-action-label">{"Copy link"}</span>
              </button>
            </div>
            <h2>{"Properties"}</h2>
            {!onNewChat && <div className="detail-property-row">
              <span className="detail-property-label">{"Project"}</span>
              <select
                className="task-project-select"
                aria-label="Project"
                value={currentTask.projectId}
                disabled={savingProperty === "project"}
                onChange={(event) => event.target.value === "__create__"
                  ? setCreatingProject(true)
                  : void selectTaskProject(event.target.value)}
              >
                {!projectOptions.some(project => project.id === currentTask.projectId) && (
                  <option value={currentTask.projectId}>{currentTask.projectId}</option>
                )}
                {projectOptions.map(project => <option key={project.id} value={project.id}>{project.label}</option>)}
                <option value="__create__">{"+ New local Codex project…"}</option>
              </select>
            </div>}
            {creatingProject && (
              <form className="task-project-create" onSubmit={event => { event.preventDefault(); void createTaskProject(); }}>
                <input autoFocus maxLength={120} aria-label="New project name" placeholder="Project name"
                  value={newProjectName} onChange={event => setNewProjectName(event.target.value)} disabled={savingProperty === "project"} />
                <button type="submit" disabled={!newProjectName.trim() || savingProperty === "project"}>{"Create and select"}</button>
                <button type="button" onClick={() => setCreatingProject(false)} disabled={savingProperty === "project"}>{"Cancel"}</button>
              </form>
            )}
            {currentTask.threadBinding && <p className="task-project-note">{"Changing project moves the task; its existing execution conversation stays bound."}</p>}

            <div className="detail-property-row">
              <span className="detail-property-label">{"Status"}</span>
              <TaskPropertyPicker
                value={currentTask.status}
                options={TASK_STATUSES.map((status) => ({
                  value: status,
                  label: taskStatusLabel(status),
                  icon: <StatusIcon status={status} color="currentColor" size={14} />,
                }))}
                open={propertyMenu === "status"}
                disabled={savingProperty === "status"}
                className="detail-property-picker"
                triggerClassName="detail-property-trigger"
                triggerContent={(
                  <>
                    <span className="task-property-trigger-icon">
                      <StatusIcon status={currentTask.status} color="currentColor" size={14} />
                    </span>
                    <span className="task-property-trigger-label">
                      {taskStatusLabel(currentTask.status)}
                    </span>
                  </>
                )}
                ariaLabel="Status"
                onOpenChange={(open) => setPropertyMenu(open ? "status" : null)}
                onChange={(status) => void saveTask({ status }, "status")}
              />
            </div>
            <div className="detail-property-row">
              <span className="detail-property-label">{"Priority"}</span>
              <TaskPropertyPicker
                value={currentTask.priority}
                options={TASK_PRIORITIES.map((priority) => ({
                  value: priority,
                  label: taskPriorityLabel(priority),
                  icon: <PriorityIcon priority={priority} size={14} />,
                  className: `priority-${priority}`,
                }))}
                open={propertyMenu === "priority"}
                disabled={savingProperty === "priority"}
                className="detail-property-picker"
                triggerClassName="detail-property-trigger"
                ariaLabel="Priority"
                onOpenChange={(open) => setPropertyMenu(open ? "priority" : null)}
                onChange={(priority) => void saveTask({ priority }, "priority")}
              />
            </div>
            <div className="detail-property-row assignee-property">
              <span className="detail-property-label">{"Assignee"}</span>
              <TaskPropertyPicker
                value={actorKey(displayAssignee)}
                options={assigneeOptions.map((actor) => ({
                  value: actorKey(actor),
                  label: actorKey(actor) === actorKey(currentUser)
                    ? `${actor.name}${" (me)"}`
                    : actor.name,
                  icon: <ActorAvatar actor={actor} className="task-property-assignee-avatar" />,
                }))}
                open={propertyMenu === "assignee"}
                disabled={currentTask.source === "jira" || savingProperty === "assignee"}
                className="detail-property-picker"
                triggerClassName="detail-property-trigger"
                ariaLabel="Assignee"
                onOpenChange={(open) => setPropertyMenu(open ? "assignee" : null)}
                onChange={(value) => {
                  const selected = assigneeOptions.find((actor) => actorKey(actor) === value);
                  const assigneeTarget = selected
                    ? assigneeTargetForActor(selected, currentUser)
                    : undefined;
                  if (assigneeTarget) void saveTask({ assigneeTarget }, "assignee");
                }}
              />
            </div>
            <div className="detail-property-row labels-property">
              <span className="detail-property-icon" aria-hidden="true">
                <LabelIcon color="currentColor" size={14} />
              </span>
              <span className="detail-property-label">{"Labels"}</span>
              <LabelPicker
                availableLabels={availableLabels}
                selectedLabels={currentTask.labels}
                open={propertyMenu === "labels"}
                disabled={savingProperty === "labels"}
                className="detail-label-picker"
                triggerClassName="detail-label-trigger"
                showSelectedAsChips
                placeholder="Add labels…"
                onOpenChange={(open) => setPropertyMenu(open ? "labels" : null)}
                onChange={(nextLabels) => void saveTask({ labels: nextLabels }, "labels")}
                onCreateLabel={onCreateLabel}
                onDeleteLabel={currentTask.source === "jira" ? undefined : onDeleteLabel}
              />
            </div>
            <div className="detail-property-row development-property">
              <span className="detail-property-label">{"Development context"}</span>
              <TaskPropertyPicker
                value={contextValue(currentTask.developmentContext)}
                options={[
                  {
                    value: "",
                    label: developmentScanLoading
                      ? "Scanning Git…"
                      : "Not linked",
                    icon: <BranchIcon color="currentColor" size={14} />,
                  },
                  ...developmentOptions.map((context) => ({
                    value: contextValue(context),
                    label: contextLabel(context),
                    icon: context.type === "branch"
                      ? <BranchIcon color="currentColor" size={14} />
                      : <LinearIcon name="folder" />,
                  })),
                ]}
                open={propertyMenu === "development"}
                disabled={developmentScanLoading || savingProperty === "developmentContext"}
                className="detail-property-picker"
                popoverClassName="development-context-popover"
                triggerClassName="detail-property-trigger"
                ariaLabel="Development context"
                title={currentTask.developmentContext?.type === "worktree" ? currentTask.developmentContext.path : undefined}
                onOpenChange={(open) => setPropertyMenu(open ? "development" : null)}
                onChange={(value) => void saveTask({
                  developmentContext: value ? JSON.parse(value) as DevelopmentContext : null,
                }, "developmentContext")}
              />
            </div>
            <label
              className="detail-property-row detail-date-property-row"
              onClick={(event) => openDatePicker("startDate", event)}
            >
              <span className="detail-property-icon" aria-hidden="true"><DueDateIcon color="currentColor" size={14} /></span>
              <span className="detail-property-label">{"Start date"}</span>
              <input
                type="date"
                value={currentTask.startDate ?? ""}
                disabled={savingProperty === "startDate"}
                onChange={(event) => void saveTask({
                  startDate: event.target.value || null,
                }, "startDate")}
              />
            </label>
            <label
              className="detail-property-row detail-date-property-row"
              onClick={(event) => openDatePicker("dueDate", event)}
            >
              <span className="detail-property-icon" aria-hidden="true"><DueDateIcon color="currentColor" size={14} /></span>
              <span className="detail-property-label">{"Due date"}</span>
              <input
                type="date"
                value={currentTask.dueDate ?? ""}
                disabled={savingProperty === "dueDate"}
                onChange={(event) => void saveTask({
                  dueDate: event.target.value || null,
                  ...(event.target.value ? {} : { recurrence: null }),
                }, "dueDate")}
              />
            </label>
            <div className="detail-property-row">
              <span className="detail-property-label">{"Recurrence"}</span>
              <TaskPropertyPicker
                value={currentTask.recurrence?.unit ?? ""}
                options={[
                  { value: "", label: "Does not repeat", icon: <RecurrenceIcon color="currentColor" size={14} /> },
                  { value: "day", label: "Daily", icon: <RecurrenceIcon color="currentColor" size={14} /> },
                  { value: "week", label: "Weekly", icon: <RecurrenceIcon color="currentColor" size={14} /> },
                  { value: "month", label: "Monthly", icon: <RecurrenceIcon color="currentColor" size={14} /> },
                  { value: "year", label: "Yearly", icon: <RecurrenceIcon color="currentColor" size={14} /> },
                ]}
                open={propertyMenu === "recurrence"}
                disabled={savingProperty === "recurrence"}
                className="detail-property-picker"
                triggerClassName="detail-property-trigger"
                ariaLabel="Recurrence"
                onOpenChange={(open) => setPropertyMenu(open ? "recurrence" : null)}
                onChange={(value) => {
                  const unit = value as Recurrence["unit"] | "";
                  const changes: Partial<TaskDraft> = {
                    recurrence: unit ? { interval: 1, unit } : null,
                  };
                  if (unit && !currentTask.dueDate) {
                    const dueDate = new Date();
                    dueDate.setDate(dueDate.getDate() + 7);
                    changes.dueDate = new Date(dueDate.getTime() - dueDate.getTimezoneOffset() * 60_000)
                      .toISOString().slice(0, 10);
                  }
                  void saveTask(changes, "recurrence");
                }}
              />
            </div>
            <IssueRelationSidebar
              task={currentTask}
              tasks={tasks}
              onOpenTask={onOpenTask}
              onAddRelation={(anchor, type, relatedTaskId) => applyRelationMutation(
                () => onAddRelation(anchor, type, relatedTaskId),
              )}
              onRemoveRelation={(anchor, type, relatedTaskId) => applyRelationMutation(
                () => onRemoveRelation(anchor, type, relatedTaskId),
              )}
            />
            <div className="detail-timestamps">
              <span>{`Created ${exactTime(currentTask.createdAt, locale)}`}</span>
              {currentTask.updatedAt !== currentTask.createdAt && <span>{`Updated ${exactTime(currentTask.updatedAt, locale)}`}</span>}
            </div>
          </aside>
        </div>
      </div>

      {pendingDelete && (
        <div className="delete-backdrop" role="presentation" onMouseDown={(event) => {
          if (event.target === event.currentTarget && !deleting) setPendingDelete(null);
        }}>
          <div className="delete-dialog" role="alertdialog" aria-modal="true" aria-labelledby="delete-comment-title">
            <h2 id="delete-comment-title">{"Delete this comment?"}</h2>
            <p>{"This action cannot be undone."}</p>
            <div>
              <button className="button secondary" type="button" disabled={deleting} onClick={() => setPendingDelete(null)}>{"Cancel"}</button>
              <button className="button danger" type="button" disabled={deleting} onClick={() => void confirmDelete()}>{deleting ? "Deleting…" : "Delete comment"}</button>
            </div>
          </div>
        </div>
      )}

    </section>
  );
}
