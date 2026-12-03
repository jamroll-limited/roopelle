'use client';
import type { ProductDetailDTO } from '@roopelle/shared';
import { Pencil } from 'lucide-react';
import dynamic from 'next/dynamic';
import { createContext, useCallback, useContext, useMemo, useState } from 'react';
import { useStore } from './store-provider';

/**
 * On-page product editing for staff with product.write. For everyone else the provider only passes its children through,
 * every slot renders nothing, and the editor's code is never downloaded.
 */
export type EditTarget = 'details' | 'price' | 'brand' | 'variants' | 'images' | 'description' | 'returns';
/** The store's returns text as the page shows it, built-in defaults included. */
export interface ReturnsInfo { storeWindow: string; storeRules: string }
interface Ctx { on: boolean; open: (target: EditTarget, variantId?: string) => void }
const EditCtx = createContext<Ctx | null>(null);
const Editor = dynamic(() => import('./product-editor').then((m) => m.ProductEditor), { ssr: false });
const KEY = 'rp-edit-mode';

export function ProductEditProvider({ product, returns, children }: { product: ProductDetailDTO; returns: ReturnsInfo; children: React.ReactNode }) {
  const { ready, user } = useStore();
  const allowed = ready && !!user?.isStaff && user.permissions.includes('product.write');
  const [on, setOnState] = useState(() => typeof window === 'undefined' || localStorage.getItem(KEY) !== 'off');
  const [open, setOpen] = useState<{ target: EditTarget; variantId?: string } | null>(null);
  const setOn = useCallback((v: boolean) => { setOnState(v); try { localStorage.setItem(KEY, v ? 'on' : 'off'); } catch { /* private mode */ } }, []);
  const value = useMemo(() => (allowed ? { on, open: (target: EditTarget, variantId?: string) => setOpen({ target, variantId }) } : null), [allowed, on]);
  return <EditCtx value={value}>{children}{allowed && <Editor product={product} returns={returns} on={on} setOn={setOn} open={open} close={() => setOpen(null)} canSettings={user.permissions.includes('settings.write')} canStock={user.permissions.includes('inventory.write')} />}</EditCtx>;
}

/** A group of edit buttons. Renders nothing unless staff are editing. */
export function EditSlots({ className = '', children }: { className?: string; children: React.ReactNode }) {
  const c = useContext(EditCtx); if (!c?.on) return null;
  return <div className={`flex flex-wrap gap-2 ${className}`}>{children}</div>;
}
export function EditSlot({ target, label, variantId, className = '' }: { target: EditTarget; label: string; variantId?: string; className?: string }) {
  const c = useContext(EditCtx); if (!c?.on) return null;
  return <button type="button" data-edit="" onClick={() => c.open(target, variantId)} className={`inline-flex min-h-10 items-center gap-1.5 rounded-full border border-dashed border-brand bg-white px-3 text-sm font-semibold text-brand shadow-sm hover:bg-soft ${className}`}><Pencil size={14} aria-hidden />{label}</button>;
}
