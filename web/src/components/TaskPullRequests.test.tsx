import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { TaskPullRequests } from "./TaskPullRequests";

afterEach(()=>{cleanup();delete window.taskboardPanel;});

const url="https://github.com/example/demo/pull/42";
const pull={url,title:"Check startup",repo:"example/demo",number:42,threads:[],review:true,state:"Open"};
it("detaches a manual link without losing the imported review or opening a chat",async()=>{
  let manual=false;
  const call=vi.fn(async (_name:string,args:Record<string,unknown>)=>{
    if (args.action==="attach") manual=true;
    if (args.action==="detach") manual=false;
    return {pulls:[{...pull,manual}]};
  });
  window.taskboardPanel={query:"",call:call as NonNullable<Window["taskboardPanel"]>["call"]};
  render(<TaskPullRequests taskId="card"/>);
  expect((await screen.findByRole("link")).getAttribute("href")).toBe(url);
  fireEvent.click(screen.getByText("＋ Attach"));
  const input=screen.getByRole("textbox");
  fireEvent.change(input,{target:{value:url}});
  fireEvent.keyDown(input,{key:"Enter"});
  fireEvent.click(await screen.findByLabelText("Detach manual link example/demo#42"));
  await waitFor(()=>expect(screen.queryByLabelText(/Detach/)).toBeNull());
  expect(screen.getAllByRole("link")).toHaveLength(1);
  expect(call.mock.calls.every(([name])=>name==="task_pull_requests")).toBe(true);
});

it("renders cached thread links before fetching metadata and preserves them offline",async()=>{
  const row={...pull,review:false,threads:[{threadId:"a",title:"Investigation"}]};
  const call=vi.fn(async (_name:string,args:Record<string,unknown>)=>({pulls:[{...row,failed:args.action==="details"?1:0}]}));
  window.taskboardPanel={query:"",call:call as NonNullable<Window["taskboardPanel"]>["call"]};
  render(<TaskPullRequests taskId="card"/>);
  await screen.findByRole("status");
  expect(screen.getByText("Investigation")).toBeTruthy();
  expect(screen.getByRole("link").getAttribute("href")).toBe(url);
});
