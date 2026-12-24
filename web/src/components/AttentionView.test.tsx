import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { Task } from "../types";
import type { ChatActivity } from "../taskConversations";
import { AttentionView, attentionGroups, markResultRead } from "./AttentionView";
import { reviewFlagsFor, type ReviewRow } from "./ReviewSync";

afterEach(cleanup);
const task={id:"card",title:"Improve startup",identifier:"T-1",status:"in_progress"} as Task;
const input:ChatActivity={threadId:"first",hostId:"local",state:"input",title:"Investigate",unread:false,preview:"Which option?"};
const working:ChatActivity={...input,threadId:"second",state:"working",title:"Measure",preview:undefined};
const result:ChatActivity={...input,hostId:"other",state:"idle",unread:true,turnId:"done",preview:"Ready"};
const request:ReviewRow={taskId:"card",key:"repo#1",repo:"example/repo",number:1,title:"Change",author:"owner",status:"Ready",unread:true,event:"event"};
const flags=reviewFlagsFor([request]);

it("counts a task once, prioritizes questions and keeps every other reason",()=>{
  const data=attentionGroups([task],{card:[working,result,input]},flags);
  expect(data.count).toBe(1);
  expect(data.groups.input[0].chats).toEqual([input,result,working]);
  expect(data.groups.input[0].requests).toEqual([request]);
  expect(Object.values(data.groups).flat()).toHaveLength(1);
  expect(attentionGroups([task],{card:[working,result]},flags).groups.result).toHaveLength(1);
  expect(attentionGroups([task],{card:[working]},flags).groups.request).toHaveLength(1);
  expect(attentionGroups([task],{card:[working]},{}).groups.working).toHaveLength(1);
  expect(attentionGroups([{...task,status:"in_review"}],{},{}).groups.waiting).toHaveLength(1);
  expect(attentionGroups([task],{},{}).groups.waiting).toHaveLength(0);
});

it("keeps unread results offline without claiming agents are still working",()=>{
  const offline=attentionGroups([task],{card:[working]}, {},true);
  expect(offline.groups.unknown).toHaveLength(1);
  expect(offline.count).toBe(0);
  expect(attentionGroups([task],{card:[result]}, {},true).groups.result[0].chats[0].state).toBe("unknown");
});

it("acknowledges only the exact displayed result",()=>{
  const otherHost={...result,hostId:"elsewhere"};
  const newer={...result,turnId:"later"};
  const current={card:[result,otherHost,{...result,threadId:"another"}],other:[result]};
  const next=markResultRead(current,"card",result);
  expect(next.card.map(x=>x.unread)).toEqual([false,true,true]);
  expect(next.other[0].unread).toBe(true);
  expect(markResultRead({card:[newer]},"card",result).card[0].unread).toBe(true);
});

it("does not consume results on render and targets each thread and review independently",async()=>{
  const second={...request,key:"repo#2",number:2,event:"second"};
  const reviews=reviewFlagsFor([{...request,unread:false},second,{...request,pending:true}]);
  const groups=attentionGroups([task],{card:[input,result]},reviews);
  const onTask=vi.fn(),onChat=vi.fn(),onReview=vi.fn();
  render(<AttentionView {...{groups,onTask,onChat,onReview}} offline={false}/>);
  expect(onChat).not.toHaveBeenCalled();
  expect(onReview).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText(task.title));
  expect(onTask).toHaveBeenCalledWith(task);
  fireEvent.click(screen.getByText("Which option?"));
  expect(onChat).toHaveBeenCalledWith(task.id,input,false);
  const mark=screen.getByRole("button",{name:/Mark result read/});
  await waitFor(()=>expect(mark.hasAttribute("disabled")).toBe(false));
  fireEvent.click(mark);
  expect(onChat).toHaveBeenCalledWith(task.id,result,true);
  const review=screen.getByRole("button",{name:/Mark review request read/});
  await waitFor(()=>expect(review.hasAttribute("disabled")).toBe(false));
  fireEvent.click(review);
  expect(onReview).toHaveBeenCalledWith(second);
  await waitFor(()=>expect(review.hasAttribute("disabled")).toBe(false));
});
