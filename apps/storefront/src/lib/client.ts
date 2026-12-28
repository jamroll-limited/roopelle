export class RequestError extends Error { constructor(public status: number, message: string, public fields: Record<string, string> = {}) { super(message); } }
/** Browser requests go through the same-origin proxy, so cookies are first-party. */
export async function api<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const form = body instanceof FormData;
  let r: Response;
  // A cart change is shown before it is saved, so it must still arrive when the customer leaves the page right away.
  try { r = await fetch(`/api/v1${path}`, { method, keepalive: method !== 'GET' && path.startsWith('/cart'), headers: body && !form ? { 'content-type': 'application/json' } : {}, body: form ? body : body ? JSON.stringify(body) : undefined }); }
  catch { throw new RequestError(0, 'We couldn’t reach the store. Check your connection and try again.'); }
  if (r.status === 204) return undefined as T;
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new RequestError(r.status, r.status >= 500 ? 'Something went wrong on our side. Please try again.' : (j.message ?? 'Request failed'), Object.fromEntries((j.errors ?? []).map((e: { path: string; message: string }) => [e.path, e.message])));
  return j as T;
}
