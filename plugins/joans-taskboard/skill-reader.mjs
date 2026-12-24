import { readFileSync } from "node:fs";
import { join } from "node:path";

// A running MCP server can outlive its installation directory. Only the
// bundled instructions are immutable. Re-read personal instructions each time.
export function createSkillReader(file, codexHome) {
  let base;
  try { base = readFileSync(file, "utf8"); }
  catch { base = ""; }

  return function readSkill(additionalSkill) {
    if (!base.trim()) {
      throw new Error("Dashboard instructions unavailable. Restart Codex to load the latest plugin or reinstall the dashboard.");
    }
    if (!additionalSkill) return base;
    if (typeof additionalSkill !== "string" || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(additionalSkill)) {
      throw new Error("Set additionalSkill to an installed skill name.");
    }
    let extra;
    try { extra = readFileSync(join(codexHome, "skills", additionalSkill, "SKILL.md"), "utf8"); }
    catch { extra = ""; }
    if (!extra.trim()) {
      throw new Error("Cannot read the configured personal skill. Restore it or update additionalSkill in dashboard settings.");
    }
    return base.trimEnd()+"\n\n"+extra.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/,"").trimStart();
  };
}
