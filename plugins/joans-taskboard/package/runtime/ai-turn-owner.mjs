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
function signalProcessTree(child2, signal) {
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
  stdio: "inherit"
});
var control = new Socket({ fd: 3, readable: true, writable: false });
var terminateGroup = () => {
  try {
    process.kill(-process.pid, "SIGKILL");
    return;
  } catch {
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
