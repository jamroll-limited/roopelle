import { timingSafeEqual } from 'node:crypto';
import { revalidateTag } from 'next/cache';
const TAGS = new Set(['products', 'taxonomy', 'content']);
/** Called by the backend after catalogue or content changes. */
export async function POST(req: Request) {
  const want = Buffer.from(process.env.REVALIDATE_SECRET ?? ''); const got = Buffer.from(req.headers.get('x-revalidate-secret') ?? '');
  if (want.length < 16 || want.length !== got.length || !timingSafeEqual(want, got)) return new Response(null, { status: 404 });
  const { tags } = (await req.json().catch(() => ({}))) as { tags?: unknown };
  for (const t of Array.isArray(tags) ? tags : []) if (TAGS.has(t)) revalidateTag(t, { expire: 0 });
  return new Response(null, { status: 204 });
}
