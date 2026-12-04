import {createRequire} from "node:module"; const require=createRequire(import.meta.url);

// ../../server/ai-turn-owner.mjs
import { spawn } from "node:child_process";
import { Socket } from "node:net";

// ../../shared/executable-command.mjs
import path from "node:path";
var NODE_SCRIPT_EXTENSIONS = /* @__PURE__ */ new Set([".cjs", ".js", ".mjs"]);
function executableCommand(executable2, args = []) {
  if (NODE_SCRIPT_EXTENSIONS.has(path.extname(executable2).toLowerCase())) {
    return {
      executable: process.execPath,
      args: [executable2, ...args]
    };
  }
  return { executable: executable2, args };
}

// ../../shared/process-tree.mjs
import { spawnSync } from "node:child_process";
function signalProcessTree(child2, signal) {
  if (process.platform === "win32" && Number.isInteger(child2?.pid)) {
    const result = spawnSync(
      "taskkill.exe",
      ["/PID", String(child2.pid), "/T", "/F"],
      { stdio: "ignore", windowsHide: true }
    );
    if (result.error || result.status !== 0) {
      try {
        child2.kill(signal);
      } catch {
      }
    }
    return;
  }
  if (Number.isInteger(child2?.pid)) {
    try {
      process.kill(-child2.pid, signal);
      return;
    } catch {
    }
  }
  try {
    child2?.kill(signal);
  } catch {
  }
}

// ../../server/ai-turn-owner.mjs
var [executable, encodedArgs] = process.argv.slice(2);
if (!executable || !encodedArgs) process.exit(2);
var command = executableCommand(executable, JSON.parse(encodedArgs));
var child = spawn(command.executable, command.args, {
  env: process.env,
  stdio: "inherit",
  windowsHide: true
});
var control = new Socket({ fd: 3, readable: true, writable: false });
var terminateGroup = () => {
  if (process.platform !== "win32") {
    try {
      process.kill(-process.pid, "SIGKILL");
      return;
    } catch {
    }
  }
  signalProcessTree(child, "SIGKILL");
  process.exit(1);
};
control.once("end", terminateGroup);
control.once("error", terminateGroup);
control.resume();
child.once("error", (error) => {
  process.stderr.write(`${error.message}
`);
  process.exit(1);
});
child.once("exit", (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  else process.exit(code ?? 1);
});
