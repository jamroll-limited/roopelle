'use client';
import { fromMinor, toMinor } from '@roopelle/shared/money';
import type { CartDTO, ProductCardDTO, SessionUserDTO } from '@roopelle/shared';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '@/lib/client';
import { trackAddToCart, trackAddToWishlist, trackRemoveFromCart, type TrackItem } from '@/lib/tracking';

interface Store {
  cart: CartDTO | null; user: SessionUserDTO | null; ready: boolean; wishlist: ReadonlySet<string>; drawer: boolean; message: string;
  setCart: (c: CartDTO) => void; setDrawer: (o: boolean) => void; notify: (m: string) => void; refresh: () => Promise<void>;
  /** Products on their way into the cart, and cart changes the server has not answered yet. */
  adding: number; pending: number;
  /** Sends a cart change after the ones before it. Rejects when the server refuses it. */
  send: (request: () => Promise<CartDTO | null>, guess?: (c: CartDTO) => CartDTO) => Promise<void>;
  /** Shows the new quantity (0 removes the line) at once, then saves it. */
  setQuantity: (itemId: string, quantity: number) => void;
  add: (variantId: string, quantity?: number) => Promise<void>; toggleWish: (id: string, item?: TrackItem) => Promise<void>;
}
const Ctx = createContext<Store | null>(null);
export const useStore = () => { const s = useContext(Ctx); if (!s) throw new Error('StoreProvider missing'); return s; };

/** What the cart will look like, shown until the server's own totals arrive. */
function withQuantity(c: CartDTO, itemId: string, quantity: number): CartDTO {
  const items = c.items.filter((i) => quantity > 0 || i.id !== itemId).map((i) => (i.id === itemId ? { ...i, quantity, lineTotal: i.available ? fromMinor(toMinor(i.unitPrice) * quantity) : i.lineTotal } : i));
  const subtotal = items.reduce((s, i) => s + toMinor(i.lineTotal), 0);
  return { ...c, items, itemCount: items.reduce((s, i) => s + i.quantity, 0), subtotal: fromMinor(subtotal), grandTotal: fromMinor(Math.max(0, toMinor(c.grandTotal) + subtotal - toMinor(c.subtotal))), issues: items.filter((i) => i.issue).map((i) => `${i.name}: ${i.issue}`) };
}

export function StoreProvider({ children }: { children: React.ReactNode }) {
  const [cart, show] = useState<CartDTO | null>(null); const [pending, setPending] = useState(0); const [adding, setAdding] = useState(0);
  const saved = useRef<CartDTO | null>(null); const queue = useRef<Promise<unknown>>(Promise.resolve()); const waiting = useRef(0); const wanted = useRef(new Map<string, object>());
  const setCart = useCallback((c: CartDTO) => { saved.current = c; show(c); }, []);
  const [user, setUser] = useState<SessionUserDTO | null>(null);
  const [wishlist, setWish] = useState<ReadonlySet<string>>(new Set());
  const [ready, setReady] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const [message, setMessage] = useState('');
  const notify = useCallback((m: string) => { setMessage(m); }, []);
  useEffect(() => { if (!message) return; const t = setTimeout(() => setMessage(''), 5000); return () => clearTimeout(t); }, [message]);
  const refresh = useCallback(async () => {
    const [c, w, me] = await Promise.all([api<CartDTO>('/cart'), api<{ items: ProductCardDTO[] }>('/wishlist'), api<{ user: SessionUserDTO | null }>('/auth/me')]);
    setCart(c); setWish(new Set(w.items.map((i) => i.id))); setUser(me.user); setReady(true);
  }, [setCart]);
  useEffect(() => { refresh().catch(() => setReady(true)); }, [refresh]);
  // One after another, so a slow earlier answer never overwrites a later choice; the server's cart is shown once the last one is answered.
  const send = useCallback<Store['send']>((request, guess) => {
    if (guess) show((c) => c && guess(c));
    setPending(++waiting.current);
    const done = queue.current.then(request)
      .then((c) => { if (c) saved.current = c; }, async (e: Error) => { saved.current = await api<CartDTO>('/cart').catch(() => saved.current); throw e; })
      .finally(() => { setPending(--waiting.current); if (!waiting.current) show(saved.current); });
    queue.current = done.catch(() => undefined);
    return done;
  }, []);
  const setQuantity = useCallback((itemId: string, quantity: number) => {
    const prevLine = saved.current?.items.find((i) => i.id === itemId);
    const mine = {}; wanted.current.set(itemId, mine);
    // Several quick presses: only the last quantity still waiting is sent.
    send(async () => {
      if (wanted.current.get(itemId) !== mine) return null;
      const next = await api<CartDTO>(`/cart/items/${itemId}`, quantity ? 'PATCH' : 'DELETE', quantity ? { quantity } : undefined);
      if (prevLine) {
        const delta = quantity - prevLine.quantity;
        const item: TrackItem = { id: prevLine.sku || prevLine.variantId || prevLine.productId, name: prevLine.name, variant: prevLine.variantName, price: Number(prevLine.unitPrice), quantity: Math.abs(delta) };
        if (delta < 0) trackRemoveFromCart(item);
        else if (delta > 0) trackAddToCart(item);
      }
      return next;
    }, (c) => withQuantity(c, itemId, quantity)).catch((e: Error) => notify(e.message));
  }, [send, notify]);
  const add = useCallback(async (variantId: string, quantity = 1) => {
    setAdding((n) => n + 1); setDrawer(true);
    try {
      await send(async () => {
        const next = await api<CartDTO>('/cart/items', 'POST', { variantId, quantity });
        const line = next.items.find((i) => i.variantId === variantId);
        if (line) {
          trackAddToCart({ id: line.sku || line.variantId || line.productId, name: line.name, variant: line.variantName, price: Number(line.unitPrice), quantity });
        }
        return next;
      });
    } catch (e) { setDrawer(false); notify((e as Error).message); } finally { setAdding((n) => n - 1); }
  }, [send, notify]);
  const toggleWish = useCallback(async (id: string, item?: TrackItem) => {
    try {
      const has = wishlist.has(id);
      const r = has ? await api<{ productIds: string[] }>(`/wishlist/items/${id}`, 'DELETE') : await api<{ productIds: string[] }>('/wishlist/items', 'POST', { productId: id });
      setWish(new Set(r.productIds)); notify(has ? 'Removed from wishlist' : 'Added to wishlist');
      if (!has && item) trackAddToWishlist(item);
    } catch (e) { notify((e as Error).message); }
  }, [wishlist, notify]);
  const value = useMemo(() => ({ cart, user, ready, wishlist, drawer, message, adding, pending, setCart, setDrawer, notify, refresh, send, setQuantity, add, toggleWish }), [cart, user, ready, wishlist, drawer, message, adding, pending, setCart, notify, refresh, send, setQuantity, add, toggleWish]);
  return <Ctx value={value}>{children}<div role="status" aria-live="polite" className="pointer-events-none fixed inset-x-0 bottom-20 z-[70] flex justify-center px-4 md:bottom-6">{message && <p className="bg-ink px-5 py-3 text-sm text-white shadow-lg">{message}</p>}</div></Ctx>;
}
