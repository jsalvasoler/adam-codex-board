import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createSkillReader } from "../plugins/joans-taskboard/skill-reader.mjs";

test("retiring the plugin preserves its instructions and still reloads personal skills", t => {
  const home = mkdtempSync(join(tmpdir(), "skill-reader-"));
  t.after(() => rmSync(home, {recursive:true, force:true}));
  const file = join(home, "bundle.md");
  writeFileSync(file, "Base");
  const read = createSkillReader(file, home);
  rmSync(file);
  assert.equal(read(), "Base");
  assert.throws(() => read("../other"), /installed skill name/);
  const extra = join(home, "skills", "custom");
  mkdirSync(extra, {recursive:true});
  for (const text of ["First", "Second"]) {
    writeFileSync(join(extra,"SKILL.md"), "---\nname: custom\n---\n"+text);
    assert.equal(read("custom"), "Base\n\n"+text);
  }
  rmSync(join(extra,"SKILL.md"));
  assert.throws(() => read("custom"), e => /personal skill/.test(e.message) && !e.message.includes(home));
  assert.throws(() => createSkillReader(file, home)(), e => /Restart Codex/.test(e.message) && !e.message.includes(home));
});
