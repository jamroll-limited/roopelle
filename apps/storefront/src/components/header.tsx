'use client';
import { formatBDT } from '@roopelle/shared/money';
import type { ProductCardDTO } from '@roopelle/shared';
import { ChevronDown, Heart, LogIn, Menu, Search, ShoppingBag, ShoppingCart, Store, User } from 'lucide-react';
import Image from 'next/image';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useId, useState } from 'react';
import { api } from '@/lib/client';
import type { Category } from '@/lib/api';
import { CartDrawer } from './cart-drawer';
import { Logo } from './design-icons';
import { Dialog } from './dialog';
import { useStore } from './store-provider';

interface Suggest { products: ProductCardDTO[]; categories: { name: string; path: string }[]; brands: { name: string; slug: string }[] }
function SearchBox({ onDone }: { onDone?: () => void }) {
  const router = useRouter(); const id = useId();
  const [q, setQ] = useState(''); const [data, setData] = useState<Suggest | null>(null); const [state, setState] = useState<'idle' | 'loading' | 'error'>('idle'); const [open, setOpen] = useState(false); const [active, setActive] = useState(-1);
  useEffect(() => {
    const term = q.trim(); setActive(-1);
    if (term.length < 2) { setData(null); setState('idle'); return; }
    let stale = false; setState('loading');
    const t = setTimeout(() => { api<Suggest>(`/search/suggest?q=${encodeURIComponent(term)}`).then((d) => { if (!stale) { setData(d); setState('idle'); } }, () => { if (!stale) setState('error'); }); }, 250);
    return () => { stale = true; clearTimeout(t); };
  }, [q]);
  const go = (href: string) => { setOpen(false); setQ(''); onDone?.(); router.push(href); };
  const links = [...(data?.products.map((p) => `/product/${p.slug}`) ?? [])];
  const show = open && q.trim().length >= 2;
  return (
    <form role="search" className="relative w-full" onSubmit={(e) => { e.preventDefault(); if (active >= 0 && links[active]) go(links[active]); else if (q.trim()) go(`/search?q=${encodeURIComponent(q.trim())}`); }} onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false); }}>
      <label htmlFor={`${id}i`} className="sr-only">Search products</label>
      <input id={`${id}i`} value={q} onChange={(e) => { setQ(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)} onKeyDown={(e) => { if (e.key === 'ArrowDown' && links.length) { e.preventDefault(); setActive((a) => (a + 1) % links.length); } if (e.key === 'ArrowUp' && links.length) { e.preventDefault(); setActive((a) => (a <= 0 ? links.length - 1 : a - 1)); } if (e.key === 'Escape') setOpen(false); }} role="combobox" aria-expanded={show} aria-controls={`${id}l`} aria-autocomplete="list" aria-activedescendant={active >= 0 ? `${id}o${active}` : undefined} autoComplete="off" placeholder="Search products…" className="field min-h-12 rounded-lg border-line pl-11" />
      <button type="submit" aria-label="Search" className="absolute top-0 left-0 grid size-12 place-items-center text-body hover:text-brand"><Search size={18} aria-hidden /></button>
      {show && (
        <div className="absolute top-full left-0 z-50 max-h-[70vh] w-full md:min-w-[420px] overflow-y-auto border border-line bg-white shadow-xl">
          <ul id={`${id}l`} role="listbox" aria-label="Product suggestions">
            {data?.products.map((p, i) => (<li key={p.id} id={`${id}o${i}`} role="option" aria-selected={i === active} className={i === active ? 'bg-soft' : ''}><Link tabIndex={-1} href={`/product/${p.slug}`} onMouseDown={(e) => e.preventDefault()} onClick={(e) => { e.preventDefault(); go(`/product/${p.slug}`); }} className="flex items-center gap-3 px-4 py-2 hover:bg-soft"><span className="relative size-12 shrink-0 bg-soft">{p.image && <Image src={p.image.url} alt="" fill sizes="48px" className="object-cover" />}</span><span className="min-w-0 flex-1 truncate text-ink">{p.name}</span><span className="font-semibold text-brand">{formatBDT(p.price)}</span></Link></li>))}
          </ul>
          {!!(data?.categories.length || data?.brands.length) && <div className="flex flex-wrap gap-2 border-t border-line p-4 text-sm">{data.categories.map((c) => <Link key={c.path} href={`/product-category/${c.path}`} onClick={() => setOpen(false)} className="border border-line px-3 py-2 hover:border-brand">{c.name}</Link>)}{data.brands.map((b) => <Link key={b.slug} href={`/brand/${b.slug}`} onClick={() => setOpen(false)} className="border border-line px-3 py-2 hover:border-brand">{b.name}</Link>)}</div>}
          <p role="status" className="px-4 py-3 text-sm empty:hidden">{state === 'loading' && !data ? 'Searching…' : state === 'error' ? 'Search is unavailable right now. Please try again.' : data && !data.products.length ? `No products match “${q.trim()}”.` : ''}</p>
        </div>
      )}
    </form>
  );
}

