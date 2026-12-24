'use client';
import { BD_PHONE_REGEX, normalizeBdPhone } from '@roopelle/shared/bd';
import type { CartDTO } from '@roopelle/shared';
import { useCallback, useEffect, useRef } from 'react';
import { values } from './form';

const WAIT_MS = 1500;
interface Choices { district: string; policeStationId: string; packagingOptionId?: string; paymentMethod: string }

/**
 * Saves a started checkout, so the store can call a customer who leaves before placing the order. Sends 1.5 seconds after the last change, and at
 * once when the page is hidden or left. Only what the customer changes is a reason to send: opening the page with saved details is not.
 * Best effort: a failure is never shown and never gets in the way of ordering. Put `box` and `onInput` on an element around the form; call `stop` once the order is placed.
 */
export function useIncompleteCheckout(cart: CartDTO | null, choices: Choices) {
  const box = useRef<HTMLDivElement>(null); const latest = useRef(choices); const timer = useRef<ReturnType<typeof setTimeout>>(undefined); const pending = useRef<string | null>(null); const stopped = useRef(false);
  useEffect(() => { latest.current = choices; });
  const flush = useCallback(() => {
    clearTimeout(timer.current); const body = pending.current; pending.current = null;
    if (!body || stopped.current) return;
    void fetch('/api/v1/checkout/incomplete', { method: 'POST', keepalive: true, headers: { 'content-type': 'application/json' }, body }).catch(() => undefined);
  }, []);
  /** Reads the form now, so the text is still there to send if the page goes away. */
  const note = useCallback(() => {
    const form = box.current?.querySelector('form'); if (!form || stopped.current) return;
    const v = values(form); const get = (k: string) => v[`shippingAddress.${k}`] ?? ''; const phone = normalizeBdPhone(get('phone'));
    clearTimeout(timer.current); pending.current = null;
    if (!BD_PHONE_REGEX.test(phone)) return;
    pending.current = JSON.stringify({ phone, fullName: get('fullName'), email: v.email ?? '', line1: get('line1'), area: get('area'), customerNote: v.customerNote ?? '', ...latest.current, paymentMethod: latest.current.paymentMethod || null });
    timer.current = setTimeout(flush, WAIT_MS);
  }, [flush]);
  // After React has applied the change, so a new choice of district, packaging or payment is read and not the one before it.
  const onInput = useCallback(() => { setTimeout(note, 0); }, [note]);

  // A cart change made here (quantity, removed item, coupon) counts as an edit; the cart arriving for the first time does not.
  const contents = cart && JSON.stringify([cart.items.map((i) => [i.variantId, i.quantity]), cart.coupon?.code]); const before = useRef<string | null>(null);
  useEffect(() => { if (contents && before.current && before.current !== contents) note(); before.current = contents; }, [contents, note]);

  useEffect(() => {
    const hidden = () => { if (document.visibilityState === 'hidden') flush(); };
    document.addEventListener('visibilitychange', hidden); window.addEventListener('pagehide', flush);
    return () => { document.removeEventListener('visibilitychange', hidden); window.removeEventListener('pagehide', flush); flush(); };
  }, [flush]);
  const stop = useCallback(() => { stopped.current = true; pending.current = null; clearTimeout(timer.current); }, []);
  return { box, onInput, stop };
}
