'use server';
import { updateTag } from 'next/cache';
import { headers } from 'next/headers';
const API = `${process.env.API_INTERNAL_URL ?? 'http://localhost:4000'}/api/v1`;
const TAGS = new Set(['products', 'taxonomy', 'content']);
/**
 * After staff change the catalogue on a page, drops the cached data so the page they are on shows the change at once
 * (read-your-own-writes; the API's own revalidation call refreshes everyone else's pages). The caller's sign-in is checked with the API.
 */
export async function refreshAfterStaffEdit(tags: string[]): Promise<void> {
  const cookie = (await headers()).get('cookie') ?? '';
  const me = (await fetch(`${API}/auth/me`, { headers: { cookie }, cache: 'no-store' }).then((r) => (r.ok ? r.json() : null), () => null)) as { user: { isStaff: boolean; permissions: string[] } | null } | null;
  const perms = me?.user?.isStaff ? me.user.permissions : [];
  if (!perms.includes('product.write') && !perms.includes('settings.write')) throw new Error('Not allowed');
  // Anyone can call a server action, so the argument is checked like any request body.
  for (const t of Array.isArray(tags) ? tags : []) if (typeof t === 'string' && TAGS.has(t)) updateTag(t);
}
