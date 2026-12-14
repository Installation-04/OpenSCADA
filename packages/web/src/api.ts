/** Fired when the server answers 401: the session ended, the app must show the login again. */
export const UNAUTHORIZED_EVENT = 'openscada:unauthorized';

/** `fetch` for the server API: sends the session cookie and reports a lost session. */
export async function apiFetch(input: string, init?: RequestInit): Promise<Response> {
  const res = await fetch(input, { credentials: 'same-origin', ...init });
  if (res.status === 401 && typeof window !== 'undefined')
    window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
  return res;
}

export async function apiJson<T>(
  method: string,
  url: string,
  body?: unknown,
): Promise<{ status: number; ok: boolean; data: T }> {
  const res = await apiFetch(url, {
    method,
    ...(body !== undefined
      ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
      : {}),
  });
  let data: unknown = {};
  try {
    data = await res.json();
  } catch {
    /* empty body */
  }
  return { status: res.status, ok: res.ok, data: data as T };
}
