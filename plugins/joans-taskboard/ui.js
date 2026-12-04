import { App } from "@modelcontextprotocol/ext-apps";

const app = new App({name:"joans-taskboard",version:"0.5.0"},{},{autoResize:false});
const frame = document.querySelector("iframe");
const origin = new URL(frame.dataset.src).origin;
const allowed = new Set(["list_projects","list_tasks","create_task","edit_task","move_task","add_comment","open_board_task_chat"]);
window.addEventListener("message",async event => {
  if (event.origin !== origin || event.source !== frame.contentWindow ||
      event.data?.type !== "joans-taskboard-tool" || !allowed.has(event.data.name)) return;
  const [port] = event.ports;
  if (!port) return;
  try {
    const result = await app.callServerTool({name:event.data.name, arguments:event.data.args});
    if (result.isError) {
      port.postMessage({error:result.content?.[0]?.text || "Taskboard request failed", ...result.structuredContent});
    } else port.postMessage({value:result.structuredContent});
  } catch (error) { port.postMessage({error:error.message}); }
  finally { port.close(); }
});
app.ontoolresult = () => {};
await app.connect();
frame.src = frame.dataset.src;
