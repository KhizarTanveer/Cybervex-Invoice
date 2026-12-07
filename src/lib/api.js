// Talks to the Cybervex API server (server/), which stores data in MongoDB.
// Cloud sync is on only when VITE_API_URL is set (e.g. "/api" when the API is
// served from the same site). Without it the app stays local-only.

const base = (import.meta.env.VITE_API_URL ?? '').replace(/\/+$/, '');
export const apiEnabled = !!base;

const SESSION_KEY = 'cybervex-invoice:v1:session';

export function loadSession() {
  try {
    const s = JSON.parse(localStorage.getItem(SESSION_KEY));
    return s?.token && s?.user?.id ? s : null;
  } catch {
    return null;
  }
}
export function saveSession(session) {
  if (session) localStorage.setItem(SESSION_KEY, JSON.stringify(session));
  else localStorage.removeItem(SESSION_KEY);
}

let onUnauthorized = () => {};
/** Called when the server says the login is no longer valid. */
export const setUnauthorizedHandler = (fn) => { onUnauthorized = fn; };

export class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

/** Calls the API. Returns the parsed JSON, or throws an ApiError with the server's message. */
export async function api(path, { method = 'GET', body } = {}) {
  const session = loadSession();
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (session) headers.Authorization = `Bearer ${session.token}`;

  const res = await fetch(`${base}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let data = null;
  try { data = await res.json(); } catch { /* not JSON */ }
  if (!res.ok) {
    if (res.status === 401 && session && path !== '/auth/login') onUnauthorized();
    throw new ApiError(data?.error || `The server answered ${res.status}.`, res.status);
  }
  return data;
}
