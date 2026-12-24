'use client';
import { docStore, printReady, type DocStore } from '@roopelle/shared/document';
import { Printer } from 'lucide-react';
import { useMemo } from 'react';
import { Logo } from './logo';
import { useData } from './ui';

/** The store's details for a printed document. Null while they load, so nothing is printed without them; if they cannot be loaded the document still prints, without the address. */
export function useDocStore(): DocStore | null {
  const r = useData<Record<string, unknown>>('/settings');
  return useMemo(() => (r.data ? docStore(r.data) : r.error ? docStore({}) : null), [r.data, r.error]);
}
export const docLogo = <Logo />;
/** A small copy of a stored picture: a hundred invoices must not load a hundred full-size photos. */
export const docImage = (url: string) => (url.startsWith('/') ? `/_next/image?url=${encodeURIComponent(url)}&w=96&q=75` : url);
export const PrintButton = ({ disabled }: { disabled?: boolean }) => <button type="button" className="btn btn-sm" disabled={disabled} onClick={() => void printReady()}><Printer size={16} aria-hidden />Print or save PDF</button>;
