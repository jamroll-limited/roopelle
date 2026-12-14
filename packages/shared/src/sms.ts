/** GSM 03.38 default alphabet (one septet each) and its extension table (two septets each). */
const GSM_BASIC = new Set('@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà');
const GSM_EXTENDED = new Set('\f^{}\\[~]|€');

export interface SmsParts { encoding: 'GSM' | 'UNICODE'; length: number; perPart: number; parts: number }

/**
 * How many SMS parts a message is billed as. Any character outside the GSM alphabet (every Bangla letter, most emoji)
 * makes the whole message Unicode: 70 characters in one SMS, 67 per part when it is longer. A GSM message holds 160
 * characters (extension characters such as `{` or `€` count 2), 153 per part when it is longer.
 */
export function smsParts(message: string): SmsParts {
  let septets = 0; let gsm = true;
  for (const ch of message) {
    if (GSM_BASIC.has(ch)) septets += 1; else if (GSM_EXTENDED.has(ch)) septets += 2; else { gsm = false; break; }
  }
  const length = gsm ? septets : message.length; // Unicode is counted in UTF-16 units, as the network does
  const [single, multi] = gsm ? [160, 153] : [70, 67];
  return { encoding: gsm ? 'GSM' : 'UNICODE', length, perPart: length > single ? multi : single, parts: !length ? 0 : length <= single ? 1 : Math.ceil(length / multi) };
}

/* ---------- order SMS ---------- */

/** The five order messages. Each is a template in the setting `sms.template.<event>` (camelCase: setting keys allow no underscore). */
export const ORDER_SMS_EVENTS = ['placed', 'rejected', 'confirmed', 'handedOver', 'delivered'] as const;
export type OrderSmsEvent = (typeof ORDER_SMS_EVENTS)[number];
export const orderSmsKey = (event: OrderSmsEvent) => `sms.template.${event}`;
/** The SmsLog purpose of each event. */
export const ORDER_SMS_PURPOSE: Record<OrderSmsEvent, string> = { placed: 'ORDER_PLACED', rejected: 'ORDER_REJECTED', confirmed: 'ORDER_CONFIRMED', handedOver: 'ORDER_HANDED_OVER', delivered: 'ORDER_DELIVERED' };
/** The placeholders each template may use; saving a template with any other `{word}` is refused. `deliveryInfo` is "Delivery man: name phone" or "Track: link", whichever the handover has. */
export const ORDER_SMS_PLACEHOLDERS: Record<OrderSmsEvent, readonly string[]> = {
  placed: ['name', 'orderNumber', 'total'],
  rejected: ['name', 'orderNumber', 'reason'],
  confirmed: ['name', 'orderNumber', 'invoiceNumber', 'deliveryDate', 'total'],
  handedOver: ['name', 'orderNumber', 'deliveryInfo', 'deliveryManName', 'deliveryManPhone', 'trackingUrl'],
  delivered: ['name', 'orderNumber'],
};
/** Used until an Admin saves their own wording. Plain GSM text, so a message without a Bangla name stays one SMS part. */
export const ORDER_SMS_DEFAULTS: Record<OrderSmsEvent, string> = {
  placed: 'Hi {name}, we received your Roopelle order {orderNumber} (Tk {total}). We will contact you to confirm it.',
  rejected: 'Hi {name}, sorry, we could not process your Roopelle order {orderNumber}: {reason}.',
  confirmed: 'Hi {name}, your Roopelle order {orderNumber} is confirmed. Invoice {invoiceNumber}. Delivery on {deliveryDate}. Total Tk {total}.',
  handedOver: 'Hi {name}, your Roopelle order {orderNumber} is on its way. {deliveryInfo}',
  delivered: 'Hi {name}, your Roopelle order {orderNumber} was delivered. Thank you for shopping with Roopelle!',
};
const PLACEHOLDER = /\{([^{}]*)\}/g;

/** The reason a template cannot be saved, or null when it is fine. `key` is the full setting key. */
export function checkOrderSmsTemplate(key: string, value: unknown): string | null {
  const event = ORDER_SMS_EVENTS.find((e) => orderSmsKey(e) === key);
  if (!event) return `Unknown SMS template ${key}`;
  if (typeof value !== 'string' || !value.trim()) return 'The message cannot be empty';
  if (value.length > 480) return 'The message is too long: 480 characters at most';
  const allowed = ORDER_SMS_PLACEHOLDERS[event];
  const bad = [...new Set([...value.matchAll(PLACEHOLDER)].map((m) => m[1]).filter((p) => !allowed.includes(p)))];
  return bad.length ? `Unknown placeholder ${bad.map((p) => `{${p}}`).join(', ')}. This message can use ${allowed.map((p) => `{${p}}`).join(', ')}.` : null;
}

/** Fills the placeholders (an unfilled one becomes empty) and tidies the gaps that leaves. */
export const renderOrderSms = (template: string, values: Record<string, string>) => template.replace(PLACEHOLDER, (_, k: string) => values[k] ?? '').replace(/[ \t]{2,}/g, ' ').trim();
