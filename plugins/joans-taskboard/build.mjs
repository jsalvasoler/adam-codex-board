import { build } from "esbuild";
import { cp, mkdir, rm, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";

execFileSync("npm", ["run", "build:web"], {cwd:"../..", stdio:"inherit"});
await rm("package/web",{recursive:true,force:true});
await cp("../../dist/web","package/web",{recursive:true});
await rm("package/skills/manage-taskboard",{recursive:true,force:true});
await cp("native-skills/manage-taskboard","package/skills/manage-taskboard",{recursive:true});
await mkdir("package/runtime",{recursive:true});
await cp("../../server/codex-slash-commands-0.139.0.json","package/runtime/codex-slash-commands-0.139.0.json");
await build({
  entryPoints:{"runtime/review-worker":"review-worker.mjs","runtime/server":"server.mjs","runtime/ai-turn-owner":"../../server/ai-turn-owner.mjs","cli/taskctl":"../../cli/taskctl.mjs"},
  bundle:true,platform:"node",format:"esm",outdir:"package",outExtension:{".js":".mjs"},
  banner:{js:'import {createRequire} from "node:module"; const require=createRequire(import.meta.url);'}
});
await writeFile("package/.mcp.json",JSON.stringify({mcpServers:{"joans-taskboard":{command:"./launch",cwd:"."}}},null,2)+"\n");

await build({
  entryPoints:["ui.js"],bundle:true,format:"esm",jsx:"automatic",minify:true,
  define:{"process.env.NODE_ENV":'"production"'},
  loader:{".svg":"dataurl",".png":"dataurl",".woff":"dataurl",".woff2":"dataurl",".ttf":"dataurl"},
  outfile:"package/runtime/handshake.js",
});
