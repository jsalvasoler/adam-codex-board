import { copyFile, mkdir, rename, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execute=promisify(execFile);
const escape=s=>s.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;");
const label="com.joans-taskboard.github-reviews";

export async function installWorker(dir) {
  const target=join(dir,"review-worker.mjs");
  const source=new URL("./review-worker.mjs",import.meta.url);
  try { await copyFile(source,target+"."+process.pid); }
  catch (error) {
    if (error.code === "ENOENT") throw new Error("Review worker unavailable. Restart Codex to load the latest dashboard.");
    throw error;
  }
  await rename(target+"."+process.pid,target);
  return target;
}

export async function scheduleReviews(dir,file,enable,name=label) {
  if (typeof enable!=="boolean") throw new Error("Choose whether to enable background sync.");
  if (process.platform!=="darwin") throw new Error("Background sync requires macOS.");
  const agentDir=join(homedir(),"Library","LaunchAgents");
  const plist=join(agentDir,name+".plist");
  const domain="gui/"+process.getuid();
  const control=(...args)=>execute("/bin/launchctl",args,{timeout:15000});
  // Prepare the replacement before stopping a working schedule.
  const worker=enable ? await installWorker(dir) : null;
  if (existsSync(plist)) {
    await control("bootout",domain+"/"+name).catch(error=>{
      if (!/No such process|Could not find service/.test(error.stderr)) throw error;
    });
    await rm(plist);
  }
  if (!enable) return;
  await mkdir(agentDir,{recursive:true});
  const args=[process.execPath,worker,dir,file];
  // Wake once per minute. The worker checks elapsed time to catch up after sleep.
  const xml=`<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>Label</key><string>${escape(name)}</string>
<key>ProgramArguments</key><array>${args.map(s=>"<string>"+escape(s)+"</string>").join("")}</array>
<key>StartInterval</key><integer>60</integer>
<key>RunAtLoad</key><true/>
</dict></plist>`;
  await writeFile(plist,xml,{mode:0o600});
  try {await control("bootstrap",domain,plist);}
  catch (error) {await rm(plist,{force:true});throw error;}
}
