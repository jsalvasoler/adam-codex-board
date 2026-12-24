import manifest from "./package/.codex-plugin/plugin.json" with { type: "json" };
import { App } from "@modelcontextprotocol/ext-apps";
import { ApiError } from "../../web/src/api";

const app = new App({name:"joans-taskboard",version:manifest.version},{},{autoResize:false});
app.ontoolresult = () => {};
const root = document.getElementById("root");
try {
  await app.connect();
  window.taskboardPanel = {
    query:root.dataset.query,
    async call(name,args) {
      const options = name === "open_board_task_chat" || name === "github_reviews" ? {timeout:300_000} : undefined;
      const result = await app.callServerTool({name,arguments:args}, options);
      if (result.isError) throw new ApiError(result.structuredContent?.status || 500, {error:{
        code:result.structuredContent?.code, message:result.content?.[0]?.text || "Taskboard request failed",
      }});
      return result.structuredContent;
    },
  };
  await import("../../web/src/main.tsx");
} catch (error) { root.textContent = "Could not open the dashboard. " + error.message; }
