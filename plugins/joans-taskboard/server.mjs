import { registerPanelAttachments } from "./panel-attachments.mjs";
import { reviewSync } from "./review-sync.mjs";
import { scheduleReviews, installWorker } from "./review-schedule.mjs";
import { existsSync } from "node:fs";
import manifest from "./package/.codex-plugin/plugin.json" with { type: "json" };
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { userInfo } from "node:os";
import { z } from "zod";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { createTaskboardServer } from "../../server/app.mjs";
import { registerTaskTools } from "./task-tools.mjs";
import { taskPullRequests, boardActivity, setChatOptions, workspaceOptions, collectReports, appServer, boardFile, stateDir, taskChat, taskChatOptions, refreshChatNames, linkedTaskChats, chatProjects } from "./routing.mjs";

let settings = {};
try { settings = JSON.parse(await readFile(join(stateDir, "settings.json"), "utf8")); }
catch (error) { if (error.code !== "ENOENT") throw error; }
const greetingName = settings.greetingName || userInfo().username;
const dashboardTitle = settings.dashboardTitle || "Taskboard";
const server = new McpServer({name:"joans-taskboard", version:manifest.version});
const uri = "ui://joans-taskboard/board.html";
const packageFile = relative => fileURLToPath(new URL(relative, import.meta.url));
const token = randomUUID();
let board;
let starting;

async function openTaskChat(selection) {
  const chat = await taskChat(selection, () => {
    void collectReports(board.database,true).catch(error=>console.error("Task report sync:",error.message));
  });
  try {
    await promisify(execFile)("/usr/bin/open", ["-b", "com.openai.codex", chat.url]);
  } catch (error) {
    throw new Error("Chat saved, but Codex could not open it. Use Threads to reopen it without dispatching again.",{cause:error});
  }
  if (selection.threadId && selection.readTurnId)
    await setChatOptions({taskId:selection.taskId,hostId:selection.hostId,threadId:selection.threadId,readTurnId:selection.readTurnId});
  return chat;
}

async function startBoard() {
  board = createTaskboardServer({
    databasePath:boardFile,
    sharedProcessAccess:true,
    remoteAppServerFactory:appServer,
    dataDirectory:dirname(boardFile),
    staticDirectory:null,
    skillPath:packageFile("../skills/manage-taskboard/SKILL.md"),
    instanceToken:token,
    instanceSecret:randomUUID(),
  });
  if (existsSync(join(stateDir,"review-worker.mjs")) && import.meta.url.endsWith("/runtime/server.mjs")) {
    await installWorker(stateDir).catch(error=>console.error("Review worker update:",error.message));
  }
  const address = await board.listen({host:"127.0.0.1", port:0});
  void collectReports(board.database).catch(error=>console.error("Task report sync:",error.message));

  return `http://127.0.0.1:${address.port}`;
}

function boardOrigin() {
  starting ??= startBoard().catch(error => { starting = undefined; throw error; });
  return starting;
}

