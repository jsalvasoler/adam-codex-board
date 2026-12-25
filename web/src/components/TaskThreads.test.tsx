import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ChatOptions, LinkedChat } from "./TaskChatDialog";
import { TaskThreads, reportTitle } from "./TaskThreads";

const first: LinkedChat = {
  title:"Compare results", threadId:"one", hostId:"local", cwd:"/repo/main", managed:true, reportBack:false,
  activity:{hostId:"local",threadId:"one",title:"Compare results",state:"input",unread:true,turnId:"turn-1"},
};
const fork: LinkedChat = {...first,threadId:"two",parentThreadId:"one",cwd:"/repo/test",managed:false,activity:undefined};
const remote: LinkedChat = {...first,hostId:"other",activity:undefined};
function setup(chats: LinkedChat[]) {
  const options: ChatOptions = {chats,hosts:[{id:"local",name:"Local"},{id:"other",name:"Remote"}],presets:[]};
  const call = vi.fn(async (_name:string,_args:Record<string,unknown>)=>options);
  window.taskboardPanel = {query:"",call:call as NonNullable<Window["taskboardPanel"]>["call"]};
  const props = {taskId:"card",revision:0,opening:false,onNew:vi.fn(),onActivityChange:vi.fn()};
  return {options,call,props};
}

afterEach(()=>{cleanup();delete window.taskboardPanel;});

it("leaves an empty task idle and separates creation from review", async()=>{
  const {call,props}=setup([]);
  render(<TaskThreads {...props}/>);
  await screen.findByText("No threads yet");
  expect(call.mock.calls).toEqual([["task_chat_options",{taskId:"card"}]]);
  fireEvent.click(screen.getByRole("button",{name:"New thread"}));
  fireEvent.click(screen.getByText("Review PR…"));
  expect(props.onNew.mock.calls).toEqual([[false],[true]]);
});

it("shows a cached thread while offline without opening or reading it",async()=>{
  const {call,props,options}=setup([first]);
  call.mockResolvedValueOnce(options).mockRejectedValueOnce(new Error("Host offline"));
  render(<TaskThreads {...props}/>);
  await screen.findByText("Host offline");
  expect(screen.getByText("Needs input")).toBeTruthy();
  expect(call.mock.calls.every(([name])=>name==="task_chat_options")).toBe(true);
  fireEvent.click(screen.getByText("Compare results"));
  expect(call).toHaveBeenLastCalledWith("open_board_task_chat",{hostId:"local",taskId:"card",threadId:"one",readTurnId:"turn-1"});
});

it("preserves order during refresh and targets the selected host, thread and turn",async()=>{
  const {call,props,options}=setup([first,fork,remote]);
  call.mockResolvedValueOnce(options).mockResolvedValueOnce({...options,chats:[remote,fork,first]});
  const view=render(<TaskThreads {...props}/>);
  await screen.findByText("From Compare results");
  await waitFor(()=>expect(call).toHaveBeenCalledTimes(3));
  view.rerender(<TaskThreads {...props} activity={[{...first.activity!,state:"working",unread:false}]}/>);
  const groups=screen.getAllByRole("group");
  expect(within(groups[0]).getByText("Agent working")).toBeTruthy();
  expect(within(groups[1]).getByText("Linked only")).toBeTruthy();
  expect(call).toHaveBeenCalledTimes(3);
  fireEvent.click(within(groups[2]).getByText("Compare results"));
  expect(call).toHaveBeenLastCalledWith("open_board_task_chat",{hostId:"other",taskId:"card",threadId:"one",readTurnId:undefined});
});

it("keeps reporting, adoption and read actions scoped to one thread",async()=>{
  const {call,props}=setup([first,fork]);
  render(<TaskThreads {...props}/>);
  const [a,b]=await screen.findAllByRole("group");
  const toggle=()=>fireEvent.click(within(a).getByLabelText("Options for Compare results"));
  toggle();
  fireEvent.keyDown(a,{key:"Escape"});
  expect(screen.queryByText("Mark as read")).toBeNull();
  toggle();
  fireEvent.click(screen.getByText("Mark as read"));
  await waitFor(()=>expect(props.onActivityChange).toHaveBeenCalledTimes(1));
  expect(call).toHaveBeenLastCalledWith("set_chat_options",{taskId:"card",threadId:"one",hostId:"local",readTurnId:"turn-1"});
  toggle();
  fireEvent.click(screen.getByRole("checkbox"));
  await waitFor(()=>expect(props.onActivityChange).toHaveBeenCalledTimes(2));
  expect(call).toHaveBeenLastCalledWith("set_chat_options",{taskId:"card",threadId:"one",hostId:"local",reportBack:true});
  fireEvent.click(within(b).getByLabelText("Options for Compare results"));
  fireEvent.click(screen.getByText("Manage chat"));
  await waitFor(()=>expect(props.onActivityChange).toHaveBeenCalledTimes(3));
  expect(call).toHaveBeenLastCalledWith("set_chat_options",{taskId:"card",threadId:"two",hostId:"local",adopt:true});
});

it("identifies report sources across hosts, duplicate names, renames and missing metadata",()=>{
  const {options}=setup([first,fork,remote]);
  expect(reportTitle(options,"local","one")).toBe("Compare results · Local · one");
  expect(reportTitle(options,"other","one")).toBe("Compare results · Remote");
  options.chats[0]={...first,title:"Updated title"};
  expect(reportTitle(options,"local","one")).toBe("Updated title");
  expect(reportTitle(options,"local","unavailable")).toBe("Thread vailable · Local");
});

it("requests a full scan only for explicit refreshes", async()=>{
  const {call,props}=setup([first]);
  const view=render(<TaskThreads {...props}/>);
  await waitFor(()=>expect(call).toHaveBeenCalledTimes(3));
  expect(call).toHaveBeenLastCalledWith("task_chat_options",{taskId:"card",discoverForks:true});
  fireEvent.click(screen.getByLabelText("Refresh threads"));
  await waitFor(()=>expect(call).toHaveBeenCalledTimes(6));
  expect(call).toHaveBeenLastCalledWith("task_chat_options",{taskId:"card",discoverForks:true,fullScan:true});
  view.rerender(<TaskThreads {...props} revision={1}/>);
  await waitFor(()=>expect(call).toHaveBeenCalledTimes(9));
  expect(call).toHaveBeenLastCalledWith("task_chat_options",{taskId:"card",discoverForks:true});
});