export function Header({ categories, announcement, name }: { categories: Category[]; announcement: string; name: string }) {
  const { cart, wishlist, user, setDrawer } = useStore();
  const [menu, setMenu] = useState(false); const [tab, setTab] = useState<'menu' | 'cats'>('menu');
  const path = usePathname();
  useEffect(() => { setMenu(false); }, [path]);
  const top = categories.filter((c) => c.depth === 0 && c.showInMenu);
  const kids = (id: string) => categories.filter((c) => c.parentId === id);
  const count = cart?.itemCount ?? 0;
  const badge = (n: number) => n > 0 && <span aria-hidden className="absolute -top-1 -right-1 grid h-5 min-w-5 place-items-center rounded-full bg-brand px-1 text-xs font-semibold text-white">{n}</span>;
  const account = user ? '/account' : '/my-account';
  const navLink = (label: string, href: string, on: boolean, caret = false) => <Link href={href} aria-current={on ? 'page' : undefined} className={`relative flex min-h-11 items-center gap-2 ${on ? 'font-medium text-brand after:absolute after:bottom-2 after:left-0 after:h-px after:w-7 after:bg-brand' : 'hover:text-brand'}`}>{label}{caret && <ChevronDown size={14} aria-hidden className="fill-current opacity-50" />}</Link>;
  const navItem = (label: string, href: string, on: boolean) => <li>{navLink(label, href, on)}</li>;
  return (<>
    <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:z-[80] focus:bg-white focus:p-3">Skip to main content</a>
    {announcement && <p className="hidden bg-ink py-2 text-center text-sm leading-5 text-white md:block">{announcement}</p>}
    <header className="sticky top-0 z-40 bg-white">
      <div className="border-b border-line"><div className="wrap grid h-16 grid-cols-[1fr_auto_1fr] items-center gap-3 md:h-23 md:gap-6">
        <div><button type="button" className="grid size-11 place-items-center md:hidden" onClick={() => setMenu(true)} aria-label="Open menu"><Menu aria-hidden /></button><div className="hidden max-w-70 md:block"><SearchBox /></div></div>
        <Link href="/" aria-label={`${name}, home`} className="text-brand"><Logo className="h-8 w-auto md:h-10" /></Link>
        <nav aria-label="Account and cart" className="flex items-center justify-end gap-3 text-lg text-body">
          <Link href="/wishlist" aria-label={`Wishlist, ${wishlist.size} items`} className="hidden min-h-11 items-center gap-1.5 px-3 hover:text-brand md:flex"><span className="relative"><Heart size={20} strokeWidth={1.5} aria-hidden />{badge(wishlist.size)}</span><span className="hidden lg:inline">Wishlist</span></Link>
          <button type="button" onClick={() => setDrawer(true)} data-testid="cart-button" className="relative flex min-h-11 min-w-11 items-center justify-center gap-1.5 bg-soft text-brand hover:bg-[#f5d9e0] lg:min-w-25"><span className="sr-only">Cart, {count} items</span><ShoppingCart size={20} strokeWidth={1.75} aria-hidden />{badge(count)}<span aria-hidden className="hidden lg:inline">Cart</span></button>
          <Link href={account} className="hidden min-h-11 min-w-11 items-center justify-center gap-1.5 bg-brand px-3 text-white hover:bg-brand-dark md:flex lg:min-w-25">{user ? <User size={20} strokeWidth={1.75} aria-hidden /> : <LogIn size={18} strokeWidth={1.75} aria-hidden />}<span className="sr-only max-w-24 truncate lg:not-sr-only">{user ? <><span className="sr-only">Account, </span>{user.name.split(' ')[0]}</> : 'Login'}</span></Link>
        </nav>
      </div></div>
    </header>
    {/* Only the row above stays at the top while scrolling. */}
      <nav aria-label="Main" className="relative z-30 hidden bg-white md:block">
        <ul className="wrap flex h-16 items-center justify-center gap-x-6 lg:gap-x-10">
          {navItem('Home', '/', path === '/')}
          {top.map((c) => { const href = `/product-category/${c.path}`; const sub = kids(c.id); return (<li key={c.id} className="group relative">{navLink(c.name, href, path === href || path.startsWith(`${href}/`), sub.length > 0)}{sub.length > 0 && <ul className="invisible absolute top-full left-0 z-50 min-w-52 border border-line bg-white py-2 opacity-0 shadow-lg transition-opacity group-focus-within:visible group-focus-within:opacity-100 group-hover:visible group-hover:opacity-100">{sub.map((k) => <li key={k.id}><Link href={`/product-category/${k.path}`} className="block px-5 py-2 hover:bg-soft hover:text-brand">{k.name}</Link></li>)}</ul>}</li>); })}
          {navItem('Orders', user ? '/account' : '/track-order', path === '/track-order')}
        </ul>
      </nav>
    <Dialog open={menu} onClose={() => setMenu(false)} title="Menu" side="left">
      <div className="overflow-y-auto p-5"><SearchBox onDone={() => setMenu(false)} />
        <div className="mt-5 grid grid-cols-2 border-b border-line">{(['menu', 'cats'] as const).map((k) => <button key={k} type="button" aria-pressed={tab === k} onClick={() => setTab(k)} className={`min-h-11 font-semibold ${tab === k ? 'border-b-2 border-brand text-brand' : ''}`}>{k === 'menu' ? 'Menu' : 'Categories'}</button>)}</div>
        <ul>{(tab === 'menu' ? [['Home', '/'], ['Shop', '/shop'], ['Wishlist', '/wishlist'], ['Track order', '/track-order'], ['Contact us', '/contact-us'], [user ? 'My account' : 'Login / Register', account]] : top.flatMap((c) => [[c.name, `/product-category/${c.path}`], ...kids(c.id).map((k) => [`— ${k.name}`, `/product-category/${k.path}`])])).map(([l, h]) => <li key={h}><Link href={h} onClick={() => setMenu(false)} className="block border-b border-line py-3 text-ink">{l}</Link></li>)}</ul>
      </div>
    </Dialog>
    <nav aria-label="Shortcuts" className="fixed inset-x-0 bottom-0 z-40 grid grid-cols-4 border-t border-line bg-white text-xs text-ink md:hidden">
      <Link href="/shop" className="flex min-h-14 flex-col items-center justify-center gap-1"><Store size={20} aria-hidden />Shop</Link>
      <Link href="/wishlist" className="flex min-h-14 flex-col items-center justify-center gap-1"><span className="relative"><Heart size={20} aria-hidden />{badge(wishlist.size)}</span>Wishlist</Link>
      <button type="button" onClick={() => setDrawer(true)} className="flex min-h-14 flex-col items-center justify-center gap-1"><span className="relative"><ShoppingBag size={20} aria-hidden />{badge(count)}</span>Cart</button>
      <Link href={account} className="flex min-h-14 flex-col items-center justify-center gap-1"><User size={20} aria-hidden />My account</Link>
    </nav>
    <CartDrawer />
  </>);
}
