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
import { appServer, boardFile, stateDir, taskChat } from "./routing.mjs";

let settings = {};
try { settings = JSON.parse(await readFile(join(stateDir, "settings.json"), "utf8")); }
catch (error) { if (error.code !== "ENOENT") throw error; }
const greetingName = settings.greetingName || userInfo().username;
const dashboardTitle = settings.dashboardTitle || "Taskboard";
const server = new McpServer({name:"joans-taskboard", version:"0.5.0"});
const uri = "ui://joans-taskboard/board.html";
const packageFile = relative => fileURLToPath(new URL(relative, import.meta.url));
const token = randomUUID();
let board;
let starting;

async function openTaskChat(taskId) {
  const chat = await taskChat(taskId);
  await promisify(execFile)("/usr/bin/open", ["-b", "com.openai.codex", chat.url]);
  return chat;
}

async function startBoard() {
  board = createTaskboardServer({
    databasePath:boardFile,
    sharedProcessAccess:true,
    remoteAppServerFactory:appServer,
    dataDirectory:dirname(boardFile),
    staticDirectory:packageFile("../web"),
    skillPath:packageFile("../skills/manage-taskboard/SKILL.md"),
    instanceToken:token,
    instanceSecret:randomUUID(),
    openNativeTaskChat:openTaskChat,
  });
  const address = await board.listen({host:"127.0.0.1", port:0});
  return `http://127.0.0.1:${address.port}`;
}

function boardOrigin() {
  starting ??= startBoard().catch(error => { starting = undefined; throw error; });
  return starting;
}

registerTaskTools(server, async () => new URL(`/${token}/`, await boardOrigin()), greetingName);
server.registerTool("open_board_task_chat", {
  description:"Open the task's saved local or SSH chat.",inputSchema:{taskId:z.string().min(1)},
  _meta:{ui:{visibility:["app"]}}
}, async ({taskId}) => {
  const chat = await openTaskChat(taskId);
  return {content:[{type:"text",text:"Opened task chat"}],structuredContent:{threadId:chat.threadId}};
});
registerAppResource(server,"Joan's dashboard",uri,{},async () => {
  const origin = await boardOrigin();
  const query = new URLSearchParams({host:"native-plugin",lang:"en",greetingName,dashboardTitle});
  const src = `${origin}/${token}/?${query.toString().replaceAll("&","&amp;")}`;
  const title = dashboardTitle.replace(/[&<>"']/g, char => `&#${char.charCodeAt(0)};`);
  const handshake = await readFile(packageFile("./handshake.js"),"utf8");
  const html = `<!doctype html><html lang="en"><meta charset="utf-8"><title>${title}</title>
    <style>html,body,iframe{width:100%;height:100%;margin:0;border:0;display:block}</style>
    <iframe title="${title}" referrerpolicy="no-referrer" data-src="${src}"></iframe><script type="module">${handshake.replaceAll("</script","<\\/script")}</script></html>`;
  return {contents:[{uri,mimeType:RESOURCE_MIME_TYPE,text:html,_meta:{
    ui:{csp:{frameDomains:[origin]}},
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
