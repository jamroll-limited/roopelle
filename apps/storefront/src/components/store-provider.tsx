'use client';
import type { CartDTO, ProductCardDTO, SessionUserDTO } from '@roopelle/shared';
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { api } from '@/lib/client';

interface Store {
  cart: CartDTO | null; user: SessionUserDTO | null; ready: boolean; wishlist: ReadonlySet<string>; drawer: boolean; message: string;
  setCart: (c: CartDTO) => void; setDrawer: (o: boolean) => void; notify: (m: string) => void; refresh: () => Promise<void>;
  add: (variantId: string, quantity?: number) => Promise<void>; toggleWish: (id: string) => Promise<void>;
}
const Ctx = createContext<Store | null>(null);
export const useStore = () => { const s = useContext(Ctx); if (!s) throw new Error('StoreProvider missing'); return s; };

export function StoreProvider({ children }: { children: React.ReactNode }) {
  const [cart, setCart] = useState<CartDTO | null>(null);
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
  }, []);
  useEffect(() => { refresh().catch(() => setReady(true)); }, [refresh]);
  const add = useCallback(async (variantId: string, quantity = 1) => {
    try { setCart(await api<CartDTO>('/cart/items', 'POST', { variantId, quantity })); setDrawer(true); } catch (e) { notify((e as Error).message); }
  }, [notify]);
  const toggleWish = useCallback(async (id: string) => {
    try {
      const has = wishlist.has(id);
      const r = has ? await api<{ productIds: string[] }>(`/wishlist/items/${id}`, 'DELETE') : await api<{ productIds: string[] }>('/wishlist/items', 'POST', { productId: id });
      setWish(new Set(r.productIds)); notify(has ? 'Removed from wishlist' : 'Added to wishlist');
    } catch (e) { notify((e as Error).message); }
  }, [wishlist, notify]);
  const value = useMemo(() => ({ cart, user, ready, wishlist, drawer, message, setCart, setDrawer, notify, refresh, add, toggleWish }), [cart, user, ready, wishlist, drawer, message, notify, refresh, add, toggleWish]);
  return <Ctx value={value}>{children}<div role="status" aria-live="polite" className="pointer-events-none fixed inset-x-0 bottom-20 z-[70] flex justify-center px-4 md:bottom-6">{message && <p className="bg-ink px-5 py-3 text-sm text-white shadow-lg">{message}</p>}</div></Ctx>;
}
