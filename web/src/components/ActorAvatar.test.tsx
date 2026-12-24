import { fireEvent, render } from "@testing-library/react";
import { expect, it } from "vitest";
import { ActorAvatar } from "./ActorAvatar";
import { visibleParticipants } from "./TaskCard";

const actor = {type:"user" as const, id:"one", name:"Sam", avatarUrl:"https://example.invalid/photo"};

it("falls back to an initial after an image failure and retries a changed URL", () => {
  const {container,rerender} = render(<ActorAvatar actor={actor}/>);
  fireEvent.error(container.querySelector("img")!);
  expect(container.querySelector("img")).toBeNull();
  expect(container.textContent).toBe("S");
  rerender(<ActorAvatar actor={{...actor, avatarUrl:"/updated"}}/>);
  expect(container.querySelector("img")?.getAttribute("src")).toBe("/updated");
});

it("groups report avatars only for display and preserves users with the same name", () => {
  const agent = {...actor, type:"agent" as const, id:"codex-first", name:"Codex"};
  const other = {...actor,id:"two"};
  const actors = [actor,agent,other,{...agent,id:"codex-second"}];
  expect(visibleParticipants(actors)).toEqual([actor,agent,other]);
  expect(actors).toHaveLength(4);
});