registerTaskTools(server, async () => new URL(`/${token}/`, await boardOrigin()), greetingName);
registerPanelAttachments(server, async () => {
  await boardOrigin();
  return board.database;
}, join(dirname(boardFile), "attachments"), greetingName);
const appOnly = {ui:{visibility:["app"]}};
server.registerTool("copy_to_clipboard", {
  description: "Copy text from the taskboard to the Mac clipboard.",
  inputSchema: {text:z.string()}, _meta:appOnly,
}, async ({text}) => {
  await new Promise((resolve, reject) => {
    const child = execFile("/usr/bin/pbcopy", [], {
      env: {...process.env, LC_ALL:"en_US.UTF-8"},
    }, error => error ? reject(error) : resolve());
    child.stdin.on("error", reject);
    child.stdin.end(text, "utf8");
  });
  return {content:[], structuredContent:{}};
});
const id = z.string().min(1);
server.registerTool("task_pull_requests", {
  inputSchema:{taskId:id,action:z.enum(["list","details","refresh","attach","detach"]),url:z.string().max(4096).optional()},
  _meta:appOnly,
},async input=>{
  await boardOrigin();
  return {content:[],structuredContent:await taskPullRequests(input)};
});
server.registerTool("task_chat_options", {
  inputSchema:{taskId:id, refreshNames:z.boolean().optional(), discoverForks:z.boolean().optional(),fullScan:z.boolean().optional()}, _meta:appOnly,
}, async ({taskId, refreshNames, discoverForks, fullScan}) => {
  await boardOrigin();
  return {content:[], structuredContent:refreshNames ? await refreshChatNames(taskId) : discoverForks ? await linkedTaskChats(taskId,fullScan) : taskChatOptions(taskId)};
});
server.registerTool("chat_projects", {
  inputSchema:{hostId:id}, _meta:appOnly,
}, async ({hostId}) => ({content:[], structuredContent:await chatProjects(hostId)}));
server.registerTool("set_chat_options", {
  inputSchema:{taskId:id,hostId:id,threadId:id,readTurnId:id.optional(),adopt:z.boolean().optional(),reportBack:z.boolean().optional(),
    commentId:id.nullable().optional(),refreshContext:z.boolean().optional()},
  _meta:appOnly,
},async selection=>{
  await boardOrigin();
  return {content:[],structuredContent:await setChatOptions(selection)};
});
server.registerTool("open_board_task_chat", {
  description:"Open a saved chat or start one in the selected host and workspace.",
  inputSchema:{taskId:id, hostId:id, requestId:id.max(128).optional(), threadId:id.optional(), readTurnId:id.optional(), projectId:id.optional(), cwd:id.optional(), commentId:id.nullable().optional(), review:z.boolean().optional(), useWorktree:z.boolean().optional(),reportBack:z.boolean().optional()},
  _meta:appOnly,
}, async selection => {
  await boardOrigin();
  const chat = await openTaskChat(selection);
  return {content:[{type:"text",text:"Opened task chat"}],structuredContent:{threadId:chat.threadId}};
});
server.registerTool("task_workspaces", {
  description:"List dashboard hosts and presets, or list projects on one selected host.",
  inputSchema:{taskId:id,hostId:id.optional()},annotations:{readOnlyHint:true},
},async ({taskId,hostId})=>{
  const result=hostId ? await chatProjects(hostId) : workspaceOptions(taskId);
  return {content:[{type:"text",text:JSON.stringify(result)}],structuredContent:result};
});
server.registerTool("dispatch_task", {
  description:"Only on explicit request. Create a linked task thread. Use a fresh requestId per assignment and reuse it for retries. Omit prompt and review to leave idle. Supply a prompt to run or review=true for a PR review. Use reportBack=true only when asked to publish one final task comment. Default chat only.",
  inputSchema:{taskId:id,hostId:id,requestId:id.max(128).optional(),projectId:id,cwd:id,commentId:id.optional(),prompt:id.optional(),review:z.boolean().optional(),useWorktree:z.boolean().optional(),reportBack:z.boolean().optional()},
},async selection=>{
  await boardOrigin();
  const chat=await openTaskChat(selection);
  return {content:[{type:"text",text:JSON.stringify(chat)}],structuredContent:chat};
});
server.registerTool("get_task", {
  description:"Read a dashboard task with comments and current version.",
  inputSchema:{taskId:id},annotations:{readOnlyHint:true},
},async ({taskId})=>{
  await boardOrigin();
  const result={task:board.database.getTask(taskId),comments:board.database.listComments(taskId)};
  return {content:[{type:"text",text:JSON.stringify(result)}],structuredContent:result};
});
server.registerTool("github_reviews",{
  _meta:appOnly,
  inputSchema:{
    action:z.enum(["status","preview","apply","sync","schedule","ack"]),
    repos:z.array(z.string().regex(/^[a-zA-Z0-9-]+\/[a-zA-Z0-9_.-]+$/)).max(20).default([]),
    autoDone:z.boolean().default(false),token:id.optional(),choices:z.record(z.string(),z.string()).optional(),
    key:id.optional(),event:id.nullable().optional(),enabled:z.boolean().default(false),
    minutes:z.number().int().min(5).max(1440).default(15),
  },
},async input=>{
  await boardOrigin();
  const result=await reviewSync(board.database,stateDir,input,{schedule:enabled=>scheduleReviews(stateDir,boardFile,enabled)});
  return {content:[],structuredContent:result};
});
server.registerTool("board_data_version",{inputSchema:{},_meta:appOnly},async () => {
  await boardOrigin();
  void collectReports(board.database).catch(error=>console.error(error.message));
  const row = board.database.database.prepare("SELECT * FROM pragma_data_version, (SELECT total_changes() AS own)").get();
  return {content:[],structuredContent:{version:row.data_version + row.own,activity:boardActivity()}};
});
server.registerTool("board_json_request",{
  inputSchema:{path:z.string(),method:z.enum(["GET","POST","PATCH","DELETE","PUT"]),body:z.string().optional()},
  _meta:appOnly,
},async ({path,method,body}) => {
  const base = new URL(`/${token}/`,await boardOrigin());
  if (!path.startsWith("/api/")) throw new Error("Expected a board API path.");
  const url = new URL(path.slice(1),base);
  if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname+"api/")) throw new Error("Invalid board API path.");
  const response = await fetch(url,{method,body,redirect:"error",headers:{
    "content-type":"application/json","x-taskboard-user-id":"local-user","x-taskboard-user-name":encodeURIComponent(greetingName),
  }});
  return {content:[],structuredContent:{status:response.status, body:await response.text()}};
});
// Keep the panel paired with this server even after an in-place upgrade.
const panel = await Promise.all(["handshake.js","handshake.css"].map(file =>
  readFile(packageFile("./"+file),"utf8"))).catch(() => null);
registerAppResource(server,"Joan's dashboard",uri,{},async () => {
  const query = new URLSearchParams({host:"native-plugin",lang:"en",greetingName,dashboardTitle,pluginVersion:manifest.version});
  const title = dashboardTitle.replace(/[&<>"']/g, char => `&#${char.charCodeAt(0)};`);
  if (!panel) throw new Error("Dashboard assets unavailable. Restart Codex or reinstall the dashboard.");
  const [script,css] = panel;
  const html = `<!doctype html><html lang="en"><meta charset="utf-8"><title>${title}</title>
    <style>${css.replace(/<\/style/gi,"<\\/style")}</style><body><div id="root" data-query="${query.toString().replaceAll("&","&amp;")}">Opening dashboard…</div>
    <script type="module">${script.replace(/<\/script/gi,"<\\/script")}</script></body></html>`;
  return {contents:[{uri,mimeType:RESOURCE_MIME_TYPE,text:html,_meta:{
    "openai/ui":{preferredDisplayMode:"fullscreen",availableDisplayModes:["inline","fullscreen"]}
  }}]};
});
registerAppTool(server,"open_taskboard",{
  title:"Open Joan's dashboard",description:"Open the taskboard and its project chats.",inputSchema:{},
  _meta:{ui:{resourceUri:uri},"openai/ui":{entrypoints:[{type:"global"}]}}
},async () => ({content:[{type:"text",text:"Joan's dashboard"}]}));

const transport = new StdioServerTransport();
await server.connect(transport);
const onClose = transport.onclose;
transport.onclose = () => { onClose?.(); if (board) void board.close(); };
process.stdin.once("end", () => { void server.close(); });
