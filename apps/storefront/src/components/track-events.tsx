'use client';
import Link from 'next/link';
import { useEffect, useRef } from 'react';
import { trackSearch, trackSelectItem, trackViewItemList, type TrackItem } from '@/lib/tracking';

/** Fires GA4 view_item_list (and Search across GA4/Meta/TikTok/Clarity when searchQuery is set) once per listing render. */
export function TrackItemList({ listName, items, searchQuery }: { listName: string; items: TrackItem[]; searchQuery?: string }) {
  const key = `${listName}:${searchQuery ?? ''}:${items.map((i) => i.id).join(',')}`;
  const fired = useRef('');
  useEffect(() => {
    if (fired.current === key) return;
    fired.current = key;
    if (searchQuery) trackSearch(searchQuery);
    if (items.length) trackViewItemList(listName, items);
  }, [key, listName, items, searchQuery]);
  return null;
}

/** Client Link wrapper that emits GA4 select_item when a customer clicks a product card. */
export function TrackProductLink({
  href,
  listName,
  item,
  index,
  className,
  tabIndex,
  'aria-hidden': ariaHidden,
  children,
}: {
  href: string;
  listName: string;
  item: TrackItem;
  index?: number;
  className?: string;
  tabIndex?: number;
  'aria-hidden'?: boolean;
  children: React.ReactNode;
}) {
  return (
    <Link
      href={href}
      className={className}
      tabIndex={tabIndex}
      aria-hidden={ariaHidden}
      onClick={() => trackSelectItem(listName, item, index)}
    >
      {children}
    </Link>
  );
}
