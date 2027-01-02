'use client';
import { PERMISSIONS as P } from '@roopelle/shared/enums';
import type { CutoffStatusDTO, SessionUserDTO } from '@roopelle/shared';
import { Bell, BarChart3, Boxes, ChevronDown, ClipboardList, ExternalLink, Handshake, Landmark, LayoutDashboard, LifeBuoy, LogOut, Megaphone, Menu, Monitor, Package, PanelLeftClose, PanelLeftOpen, PhoneCall, Plus, Search, Settings, UserCog, ShoppingBag, Truck, UserRound, Users, Wallet, X, type LucideIcon } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from 'react';
import { api } from '@/lib/client';
import { CutoffPill, type LiveCutoff } from './cutoff-pill';
import { Login } from './login';
import { unsaved } from './ui';
import { Logo, Mark } from './logo';

export interface Overview { customers: { total: number; recent: number; top: { name: string; orders: number }[] | null }; products: { active: number; drafts: number }; categories: { total: number; inMenu: number }; brands: { total: number; featured: number }; payments: { method: string; revenue: string; orders: number }[] | null; rating: { average: number | null; count: number }; todo: { lowStock: number | null; requests: number | null; reviews: number | null }; emailReady: boolean }
const Ctx = createContext<{ user: SessionUserDTO; reloadUser: () => Promise<void>; can: (p: string) => boolean; notify: (m: string) => void; overview: Overview | null; overviewError: string; reloadOverview: () => void; reloadRequests: () => void; /** Refreshes the menu count of incomplete orders to call. */ reloadIncomplete: () => void; /** Refreshes the menu counts of orders to confirm, pack and dispatch. */ reloadStages: () => void; /** The daily operations cutoff; null until it has loaded. */ cutoff: LiveCutoff | null; reloadCutoff: () => Promise<void>; /** Role ADMIN: the only one who may change the cutoff. */ superAdmin: boolean } | null>(null);
export const useAdmin = () => { const c = useContext(Ctx); if (!c) throw new Error('Shell missing'); return c; };
/** `hiddenWith`: an office Permission that replaces this link, so an Admin does not see a Delivery man's own page. `orWith`: another Permission, or several, that also shows the link. */
type NavLink = [label: string, href: string, permission: string, hiddenWith?: string, orWith?: string | string[]];
const allows = (u: SessionUserDTO, l: NavLink) => (u.permissions.includes(l[2]) || [l[4] ?? []].flat().some((p) => u.permissions.includes(p))) && !(l[3] && u.permissions.includes(l[3]));
const INCOMPLETE = '/incomplete-orders';
type Stages = Record<'orders' | 'packing' | 'handovers' | 'pathao' | 'returns', number | null>;
/** Menu links that show how much work waits there, and what the number means. */
const STAGE: Record<string, [keyof Stages, string]> = { '/orders': ['orders', 'to confirm'], '/packing': ['packing', 'to pack'], '/handovers': ['handovers', 'not accepted yet'], '/pathao': ['pathao', 'to send or check'], '/returns': ['returns', 'waiting to be received'] };
const NAV: [label: string, icon: LucideIcon, links: NavLink[]][] = [
  ['Dashboard', LayoutDashboard, [['Dashboard', '/', P.DASHBOARD_VIEW]]],
  ['Orders', ShoppingBag, [['Orders', '/orders', P.ORDER_VIEW], ['New order', '/orders/new', P.ORDER_CREATE], ['Packing list', '/packing', P.PACK_MANAGE], ['Handovers', '/handovers', P.HANDOVER_MANAGE], ['Pathao', '/pathao', P.HANDOVER_MANAGE], ['Returns', '/returns', P.RETURN_CHECK]]],
  ['Products', Package, [['All products', '/products', P.PRODUCT_VIEW], ['Add product', '/products/new', P.PRODUCT_EDIT], ['Categories', '/categories', P.PRODUCT_VIEW], ['Brands', '/brands', P.PRODUCT_VIEW, undefined, P.REPORT_VIEW], ['Attributes', '/attributes', P.PRODUCT_VIEW], ['Low stock', '/low-stock', P.PRODUCT_VIEW], ['Product migration', '/product-migration', P.IMPORT_RUN]]],
  ['Purchases', ClipboardList, [['Purchases', '/purchases', P.PURCHASE_VIEW], ['New purchase', '/purchases/new', P.PURCHASE_MANAGE], ['Bulk purchase', '/purchases/bulk', P.PURCHASE_MANAGE], ['Suppliers', '/suppliers', P.PRODUCT_VIEW], ['Purchase reports', '/purchase-reports', P.REPORT_VIEW]]],
  ['Accounts', Landmark, [['Overview', '/accounts', P.ACCOUNT_VIEW], ['Wallets', '/accounts/wallets', P.ACCOUNT_VIEW], ['Cashbook', '/accounts/cashbook', P.ACCOUNT_VIEW], ['Not in any wallet', '/accounts/unplaced', P.ACCOUNT_VIEW], ['Advances', '/advances', P.ADVANCE_VERIFY], ['Refunds', '/refunds', P.ORDER_REFUND], ['Take cash', '/cash-receipt', P.LEDGER_RECEIVE], ['Cash receipts', '/cash-receipts', P.LEDGER_VIEW], ['Receivable report', '/receivable-report', P.LEDGER_VIEW], ['Payable report', '/payable-report', P.LEDGER_VIEW], ['Supplier payments', '/supplier-payments', P.LEDGER_VIEW], ['Pathao payouts', '/pathao-payouts', P.LEDGER_VIEW], ['Unpaid by Pathao', '/pathao-unpaid', P.LEDGER_VIEW], ['Expenses', '/expenses', P.EXPENSE_CREATE, undefined, P.EXPENSE_MANAGE], ['Expense setup', '/expense-setup', P.EXPENSE_MANAGE, undefined, P.SETTINGS_EDIT], ['Expense report', '/expense-report', P.REPORT_VIEW, undefined, P.EXPENSE_MANAGE], ['Net profit', '/net-profit', P.REPORT_VIEW]]],
  ['Stock', Boxes, [['Inventory', '/inventory', P.PRODUCT_VIEW], ['Adjustments', '/adjustments', P.ADJUSTMENT_CREATE], ['Waiting for approval', '/adjustments/pending', P.ADJUSTMENT_APPROVE], ['Adjustment report', '/adjustments/report', P.REPORT_VIEW], ['Unfit stock', '/unfit', P.RETURN_CHECK]]],
  ['Reports', BarChart3, [['Area-wise', '/reports/area', P.REPORT_AREA, undefined, P.REPORT_VIEW], ['Monthly summary', '/reports/summary', P.REPORT_VIEW], ['Category & brand sales', '/reports/merchandise', P.REPORT_VIEW], ['Cancellations', '/reports/cancellations', P.REPORT_VIEW], ['Delivery handovers', '/reports/handovers', P.REPORT_VIEW], ['Pathao shipments', '/reports/pathao', P.REPORT_VIEW], ['Targets', '/targets', P.TARGET_MANAGE]]],
  ['Customers', Users, [['Customers', '/customers', P.CUSTOMER_VIEW], ['Customer demand', '/demand', P.REQUEST_MANAGE]]],
  ['Drop customers', PhoneCall, [['Drop batches', '/drop-batches', P.DROP_ASSIGN], ['My calls', '/my-calls', P.DROP_CALL], ['Incomplete orders', INCOMPLETE, P.DROP_CALL, undefined, [P.DROP_ASSIGN, P.ORDER_CREATE]]]],
  ['Support', LifeBuoy, [['Requests', '/requests', P.REQUEST_MANAGE], ['Reviews', '/reviews', P.REQUEST_MANAGE]]],
  ['Marketing', Megaphone, [['Coupons', '/coupons', P.PROMOTION_EDIT], ['Discounts', '/discounts', P.PROMOTION_EDIT], ['Promotions', '/promotions', P.PROMOTION_EDIT], ['SMS campaigns', '/sms-campaigns', P.SMS_CAMPAIGN]]],
  ['Website setup', Monitor, [['Homepage', '/homepage', P.CONTENT_EDIT], ['Banners', '/banners', P.BANNER_MANAGE], ['Pages', '/pages', P.CONTENT_EDIT]]],
  ['Setup', Settings, [['Store', '/settings', P.SETTINGS_EDIT], ['Locations', '/locations', P.LOCATION_MANAGE], ['Delivery partners', '/delivery-partners', P.PARTNER_MANAGE], ['Packaging', '/packaging', P.SETTINGS_EDIT], ['SMS log', '/sms-log', P.SMS_VIEW]]],
  ['Team', UserCog, [['Employees', '/staff', P.EMPLOYEE_MANAGE], ['Roles', '/roles', P.EMPLOYEE_MANAGE], ['Audit log', '/audit', P.AUDIT_VIEW]]],
  ['My handovers', Handshake, [['My handovers', '/my-handovers', P.HANDOVER_ACCEPT, P.HANDOVER_MANAGE]]],
  ['My orders', Truck, [['My orders', '/my-orders', P.DELIVERY_OWN, P.DELIVERY_VIEW]]],
  ['My ledger', Wallet, [['My ledger', '/my-ledger', P.LEDGER_OWN, P.LEDGER_VIEW]]],
];
const QUICK: NavLink[] = [['Dashboard', '/', P.DASHBOARD_VIEW], ['Orders', '/orders', P.ORDER_VIEW], ['Products', '/products', P.PRODUCT_VIEW], ['Homepage settings', '/homepage', P.CONTENT_EDIT]];
const ADD: NavLink[] = [['Product', '/products/new', P.PRODUCT_EDIT], ['Coupon', '/coupons?new', P.PROMOTION_EDIT], ['Promotion', '/promotions?new', P.PROMOTION_EDIT], ['Banner', '/banners?new', P.BANNER_MANAGE], ['Page', '/pages?new', P.CONTENT_EDIT]];
const STORE = process.env.NEXT_PUBLIC_STOREFRONT_URL ?? 'http://localhost:3000';
const isOn = (path: string, h: string) => (h === '/' ? path === '/' : path === h || (path.startsWith(`${h}/`) && h !== '/accounts' && !(['/products', '/purchases', '/orders'].includes(h) && path === `${h}/new`) && path !== '/purchases/bulk' && !(h === '/adjustments' && path !== '/adjustments/new')));
export const initials = (n: string) => n.trim().split(/\s+/).slice(0, 2).map((x) => x[0]?.toUpperCase() ?? '').join('') || '?';
export const Avatar = ({ name, className = 'size-10' }: { name: string; className?: string }) => <span aria-hidden data-avatar className={`grid shrink-0 place-items-center rounded-full bg-soft text-sm font-semibold text-brand-dark ${className}`}>{initials(name)}</span>;

