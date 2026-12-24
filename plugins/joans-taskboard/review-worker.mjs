import { TaskboardDatabase } from "../../server/database.mjs";
import { reviewSync } from "./review-sync.mjs";
import { existsSync } from "node:fs";

const [dir,file]=process.argv.slice(2);
if (!file || !existsSync(file)) throw new Error("Missing task database.");
let board;
try {
  await reviewSync(()=>board=new TaskboardDatabase(file,{sharedProcessAccess:true}),dir,{action:"tick"});
} finally { board?.database.close(); }
