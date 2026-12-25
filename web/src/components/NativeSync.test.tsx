import { cleanup, render, act } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { LocalRealtimeSync } from "../App";
import { editDecision } from "../taskEdits";
import { updateTask } from "../api";
import type { Task } from "../types";

afterEach(()=>{cleanup(); vi.useRealTimers(); delete window.taskboardPanel;});

function setup(call: ReturnType<typeof vi.fn>) {
  window.taskboardPanel = {query:"",call:call as NonNullable<Window["taskboardPanel"]>["call"]};
}
const first = {title:"First",description:"Original",version:1};

it("keeps the newer client edit on untouched blur and protects both dirty fields",()=>{
  const latest = {title:"New title",description:"New description",version:2};
  for (const field of ["title","description"] as const) {
    expect(editDecision(first, latest, field, first[field])).toBe("unchanged");
    expect(editDecision(first, latest, field, "My draft")).toBe("conflict");
  }
  expect(editDecision(first, latest, "description", "Rendered fallback", "Rendered fallback")).toBe("unchanged");
});

it("merges an unrelated client status change by patching only the edited field",async()=>{
  const latest = {...first,id:"card",version:2,status:"done"} as Task;
  const call = vi.fn(async()=>({task:latest}));
  setup(call);
  expect(editDecision(first,latest,"title","Mine")).toBe("save");
  await updateTask(latest,{title:"Mine"});
  expect(call).toHaveBeenCalledWith("edit_task",{taskId:"card",version:2,title:"Mine"});
});

it("applies a delayed first version, retries failed and superseded reads without another edit",async()=>{
  vi.useFakeTimers();
  let version = 2;
  const call = vi.fn(async()=>{
    await new Promise(resolve=>window.setTimeout(resolve,100));
    return {version,activity:{}};
  });
  setup(call);
  const props = {
    selectedProjectId:"local",detailTaskId:"card",setActivity:vi.fn(),setConnection:vi.fn(),
    refreshProjectBoardDisplaySettings:vi.fn(),setReadmeRevision:vi.fn(),
    setCommentsRevision:vi.fn(),setAttachmentsRevision:vi.fn(),
    refreshProjectList:vi.fn(async()=>true), refreshTasks:vi.fn(async()=>true),
  };
  render(<LocalRealtimeSync {...props}/>);
  const advance = (ms:number)=>act(async()=>{ await vi.advanceTimersByTimeAsync(ms); });
  expect(props.refreshTasks).not.toHaveBeenCalled();
  await advance(100);
  expect(props.setCommentsRevision).toHaveBeenCalledTimes(1);
  version++;
  props.refreshTasks.mockResolvedValueOnce(false);
  await advance(2600);
  expect(props.refreshTasks).toHaveBeenCalledTimes(2);
  expect(props.setCommentsRevision).toHaveBeenCalledTimes(1);
  props.refreshProjectList.mockResolvedValueOnce(false);
  await advance(5100);
  expect(props.setCommentsRevision).toHaveBeenCalledTimes(1);
  await advance(10100);
  expect(props.setCommentsRevision).toHaveBeenCalledTimes(2);
  await advance(2600);
  expect(props.refreshTasks).toHaveBeenCalledTimes(4);
});
