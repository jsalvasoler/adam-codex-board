declare global {
  interface Window {
    taskboardPanel?: {
      query: string;
      call: <T>(name: string, args: Record<string, unknown>) => Promise<T>;
    };
  }
}

export function panelQuery() {
  return globalThis.window?.taskboardPanel ? new URLSearchParams(globalThis.window?.taskboardPanel.query) : new URL(document.baseURI).searchParams;
}

export async function boardFetch(url: string, init?: RequestInit) {
  if (!globalThis.window?.taskboardPanel) return fetch(url, init);
  init?.signal?.throwIfAborted();
  const path = new URL(url).pathname + new URL(url).search;
  const {status, body} = await globalThis.window.taskboardPanel.call<{status:number; body:string}>("board_json_request", {
    path, method:init?.method ?? "GET", body:init?.body,
  });
  init?.signal?.throwIfAborted();
  return new Response(status === 204 ? null : body, {status});
}