/** How much work waits on a page, beside its menu link. */
const Count = ({ n, what, className = '' }: { n: number; what: string; className?: string }) => <span className={`grid h-5 min-w-5 shrink-0 place-items-center rounded-full bg-brand px-1.5 text-[11px] leading-none font-semibold text-white tabular-nums ring-1 ring-white/40 ${className}`}><span aria-hidden>{n > 99 ? '99+' : n}</span><span className="sr-only">{n} {what}</span></span>;

/** Button with a small panel. Closes on Escape, outside click and navigation. */
function Pop({ label, button, className, left, children }: { left?: boolean; /** Leave out when the button's own text names it. */ label?: string; button: React.ReactNode; className: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(false); const box = useRef<HTMLDivElement>(null); const btn = useRef<HTMLButtonElement>(null); const id = useId(); const path = usePathname();
  useEffect(() => setOpen(false), [path]);
  useEffect(() => { if (!open) return; const off = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); }; const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(false); btn.current?.focus(); } }; document.addEventListener('pointerdown', off); document.addEventListener('keydown', esc); return () => { document.removeEventListener('pointerdown', off); document.removeEventListener('keydown', esc); }; }, [open]);
  return <div ref={box} className="relative"><button ref={btn} type="button" aria-label={label} aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)} className={className}>{button}</button>{open && <div id={id} onClick={(e) => { if ((e.target as HTMLElement).closest('a')) setOpen(false); }} className={`absolute top-[calc(100%+10px)] z-50 min-w-56 animate-pop rounded-2xl border border-line bg-white p-2 shadow-xl ${left ? 'left-0 max-sm:-left-20' : 'right-0'}`}>{children}</div>}</div>;
}
const item = 'flex min-h-10 items-center gap-3 rounded-xl px-3 hover:bg-tint hover:text-brand';

