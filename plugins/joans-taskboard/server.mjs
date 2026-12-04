import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { createTaskboardServer } from "../../server/app.mjs";
import { registerTaskTools } from "./task-tools.mjs";
import { boardFile, taskChat } from "./routing.mjs";

const server = new McpServer({name:"joans-taskboard", version:"0.4.0"});
const uri = "ui://joans-taskboard/board.html";
const packageFile = relative => fileURLToPath(new URL(relative, import.meta.url));
const token = randomUUID();
let board;
let starting;

async function startBoard() {
  board = createTaskboardServer({
    databasePath:boardFile,
    sharedProcessAccess:true,
    dataDirectory:dirname(boardFile),
    staticDirectory:packageFile("../web"),
    skillPath:packageFile("../skills/manage-taskboard/SKILL.md"),
    instanceToken:token,
    instanceSecret:randomUUID(),
    openNativeTaskChat:async taskId => {
      const chat = await taskChat(taskId);
      await promisify(execFile)("/usr/bin/open", ["-b", "com.openai.codex", chat.url]);
      return chat;
    }
  });
  const address = await board.listen({host:"127.0.0.1", port:0});
  return `http://127.0.0.1:${address.port}`;
}

function boardOrigin() {
  starting ??= startBoard().catch(error => { starting = undefined; throw error; });
  return starting;
}

registerTaskTools(server, async () => new URL(`/${token}/`, await boardOrigin()));
registerAppResource(server,"Joan's dashboard",uri,{},async () => {
  const origin = await boardOrigin();
  const src = `${origin}/${token}/?host=native-plugin&amp;lang=en`;
  const handshake = await readFile(packageFile("./handshake.js"),"utf8");
  const html = `<!doctype html><html lang="en"><meta charset="utf-8"><title>Joan's dashboard</title>
    <style>html,body,iframe{width:100%;height:100%;margin:0;border:0;display:block}</style>
    <iframe title="Joan's dashboard" referrerpolicy="no-referrer" src="${src}"></iframe><script type="module">${handshake.replaceAll("</script","<\\/script")}</script></html>`;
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
