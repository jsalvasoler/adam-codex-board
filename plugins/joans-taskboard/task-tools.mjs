import { z } from "zod";
import { TASK_PRIORITIES, TASK_STATUSES } from "../../shared/domain.mjs";

export function registerTaskTools(server, boardUrl, userName) {
  async function request(route, method = "GET", body) {
    const response = await fetch(new URL("api/" + route, await boardUrl()), {
      method,
      redirect: "error",
      headers: body ? { "content-type": "application/json", "x-taskboard-user-id":"local-user", "x-taskboard-user-name":encodeURIComponent(userName) } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
    const result = await response.json();
    if (!response.ok) return {isError:true,content:[{type:"text",text:result.error?.message || `HTTP ${response.status}` }],structuredContent:{status:response.status,code:result.error?.code}};
    return { content: [{ type: "text", text: JSON.stringify(result) }], structuredContent: result };
  }

  const id = z.string().min(1).max(128);
  const taskId = id.describe("The task's id field from list_tasks.");
  const version = z.number().int().positive().describe("Current task version returned by the board.");
  const status = z.enum(TASK_STATUSES);
  const binding = {
    threadId:z.string().optional(), threadBinding:z.object({
      codexHostId:z.string(), codexProjectId:z.string(), codexProjectKind:z.enum(["local","remote"]),
      threadId:z.string(), workspacePath:z.string(),
    }).optional(),
  };
  const fields = {
    ...binding,
    assigneeTarget:z.enum(["current-user","codex-agent"]).optional(),
    developmentContext:z.union([
      z.object({type:z.literal("branch"),branch:z.string()}),
      z.object({type:z.literal("worktree"),path:z.string(),branch:z.string().nullable()}),
    ]).nullable().optional(),
    recurrence:z.object({unit:z.enum(["day","week","month","year"]),interval:z.number().int().positive()}).nullable().optional(),
    title: z.string().trim().min(1).max(240).optional(),
    description: z.string().max(100000).optional(),
    priority: z.enum(TASK_PRIORITIES).optional(),
    labels: z.array(z.string()).optional(),
    startDate: z.iso.date().nullable().optional(),
    dueDate: z.iso.date().nullable().optional(),
  };
  const taskPath = value => "tasks/" + encodeURIComponent(value);
  server.registerTool("list_projects", {
    description: "List projects in Joan's dashboard.", inputSchema: {}, annotations: { readOnlyHint: true },
  }, () => request("projects"));
  server.registerTool("list_tasks", {
    description: "List active board tasks, including IDs and versions for edits.",
    inputSchema: { projectId: id.optional() }, annotations: { readOnlyHint: true },
  }, ({projectId}) => request("tasks?" + new URLSearchParams(projectId ? {projectId, archived:"false"} : {archived:"false"})));
  server.registerTool("create_task", {
    description: "Create a task in the specified board project.",
    inputSchema: {...fields, projectId:id, title:fields.title.unwrap(), status:status.optional()},
  }, task => request("tasks","POST",task));
  server.registerTool("edit_task", {
    description: "Update the supplied fields of an existing board task. Read its latest version first.",
    inputSchema: {taskId, version, projectId:id.optional(), status:status.optional(), ...fields},
  }, ({taskId,...patch}) => request(taskPath(taskId),"PATCH",patch));
  server.registerTool("move_task", {
    description: "Move a board card to a status column, optionally specifying its sort order.",
    inputSchema: {...binding, taskId, version, status, sortOrder:z.number().optional()},
  }, ({taskId,...move}) => request(taskPath(taskId)+"/move","POST",move));
  server.registerTool("add_comment", {
    description: "Add a comment to an existing board task.",
    inputSchema: {...binding, taskId, body:z.string().trim().min(1).max(100000)},
  }, ({taskId,...comment}) => request(taskPath(taskId)+"/comments","POST",comment));
}
