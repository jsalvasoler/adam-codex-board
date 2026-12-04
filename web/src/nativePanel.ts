declare global {
  interface Window {
    taskboardPanel?: {
      query: string;
      call: <T>(name: string, args: Record<string, unknown>) => Promise<T>;
    };
  }
}

export function panelQuery() {
  return window.taskboardPanel ? new URLSearchParams(window.taskboardPanel.query) : new URL(document.baseURI).searchParams;
}

export function boardFetch(url: string, init?: RequestInit) {
  if (!window.taskboardPanel) return fetch(url, init);
  const path = new URL(url).pathname + new URL(url).search;
  return window.taskboardPanel.call<{status:number; body:string}>("board_json_request", {
    path, method:init?.method ?? "GET", body:init?.body,
  }).then(({status, body}) => new Response(status === 204 ? null : body, {status}));
}