/** Covers the page completely until the person signs in again. */
function Expired({ open, onSignedIn }: { open: boolean; onSignedIn: () => Promise<void> }) {
  const ref = useRef<HTMLDialogElement>(null); useEffect(() => { const d = ref.current; if (!d) return; if (open && !d.open) d.showModal(); if (!open && d.open) { d.close(); if (document.activeElement === document.body) ([...document.querySelectorAll('dialog[open]')].pop()?.querySelector<HTMLElement>('input,select,textarea,button') ?? document.getElementById('main'))?.focus(); } }, [open]);
  return <dialog ref={ref} data-chrome aria-label="Sign in again" onKeyDown={(e) => { if (e.key === 'Escape') e.preventDefault(); }} onCancel={(e) => e.preventDefault()} onClose={() => { if (open) ref.current?.showModal(); }} className="m-0 h-dvh max-h-none w-screen max-w-none bg-white p-0 text-body">{open && <Login expired onSignedIn={onSignedIn} />}</dialog>;
}
export function Shell({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<SessionUserDTO | null | undefined>(undefined); const [open, setOpen] = useState(false); const [slim, setSlim] = useState(false); const [msg, setMsg] = useState(''); const [down, setDown] = useState(false); const [groups, setGroups] = useState<Record<string, boolean>>({}); const [find, setFind] = useState(''); const [overview, setOverview] = useState<Overview | null>(null); const [overviewError, setOverviewError] = useState(''); const [expired, setExpired] = useState(false); const menuBtn = useRef<HTMLButtonElement>(null); const closeBtn = useRef<HTMLButtonElement>(null); const asked = useRef(0); const signedIn = useRef(false); const path = usePathname(); const router = useRouter();
  const load = useCallback(() => api<{ user: SessionUserDTO | null }>('/auth/me').then((r) => { setUser(r.user); setDown(false); }, () => setDown(true)), []);
  useEffect(() => { signedIn.current = !!user; }, [user]);
  const staff = !!user?.isStaff; const mayView = staff && user.permissions.includes(P.DASHBOARD_VIEW);
  // Someone without the dashboard (a Delivery man) is sent from "/" to the first page the menu offers them.
  const landing = user && staff && !mayView ? NAV.flatMap(([, , links]) => links).find((l) => allows(user, l)) : undefined;
  const reloadOverview = useCallback(() => { if (!mayView) return; asked.current = Date.now(); api<Overview>('/admin/overview').then((o) => { setOverview(o); setOverviewError(''); }, (e: Error) => setOverviewError(e.message)); }, [mayView]);
  const mayRequests = staff && user.permissions.includes(P.REQUEST_MANAGE); const [wanted, setWanted] = useState<number | null>(null);
  // The bell keeps its last count if a refresh fails; the next navigation or status change tries again.
  const reloadRequests = useCallback(() => { if (mayRequests) api<{ count: number }>('/admin/requests/products/new-count').then((r) => setWanted(r.count), () => undefined); }, [mayRequests]);
  useEffect(reloadRequests, [path, reloadRequests]);
  // Customers leave checkout at any time, so this count also refreshes every minute while the tab is in view.
  const mayIncomplete = staff && [P.DROP_CALL, P.DROP_ASSIGN, P.ORDER_CREATE].some((p) => user.permissions.includes(p)); const [waiting, setWaiting] = useState(0);
  const reloadIncomplete = useCallback(() => { if (mayIncomplete) api<{ count: number }>('/admin/drop/incomplete-orders/new-count').then((r) => setWaiting(r.count), () => undefined); }, [mayIncomplete]);
  useEffect(() => { reloadIncomplete(); const t = setInterval(() => { if (document.visibilityState === 'visible') reloadIncomplete(); }, 60_000); return () => clearInterval(t); }, [path, reloadIncomplete]);
  const mayStages = staff && [P.ORDER_VIEW, P.PACK_MANAGE, P.HANDOVER_MANAGE, P.RETURN_CHECK].some((p) => user.permissions.includes(p)); const [stages, setStages] = useState<Stages | null>(null);
  const reloadStages = useCallback(() => { if (mayStages) api<Stages>('/admin/orders/menu-counts').then(setStages, () => undefined); }, [mayStages]);
  useEffect(() => { reloadStages(); const t = setInterval(() => { if (document.visibilityState === 'visible') reloadStages(); }, 60_000); return () => clearInterval(t); }, [path, reloadStages]);
  const waitsAt = (h: string): [number, string] => (h === INCOMPLETE ? [waiting, 'new to call'] : STAGE[h] ? [stages?.[STAGE[h][0]] ?? 0, STAGE[h][1]] : [0, '']);
  useEffect(() => { if (path === '/' && landing) router.replace(landing[1]); }, [path, landing, router]);
  // The cutoff refreshes every 30 seconds, when the window gets the focus, and at the very moment a lock starts or ends. A failed refresh keeps the last answer.
  const [cutoff, setCutoff] = useState<LiveCutoff | null>(null); const cutoffTurn = useRef(0);
  const reloadCutoff = useCallback(async () => {
    if (!staff) return;
    const turn = ++cutoffTurn.current; const sent = Date.now();
    try { const status = await api<CutoffStatusDTO>('/admin/cutoff'); if (turn === cutoffTurn.current) setCutoff({ status, offset: Date.parse(status.serverNowIso) - (sent + Date.now()) / 2 }); } catch { /* keeps the last one */ }
  }, [staff]);
  useEffect(() => { void reloadCutoff(); const again = () => { if (document.visibilityState === 'visible') void reloadCutoff(); }; const t = setInterval(again, 30_000); window.addEventListener('focus', again); return () => { clearInterval(t); window.removeEventListener('focus', again); }; }, [reloadCutoff]);
  useEffect(() => { const at = cutoff?.status.nextChangeIso; if (!at) return; const wait = Date.parse(at) - (Date.now() + cutoff.offset); if (wait > 60_000) return; const t = setTimeout(() => void reloadCutoff(), Math.max(1000, wait + 300)); return () => clearTimeout(t); }, [cutoff, reloadCutoff]);
  useEffect(() => { load(); const out = () => { if (signedIn.current) setExpired(true); }; window.addEventListener('admin:signed-out', out); return () => window.removeEventListener('admin:signed-out', out); }, [load]);
  useEffect(() => { setOpen(false); if (path === '/' || Date.now() - asked.current > 20_000) reloadOverview(); }, [path, reloadOverview]);
  useEffect(() => { if (!open) return; closeBtn.current?.focus(); const back = menuBtn.current; const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); }; const wide = window.matchMedia('(min-width: 64rem)'); const grow = () => wide.matches && setOpen(false); document.addEventListener('keydown', esc); wide.addEventListener('change', grow); return () => { document.removeEventListener('keydown', esc); wide.removeEventListener('change', grow); back?.focus(); }; }, [open]);
  useEffect(() => { try { setSlim(localStorage.getItem('admin:slim') === '1'); } catch { /* private window */ } }, []);
  useEffect(() => { if (!msg) return; const t = setTimeout(() => setMsg(''), 5000); return () => clearTimeout(t); }, [msg]);
  const ctx = useMemo(() => (user ? { user, reloadUser: load, can: (p: string) => user.permissions.includes(p), notify: setMsg, overview, overviewError, reloadOverview, reloadRequests, reloadIncomplete, reloadStages, cutoff, reloadCutoff, superAdmin: user.roles.includes('ADMIN') } : null), [user, load, overview, overviewError, reloadOverview, reloadRequests, reloadIncomplete, reloadStages, cutoff, reloadCutoff]);
  // Deep route (or a reload): bring the active menu item into view inside the scrolling nav. Nothing moves when it is already visible; the second pass waits for a group that is still opening.
  useEffect(() => {
    if (!staff) return;
    const reveal = () => { const nav = document.getElementById('admin-nav'); const on = nav?.querySelector<HTMLElement>('[aria-current=page]'); if (!nav || !on || getComputedStyle(on).visibility === 'hidden' || !on.getClientRects().length) return; const n = nav.getBoundingClientRect(); const r = on.getBoundingClientRect(); if (r.top >= n.top && r.bottom <= n.bottom) return; on.scrollIntoView({ block: 'nearest', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); };
    reveal(); const t = setTimeout(reveal, 260); return () => clearTimeout(t);
  }, [path, staff, open, slim]);
  if (down) return <main className="grid min-h-dvh place-content-center gap-4 text-center"><h1>The admin can’t reach the store API</h1><button type="button" className="btn" onClick={load}>Try again</button></main>;
  if (user === undefined) return <div aria-busy className="min-h-dvh" />;
  if (!staff || !user) return <Login notStaff={user?.email ?? user?.name} onSignedIn={load} />;
  // Signing in again after the session ends keeps the open page, so nothing typed is lost. Another person starts fresh.
  const signedInAgain = async () => { const r = await api<{ user: SessionUserDTO | null }>('/auth/me'); if (r.user?.id !== user.id) { window.location.assign('/'); return; } setUser(r.user); setExpired(false); reloadOverview(); reloadRequests(); window.dispatchEvent(new Event('admin:signed-in')); };
  const may = (l: NavLink) => allows(user, l); const logout = () => { if (!unsaved.ask()) return; api('/auth/logout', 'POST').then(() => { signedIn.current = false; unsaved.on = false; asked.current = 0; setOverview(null); setUser(null); setExpired(false); }, (e: Error) => setMsg(e.message)); };
  const slimmer = (v: boolean) => { setSlim(v); if (v) setFind(''); try { localStorage.setItem('admin:slim', v ? '1' : '0'); } catch { /* private window */ } };
  const term = find.trim().toLowerCase(); const nav = NAV.map(([g, icon, links]) => [g, icon, links.filter((l) => may(l) && (!term || l[0].toLowerCase().includes(term) || g.toLowerCase().includes(term)))] as const).filter(([, , l]) => l.length);
  const todo = overview?.todo; const alerts = ([['products low in stock', todo?.lowStock, '/low-stock'], ['reviews to approve', todo?.reviews, '/reviews']] as const).filter((a) => a[1]); const add = ADD.filter(may); const role = user.roles.map((r) => r.toLowerCase().replace(/_/g, ' ')).join(', ');
  const hide = slim ? 'lg:hidden' : '';
  // A Delivery man sees only his three pages, so the account page (a fourth) is left out of his menu.
  const ownPagesOnly = (() => { const pages = NAV.flatMap(([, , links]) => links).filter(may); return pages.length > 0 && pages.every((l) => l[3]); })();
  return (
    <Ctx value={ctx}><Expired open={expired} onSignedIn={signedInAgain} /><a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:z-[60] focus:bg-white focus:p-3">Skip to main content</a>
      <div data-layout className={`lg:grid lg:min-h-dvh lg:transition-[grid-template-columns] lg:duration-300 ${slim ? 'lg:grid-cols-[84px_minmax(0,1fr)]' : 'lg:grid-cols-[256px_minmax(0,1fr)]'}`}>
        {open && <div data-chrome aria-hidden className="fixed inset-0 z-40 animate-[rise_.2s] bg-night/45 lg:hidden" onClick={() => setOpen(false)} />}
        <aside data-chrome className={`side fixed inset-y-0 left-0 isolate z-50 flex w-[min(280px,86vw)] flex-col overflow-hidden transition-transform duration-300 ease-(--ease-soft) lg:sticky lg:top-0 lg:z-30 lg:h-dvh lg:w-auto lg:translate-x-0 lg:visible ${open ? 'translate-x-0' : 'invisible -translate-x-full'}`}>
          <Mark className="bloom bold pointer-events-none absolute -right-38 bottom-14 -z-10 w-80 rotate-[18deg] text-white opacity-[.13]" /><Mark className="bloom bold pointer-events-none absolute top-24 -left-16 -z-10 w-40 rotate-[18deg] text-white opacity-[.07]" />
          <div className={`flex h-20 shrink-0 items-center justify-between px-5 ${slim ? 'lg:justify-center lg:px-0' : ''}`}><Link href="/" aria-label="Roopelle, dashboard" className="text-white"><Logo className={`h-9 w-auto ${hide}`} />{slim && <Mark className="hidden h-9 w-auto lg:block" />}</Link><button ref={closeBtn} type="button" className="icon-btn bg-white/10 text-white hover:bg-white/20 hover:text-white lg:hidden" aria-label="Close menu" onClick={() => setOpen(false)}><X size={18} aria-hidden /></button></div>
          <div className={`relative mx-4 mb-2 ${hide}`}><Search size={16} aria-hidden className="absolute top-1/2 left-3.5 -translate-y-1/2 text-white/70" /><input aria-label="Search in menu" placeholder="Search in menu" className="field side-find pl-10" value={find} onChange={(e) => setFind(e.target.value)} /></div>
          <nav id="admin-nav" aria-label="Admin" className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-4 py-2"><ul className="grid gap-1">{nav.map(([g, Icon, links]) => { const single = NAV.find((n) => n[0] === g)![2].length === 1; const current = links.some((l) => isOn(path, l[1])); const shown = !!term || (groups[g] ?? current); const cls = `flex min-h-11 w-full items-center gap-3 rounded-xl px-4 font-semibold transition-[background-color,color,box-shadow] duration-200 ${slim ? 'lg:justify-center lg:px-0' : ''} ${current ? 'bg-white text-brand-dark shadow-[0_8px_22px_rgb(20_2_8/.28)]' : 'hover:bg-white/10 hover:text-white'}`;
            if (single) return <li key={g}><Link href={links[0][1]} aria-current={current ? 'page' : undefined} title={slim ? g : undefined} className={cls}><Icon size={19} strokeWidth={1.75} aria-hidden className="shrink-0" /><span className={`min-w-0 truncate ${slim ? 'lg:sr-only' : ''}`}>{g}</span></Link></li>;
            return <li key={g}><button type="button" aria-expanded={shown && !slim} title={slim ? g : undefined} onClick={() => { if (slim) { slimmer(false); setGroups({ ...groups, [g]: true }); } else setGroups({ ...groups, [g]: !shown }); }} className={cls}><Icon size={19} strokeWidth={1.75} aria-hidden className="shrink-0" /><span className={`min-w-0 flex-1 truncate text-left ${slim ? 'lg:sr-only' : ''}`}>{g}</span>{!shown && links.some((l) => waitsAt(l[1])[0]) && <Count n={links.reduce((sum, l) => sum + waitsAt(l[1])[0], 0)} what="waiting" className={hide} />}<ChevronDown size={16} aria-hidden className={`transition-transform duration-200 ${hide} ${shown ? 'rotate-180' : ''}`} /></button>
              <div className={`grid transition-[grid-template-rows] duration-200 ${shown ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]'} ${hide}`}><ul className={`overflow-hidden pt-1 ${shown ? '' : 'invisible'}`}>{links.map(([t, h]) => { const on = isOn(path, h); return <li key={h}><Link href={h} aria-current={on ? 'page' : undefined} className={`ml-5 flex min-h-9 items-center gap-3 rounded-lg px-3 text-[14.5px] transition-colors before:size-1.5 before:shrink-0 before:rounded-full before:transition-colors ${on ? 'bg-white/12 font-semibold text-white before:bg-white' : 'text-white/72 before:bg-white/30 hover:bg-white/6 hover:text-white hover:before:bg-white/70'}`}><span className="min-w-0 flex-1 truncate">{t}</span>{!!waitsAt(h)[0] && <Count n={waitsAt(h)[0]} what={waitsAt(h)[1]} />}</Link></li>; })}</ul></div></li>; })}</ul>{!nav.length && <p className="px-4 py-3 text-sm text-white/80">Nothing in the menu matches.</p>}</nav>
          <div className="shrink-0 p-4"><button type="button" onClick={logout} className={`flex min-h-11 w-full items-center gap-3 rounded-xl bg-white/10 px-4 font-semibold text-white transition-colors hover:bg-white/18 ${slim ? 'lg:justify-center lg:px-0' : ''}`}><LogOut size={18} aria-hidden /><span className={slim ? 'lg:sr-only' : ''}>Log out</span></button></div>
        </aside>
        <div inert={open} className="min-w-0 p-3 sm:p-4 lg:pl-5">
          <header data-chrome className="sticky top-3 z-20 mb-4 flex h-15 items-center gap-2 rounded-full bg-white/95 px-3 shadow-[0_2px_14px_rgb(42_7_18/.06)] backdrop-blur sm:gap-3">
            <button ref={menuBtn} type="button" className="icon-btn lg:hidden" aria-label="Open menu" aria-expanded={open} aria-controls="admin-nav" onClick={() => setOpen(true)}><Menu size={18} aria-hidden /></button>
            <button type="button" className="icon-btn max-lg:hidden" aria-label={slim ? 'Widen menu' : 'Narrow menu'} onClick={() => slimmer(!slim)}>{slim ? <PanelLeftOpen size={18} aria-hidden /> : <PanelLeftClose size={18} aria-hidden />}</button>
            <a href={STORE} target="_blank" rel="noopener" className="icon-btn" aria-label="View store" title="View store"><ExternalLink size={17} aria-hidden /></a>
            <nav aria-label="Quick links" className={`hidden items-center gap-1 ${cutoff?.status.enabled ? '2xl:flex' : 'xl:flex'}`}>{QUICK.filter(may).map(([t, h]) => <Link key={h} href={h} aria-current={isOn(path, h) ? 'page' : undefined} className={`flex min-h-9 items-center rounded-full px-4 font-semibold transition-colors ${isOn(path, h) ? 'bg-brand text-white' : 'text-ink hover:bg-tint hover:text-brand'}`}>{t}</Link>)}</nav>
            {add.length > 0 && <Pop left className="flex min-h-9 items-center gap-2 rounded-full bg-soft px-4 font-semibold text-brand-dark transition-colors hover:bg-[#f6dbe3]" button={<><span className="max-sm:sr-only">Add new</span><Plus size={16} aria-hidden /></>}>{add.map(([t, h]) => <Link key={h} href={h} className={item}>{t}</Link>)}</Pop>}
            <div className="ml-auto flex items-center gap-2 sm:gap-3">
              {cutoff?.status.enabled && <CutoffPill cutoff={cutoff} manage={user.roles.includes('ADMIN')} />}
              {mayRequests && <Link href="/requests" aria-label={wanted === null ? 'Product requests' : `New product requests: ${wanted}`} title="New product requests" className="icon-btn relative"><Bell size={18} aria-hidden />{!!wanted && <span aria-hidden className="absolute -top-0.5 -right-0.5 grid h-5 min-w-5 place-items-center rounded-full border-2 border-white bg-brand px-1 text-[11px] leading-none font-semibold text-white tabular-nums">{wanted > 99 ? '99+' : wanted}</span>}</Link>}
              <Pop label={`Notifications, ${alerts.length} ${alerts.length === 1 ? 'topic' : 'topics'}`} className="icon-btn relative" button={<><ClipboardList size={18} aria-hidden />{alerts.length > 0 && <span aria-hidden className="absolute top-1.5 right-2 size-2.5 rounded-full border-2 border-white bg-brand" />}</>}><p className="px-3 py-2 font-semibold text-ink">Needs attention</p>{alerts.length ? alerts.map(([t, n, h]) => <Link key={h} href={h} className={item}><span className="grid min-w-8 place-items-center rounded-full bg-soft px-2 py-0.5 text-sm font-semibold text-brand-dark tabular-nums">{n}</span>{t}</Link>) : <p className="px-3 pb-2">You’re all caught up.</p>}</Pop>
              <Pop className="flex items-center gap-2.5 rounded-full p-1 pr-2 transition-colors hover:bg-tint" button={<><span className="sr-only">Account menu, </span><span className="hidden text-right leading-tight md:block"><span className="block max-w-40 truncate font-semibold text-ink">{user.name}</span><span className="block max-w-40 truncate text-xs">{role}</span></span><Avatar name={user.name} className="size-9" /></>}><p className="border-b border-line px-3 pt-1 pb-3 text-sm break-words"><b className="text-ink">{user.name}</b><br />{user.email}<br />{role}</p>{!ownPagesOnly && <Link href="/account" className={`${item} mt-1`}><UserRound size={17} aria-hidden />Your account</Link>}<button type="button" onClick={logout} className={`${item} w-full`}><LogOut size={17} aria-hidden />Sign out</button></Pop>
            </div>
          </header>
          <main id="main" tabIndex={-1} className="min-w-0 outline-none"><div key={path} className="animate-rise">{path === '/' && landing ? null : children}</div></main>
        </div>
      </div>
      <div data-chrome role="status" aria-live="polite" className="pointer-events-none fixed inset-x-0 bottom-6 z-[70] flex justify-center px-4">{msg && <p className="animate-pop rounded-full bg-night px-6 py-3 text-white shadow-xl">{msg}</p>}</div></Ctx>
  );
}
