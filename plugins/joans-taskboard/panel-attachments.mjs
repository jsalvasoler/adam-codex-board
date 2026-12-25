import { closeSync, mkdirSync, openSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { parseAttachmentHeaders, parseDevelopmentContext, resolveAssignee } from "../../server/app.mjs";
import { JIRA_PROJECT_ID } from "../../shared/domain.mjs";
import { parseCommentCreate, parseCommentPatch, parseTaskCreate, parseTaskPatch } from "../../shared/task-input.mjs";

const maxBytes = 8 * 1024 * 1024;
const fileId = z.string().uuid();
const saveSchema = {
  action: z.enum(["create_task", "edit_task", "add_comment", "edit_comment"]),
  target: z.string().optional(),
  draft: z.string().max(512_000),
  files: z.array(z.object({
    id: fileId, filename: z.string().max(240), contentType: z.string().max(200),
    kind: z.enum(["inline", "attachment"]), data: z.string().max(4 * Math.ceil(maxBytes / 3)),
  })).min(1).max(10),
};

function saveOwner(db, action, target, draft, actor) {
  if (action === "create_task") {
    const {assigneeTarget, ...input} = parseTaskCreate(draft, parseDevelopmentContext);
    if (input.projectId === JIRA_PROJECT_ID) throw new Error("Cannot create external issues here.");
    return db.createTask({...input, actor, assignee:resolveAssignee(assigneeTarget, actor)});
  }
  if (!target) throw new Error("Missing attachment target.");
  if (action === "edit_task") {
    if (db.getTaskSource(target) === "jira") throw new Error("Cannot upload files to external issues here.");
    const {changes, version} = parseTaskPatch({description:draft.description, version:draft.version}, parseDevelopmentContext);
    return db.updateTask(target, version, changes, undefined, undefined, actor);
  }
  if (action === "add_comment") return db.createComment(target, {...parseCommentCreate(draft), actor});
  const {version, body} = parseCommentPatch(draft);
  return db.updateComment(target, version, body);
}

export function readPanelAttachment(db, directory, id) {
  const attachment = db.getAttachment(fileId.parse(id));
  if (!attachment || attachment.size > 25 * 1024 * 1024) throw new Error("Attachment is unavailable.");
  const bytes = readFileSync(join(directory, id));
  if (bytes.length !== attachment.size) throw new Error("Attachment is incomplete.");
  return {contentType:attachment.contentType, data:bytes.toString("base64")};
}

export function savePanelAttachments(db, directory, actor, input) {
  const {action, target, draft:json, files} = z.object(saveSchema).parse(input);
  const draft = JSON.parse(json);
  const isComment = action.endsWith("_comment");
  const text = isComment ? draft.body : draft.description;
  if (typeof text !== "string" || /<!--taskboard-inline-(image|attachment):/.test(text))
    throw new Error("Remove unresolved attachments and retry.");
  let total = 0;
  const entries = files.map(({id, filename, contentType, kind, data}) => {
    const metadata = parseAttachmentHeaders({headers:{
      "x-taskboard-filename":encodeURIComponent(filename), "content-type":contentType, "x-taskboard-attachment-kind":kind,
    }});
    const bytes = Buffer.from(data, "base64");
    total += bytes.length;
    if (total > maxBytes || bytes.toString("base64") !== data || !text.includes("api/attachments/"+id+"/"))
      throw new Error("Invalid attachment or upload exceeds 8 MiB.");
    return {metadata:{...metadata,id,size:bytes.length}, bytes};
  });
  const written = [];
  mkdirSync(directory, {recursive:true, mode:0o700});
  try {
    return db.withTransaction(() => {
      // A lost MCP response may have followed a successful commit. A retry
      // supplies the same file IDs. Never create a second owner in this case.
      const prior = entries.map(({metadata})=>db.getAttachment(metadata.id));
      if (prior.some(Boolean)) {
        const first = prior.find(Boolean);
        const owner = isComment ? db.getComment(first.commentId) : db.getTask(first.taskId);
        if (!owner || (target && target !== (action === "add_comment" ? first.taskId : owner.id))
          || (isComment ? owner.body : owner.description) !== text.trim()
          || (!isComment && first.commentId) || (action === "create_task" && owner.title !== draft.title.trim())
          || prior.some((file,i)=>!file || file.taskId !== first.taskId || file.commentId !== first.commentId
            || file.filename !== entries[i].metadata.filename || file.contentType !== entries[i].metadata.contentType
            || file.kind !== entries[i].metadata.kind || !readFileSync(join(directory,file.id)).equals(entries[i].bytes)))
          throw new Error("An earlier upload was saved. Check the task before retrying.");
        return owner;
      }
      const owner = saveOwner(db, action, target, draft, actor);
      for (const {metadata,bytes} of entries) {
        const path = join(directory, metadata.id);
        const fd = openSync(path, "wx", 0o600);
        written.push(path);
        try { writeFileSync(fd, bytes); } finally { closeSync(fd); }
        if (isComment) db.createCommentAttachment(owner.id, metadata);
        else db.createAttachment(owner.id, metadata);
      }
      return isComment ? db.getComment(owner.id) : db.getTask(owner.id);
    });
  } catch (error) {
    for (const path of written) {
      try { unlinkSync(path); } catch { console.error("Could not clean up an incomplete upload."); }
    }
    throw error;
  }
}

export function registerPanelAttachments(server, getDatabase, directory, name) {
  const actor = {type:"user", id:"local-user", name, avatarUrl:null};
  const _meta = {ui:{visibility:["app"]}};
  server.registerTool("save_panel_attachments", {inputSchema:saveSchema, _meta}, async input => {
    const owner = savePanelAttachments(await getDatabase(), directory, actor, input);
    return {content:[], structuredContent:{owner}};
  });
  server.registerTool("read_panel_attachment", {inputSchema:{id:fileId}, _meta}, async ({id}) => ({
    content:[], structuredContent:readPanelAttachment(await getDatabase(), directory, id),
  }));
}
