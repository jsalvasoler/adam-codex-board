import { useEffect, useState } from "react";
import type { PendingInlineAttachment, PendingInlineImage } from "./documentModel";
import { resolveInlineAttachments } from "./inlineAttachments";

type Pending = PendingInlineAttachment | PendingInlineImage;
const uploadIds = new WeakMap<Pending, string>();

async function encode(item: Pending) {
  let id = uploadIds.get(item);
  if (!id) {
    id = crypto.randomUUID();
    uploadIds.set(item, id);
  }
  const {file} = item;
  const data = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = reader.onabort = () => reject(new Error("Could not read " + file.name));
    reader.onload = () => resolve(String(reader.result).split(",", 2)[1]);
    reader.readAsDataURL(file);
  });
  return {id, filename:file.name, contentType:file.type || "application/octet-stream",
    kind:item.type === "pending-image" ? "inline" : "attachment", data};
}

export async function savePanelFiles<T>(
  action: "create_task" | "edit_task" | "add_comment" | "edit_comment",
  target: string | undefined, draft: Record<string, unknown>, pending: Pending[],
) {
  if (pending.length > 10 || pending.reduce((total,item) => total + item.file.size, 0) > 8 * 1024 * 1024)
    throw new Error("Attach at most 10 files and 8 MiB per save.");
  const files = await Promise.all(pending.map(encode));
  const field = action.endsWith("_comment") ? "body" : "description";
  const text = resolveInlineAttachments(String(draft[field]), pending, files);
  const {owner} = await window.taskboardPanel!.call<{owner:T}>("save_panel_attachments", {
    action, target, draft:JSON.stringify({...draft, [field]:text}), files,
  });
  return owner;
}

export async function readPanelFile(id:string) {
  const {data,contentType} = await window.taskboardPanel!.call<{data:string;contentType:string}>(
    "read_panel_attachment", {id},
  );
  const bytes = Uint8Array.from(atob(data), c=>c.charCodeAt(0));
  return new Blob([bytes], {type:contentType});
}

export function useAttachmentSource(src?:string) {
  const id = window.taskboardPanel ? src?.match(/^\/?api\/attachments\/([a-f0-9-]+)\/content$/i)?.[1] : undefined;
  const [preview,setPreview] = useState<{id:string; url:string}>();
  useEffect(()=>{
    if (!id) return;
    let active = true;
    let url: string | undefined;
    void readPanelFile(id).then(blob=>{
      if (!active) return;
      url = URL.createObjectURL(blob);
      setPreview({id,url});
    }).catch(()=>{ /* Keep the image's alt text when the file is unavailable. */ });
    return ()=>{ active = false; if (url) URL.revokeObjectURL(url); };
  },[id]);
  return id ? preview?.id === id ? preview.url : undefined : src;
}
