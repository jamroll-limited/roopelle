import { describe, expect, it } from 'vitest';
import { bdPhoneDigits, MarketingService, sha256, toTikTokEventName } from './marketing.service.js';

describe('MarketingService helpers & payloads', () => {
  const svc = new MarketingService({} as never, {} as never);

  it('normalizes Bangladeshi phones for Meta (8801...) and TikTok (+8801...)', () => {
    expect(bdPhoneDigits('01712-345678')).toBe('8801712345678');
    expect(bdPhoneDigits('+8801712345678')).toBe('8801712345678');
    expect(bdPhoneDigits('8801712345678')).toBe('8801712345678');
  });

  it('maps TikTok Events API v1.3 event names and skips unsupported PageView', () => {
    expect(toTikTokEventName('PageView')).toBeNull();
    expect(toTikTokEventName('Purchase')).toBe('CompletePayment');
    expect(toTikTokEventName('Lead')).toBe('SubmitForm');
    expect(toTikTokEventName('AddToCart')).toBe('AddToCart');
    expect(toTikTokEventName('ViewContent')).toBe('ViewContent');
    expect(toTikTokEventName('InitiateCheckout')).toBe('InitiateCheckout');
  });

  it('builds a valid Meta CAPI Purchase payload with hashed PII, event_id, and test_event_code', () => {
    const payload = svc.buildMetaPayload(
      { metaTestEventCode: 'TEST12345' },
      {
        eventName: 'Purchase',
        eventId: 'purchase_RP-100001',
        eventSourceUrl: 'https://roopelle.com/order/RP-100001',
        value: 1450,
        currency: 'BDT',
        contentIds: ['SKU-1'],
        contents: [{ id: 'SKU-1', name: 'Serum', quantity: 2, price: 725 }],
        orderId: 'RP-100001',
        attr: { ip: '103.10.10.10', userAgent: 'Mozilla/5.0', fbp: 'fb.1.123.456', fbc: 'fb.1.123.abc' },
        user: { email: 'Test@Example.com', phone: '01712345678', name: 'Ayesha Rahman', city: 'Dhaka', externalId: 'u_1' },
      },
    ) as { test_event_code?: string; data: { event_name: string; event_id: string; user_data: Record<string, unknown>; custom_data: Record<string, unknown> }[] };

    expect(payload.test_event_code).toBe('TEST12345');
    expect(payload.data).toHaveLength(1);
    const ev = payload.data[0]!;
    expect(ev.event_name).toBe('Purchase');
    expect(ev.event_id).toBe('purchase_RP-100001');
    expect(ev.user_data.em).toEqual([sha256('test@example.com')]);
    expect(ev.user_data.ph).toEqual([sha256('8801712345678')]);
    expect(ev.user_data.fn).toEqual([sha256('ayesha')]);
    expect(ev.user_data.ln).toEqual([sha256('rahman')]);
    expect(ev.user_data.country).toEqual([sha256('bd')]);
    expect(ev.user_data.fbp).toBe('fb.1.123.456');
    expect(ev.user_data.fbc).toBe('fb.1.123.abc');
    expect(ev.custom_data).toMatchObject({
      value: 1450,
      currency: 'BDT',
      content_type: 'product',
      content_ids: ['SKU-1'],
      num_items: 2,
      order_id: 'RP-100001',
    });
  });

  it('builds a valid TikTok Events API v1.3 CompletePayment payload with E.164 hashed phone and test_event_code', () => {
    const payload = svc.buildTikTokPayload(
      { tiktokPixelId: 'TTPIXEL123', tiktokTestEventCode: 'TEST999' },
      {
        eventName: 'CompletePayment',
        eventId: 'purchase_RP-100001',
        eventSourceUrl: 'https://roopelle.com/order/RP-100001',
        value: 1450,
        currency: 'BDT',
        contents: [{ id: 'SKU-1', name: 'Serum', quantity: 2, price: 725 }],
        orderId: 'RP-100001',
        attr: { ip: '103.10.10.10', userAgent: 'Mozilla/5.0', ttp: 'ttp_val', ttclid: 'ttclid_val' },
        user: { email: 'Test@Example.com', phone: '01712345678', externalId: 'u_1' },
      },
    ) as { event_source: string; event_source_id: string; test_event_code?: string; data: { event: string; event_id: string; user: Record<string, unknown>; properties: Record<string, unknown> }[] };

    expect(payload.event_source).toBe('web');
    expect(payload.event_source_id).toBe('TTPIXEL123');
    expect(payload.test_event_code).toBe('TEST999');
    const ev = payload.data[0]!;
    expect(ev.event).toBe('CompletePayment');
    expect(ev.event_id).toBe('purchase_RP-100001');
    expect(ev.user.email).toBe(sha256('test@example.com'));
    expect(ev.user.phone).toBe(sha256('+8801712345678'));
    expect(ev.user.ttp).toBe('ttp_val');
    expect(ev.user.ttclid).toBe('ttclid_val');
    expect(ev.properties).toMatchObject({
      value: 1450,
      currency: 'BDT',
      content_type: 'product',
      order_id: 'RP-100001',
    });
  });
});
