import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { BD_PHONE_REGEX, normalizeBdPhone, ORDER_SMS_DEFAULTS, ORDER_SMS_PURPOSE, orderSmsKey, renderOrderSms, type OrderSmsEvent } from '@roopelle/shared';
import { PrismaService } from '../../infra/prisma.service.js';
import { SmsService } from '../../infra/sms.service.js';

const CUSTOM_DELIVERY_ASSIGNED_PURPOSE = 'ORDER_DELIVERY_ASSIGNED';
const CUSTOM_DELIVERY_STATUS_PURPOSE = 'ORDER_DELIVERY_STATUS';
const PURPOSES: string[] = [...Object.values(ORDER_SMS_PURPOSE), CUSTOM_DELIVERY_ASSIGNED_PURPOSE, CUSTOM_DELIVERY_STATUS_PURPOSE];

/** What a handover knows about who carries the parcel (tickets 16, 17, 18). */
export interface HandoverInfo { deliveryManName?: string; deliveryManPhone?: string; trackingUrl?: string }

/**
 * The one way an order SMS goes out. Call it AFTER the order change is committed, keyed on the event, never on a status:
 * `send(orderId, 'handedOver', { deliveryManName, deliveryManPhone })` or `send(orderId, 'delivered')`.
 * The Customer's SMS opt-out is deliberately not checked: these are transactional messages (spec: sent after the order commits, failures retried).
 */
@Injectable()
export class OrderSmsService {
  private readonly log = new Logger('OrderSms');
  constructor(private readonly db: PrismaService, private readonly sms: SmsService) {}

  /** Never throws: a gateway or database failure is logged (the SMS log shows FAILED) and the order change stays. */
  async send(orderId: string, event: OrderSmsEvent, handover: HandoverInfo = {}): Promise<void> {
    try {
      const o = await this.db.order.findUnique({ where: { id: orderId }, include: { addresses: { where: { type: 'SHIPPING' }, take: 1 } } });
      if (!o) return;
      const stored = (await this.db.setting.findUnique({ where: { key: orderSmsKey(event) } }))?.value;
      const template = typeof stored === 'string' && stored.trim() ? stored : ORDER_SMS_DEFAULTS[event];
      const deliveryInfo = handover.trackingUrl ? `Track: ${handover.trackingUrl}` : handover.deliveryManName ? `Delivery man: ${[handover.deliveryManName, handover.deliveryManPhone].filter(Boolean).join(' ')}` : '';
      const message = renderOrderSms(template, {
        name: o.addresses[0]?.fullName ?? 'Customer', orderNumber: `RP-${o.number}`, total: o.grandTotal.toFixed(2), reason: o.rejectReason ?? '',
        invoiceNumber: o.invoiceNumber?.toString() ?? '', deliveryDate: o.deliveryDate?.toISOString().slice(0, 10) ?? '',
        deliveryInfo, deliveryManName: handover.deliveryManName ?? '', deliveryManPhone: handover.deliveryManPhone ?? '', trackingUrl: handover.trackingUrl ?? '',
      });
      const purpose = ORDER_SMS_PURPOSE[event];
      const phone = normalizeBdPhone(o.phone);
      if (!BD_PHONE_REGEX.test(phone)) {
        await this.db.smsLog.create({ data: { phone: o.phone, purpose, message, result: 'SKIPPED', error: 'Not sent: the order has no valid Customer phone number', orderId } });
        return;
      }
      await this.sms.send(phone, message, purpose, undefined, orderId);
    } catch (e) {
      this.log.error(`${event} SMS for order ${orderId} failed: ${(e as Error).message}`);
    }
  }

  /** Optional SMS when staff assign a Custom Delivery Man before handover; never throws. */
  async sendDeliveryManAssigned(orderId: string, info: { deliveryManName: string; deliveryManPhone?: string | null }): Promise<void> {
    try {
      const o = await this.db.order.findUnique({ where: { id: orderId }, include: { addresses: { where: { type: 'SHIPPING' }, take: 1 } } });
      if (!o) return;
      const name = o.addresses[0]?.fullName ?? 'Customer';
      const who = [info.deliveryManName, info.deliveryManPhone].filter(Boolean).join(' ');
      const message = `Hi ${name}, Delivery man: ${who} has been assigned to your Roopelle order RP-${o.number}.`;
      const phone = normalizeBdPhone(o.phone);
      if (!BD_PHONE_REGEX.test(phone)) {
        await this.db.smsLog.create({ data: { phone: o.phone, purpose: CUSTOM_DELIVERY_ASSIGNED_PURPOSE, message, result: 'SKIPPED', error: 'Not sent: the order has no valid Customer phone number', orderId } });
        return;
      }
      await this.sms.send(phone, message, CUSTOM_DELIVERY_ASSIGNED_PURPOSE, undefined, orderId);
    } catch (e) {
      this.log.error(`deliveryManAssigned SMS for order ${orderId} failed: ${(e as Error).message}`);
    }
  }

  /** Optional SMS when staff update the delivery status of a Custom Delivery Man order; never throws. */
  async sendDeliveryStatusUpdate(orderId: string, statusLabel: string, info: { deliveryManName: string; deliveryManPhone?: string | null }): Promise<void> {
    try {
      const o = await this.db.order.findUnique({ where: { id: orderId }, include: { addresses: { where: { type: 'SHIPPING' }, take: 1 } } });
      if (!o) return;
      const name = o.addresses[0]?.fullName ?? 'Customer';
      const who = [info.deliveryManName, info.deliveryManPhone].filter(Boolean).join(' ');
      const message = `Hi ${name}, delivery status for your Roopelle order RP-${o.number} is now ${statusLabel}. Delivery man: ${who}.`;
      const phone = normalizeBdPhone(o.phone);
      if (!BD_PHONE_REGEX.test(phone)) {
        await this.db.smsLog.create({ data: { phone: o.phone, purpose: CUSTOM_DELIVERY_STATUS_PURPOSE, message, result: 'SKIPPED', error: 'Not sent: the order has no valid Customer phone number', orderId } });
        return;
      }
      await this.sms.send(phone, message, CUSTOM_DELIVERY_STATUS_PURPOSE, undefined, orderId);
    } catch (e) {
      this.log.error(`deliveryStatusUpdate SMS for order ${orderId} failed: ${(e as Error).message}`);
    }
  }

  /** Sends a FAILED order SMS again as one new SmsLog row with the same message and purpose. Resolves to whether the gateway accepted it. */
  async resend(smsLogId: string): Promise<{ sent: boolean }> {
    const row = await this.db.smsLog.findUnique({ where: { id: smsLogId } });
    if (!row) throw new NotFoundException('SMS message not found');
    if (!row.orderId || !PURPOSES.includes(row.purpose)) throw new BadRequestException('Only order messages can be resent');
    if (row.result !== 'FAILED') throw new BadRequestException('Only a failed message can be resent');
    // A double click or a second Employee must not text the Customer twice.
    if (await this.db.smsLog.findFirst({ where: { orderId: row.orderId, purpose: row.purpose, result: { in: ['PENDING', 'SENT'] }, createdAt: { gt: row.createdAt } }, select: { id: true } })) throw new ConflictException('This message was already sent again');
    return { sent: await this.sms.send(row.phone, row.message, row.purpose, undefined, row.orderId) };
  }
}
