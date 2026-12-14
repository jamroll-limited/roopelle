export class RequestError extends Error { constructor(public status: number, message: string, public fields: Record<string, string> = {}, /** The whole error response, for extras such as the lines that are short on stock. */ public body: Record<string, unknown> = {}) { super(message); } }
/** Browser requests go through the same-origin proxy, so cookies are first-party. */
export async function api<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const form = body instanceof FormData;
  let r: Response;
  try { r = await fetch(`/api/v1${path}`, { method, headers: body && !form ? { 'content-type': 'application/json' } : {}, body: form ? body : body ? JSON.stringify(body) : undefined }); }
  catch { throw new RequestError(0, 'We couldn’t reach the store. Check your connection and try again.'); }
  if (r.status === 204) return undefined as T;
  const j = await r.json().catch(() => ({}));
  if (r.status === 401 && path !== '/auth/login') window.dispatchEvent(new Event('admin:signed-out'));
  if (!r.ok) throw new RequestError(r.status, r.status >= 500 ? 'Something went wrong on our side. Please try again.' : (j.message ?? 'Request failed'), Object.fromEntries((j.errors ?? []).map((e: { path: string; message: string }) => [e.path, e.message])), j);
  return j as T;
}
