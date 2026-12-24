import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { normalizeBdPhone, otpRequestSchema } from '@roopelle/shared';
import { config } from '../config.js';
import { PrismaService } from './prisma.service.js';

/**
 * Muthofun (Muthobarta) gateway: POST { receiver, message, remove_duplicate } with `Authorization: Token <key>`.
 * A send counts only when the reply has code 200 and a row for the same number that is Pending or Delivered.
 */
export class MuthofunDriver {
  constructor(private readonly o: { apiKey: string; apiUrl: string; senderId?: string }) {}
  async send(phone: string, message: string) {
    const receiver = normalizeBdPhone(phone);
    const body: Record<string, unknown> = { receiver, message, remove_duplicate: true };
    if (this.o.senderId) body.sender_id = this.o.senderId;
    const r = await fetch(this.o.apiUrl, {
      method: 'POST', body: JSON.stringify(body), signal: AbortSignal.timeout(10_000),
      headers: { authorization: `Token ${this.o.apiKey}`, 'content-type': 'application/json', accept: 'application/json' },
    });
    const j = (await r.json().catch(() => null)) as { code?: unknown; data?: unknown } | null;
    const rows = r.ok && j?.code === 200 && Array.isArray(j.data) ? (j.data as { receiver?: unknown; status?: unknown }[]) : [];
    const accepted = rows.some((d) => typeof d?.receiver === 'string' && normalizeBdPhone(d.receiver) === receiver && (d.status === 'Pending' || d.status === 'Delivered'));
    // The reply holds the number and the message (maybe an OTP), so it is never logged or thrown.
    if (!accepted) throw new Error(`Muthofun did not accept the SMS (HTTP ${r.status})`);
  }
}

export class MemorySmsDriver {
  readonly sent: { to: string; message: string }[] = [];
  async send(to: string, message: string) { this.sent.push({ to, message }); }
}

@Injectable()
export class SmsService {
  private readonly log = new Logger('Sms');
  readonly driver = config.SMS_DRIVER === 'memory' ? new MemorySmsDriver()
    : new MuthofunDriver({ apiKey: config.MUTHOFUN_API_KEY ?? '', apiUrl: config.MUTHOFUN_API_URL, senderId: config.MUTHOFUN_SENDER_ID });
  constructor(private readonly db: PrismaService) {
    // Said once at startup, so a missing key is seen before a customer waits for a code that only went to this console.
    if (config.SMS_DRIVER === 'memory') this.log.log('SMS: kept in memory (tests)');
    else if (config.MUTHOFUN_API_KEY) this.log.log('SMS: sending through Muthofun');
    else this.log.warn(`SMS: MUTHOFUN_API_KEY is not set, so messages are ${config.NODE_ENV === 'production' ? 'refused' : 'only printed to this console'}`);
  }

  /** `campaignId` links the SmsLog row to the SMS campaign that sent it, `orderId` to the order it is about. Resolves to whether the gateway accepted the message (only OTP purposes throw on failure). */
  async send(to: string, message: string, purpose = 'GENERAL', campaignId?: string, orderId?: string): Promise<boolean> {
    const phone = normalizeBdPhone(to);
    const otp = otpRequestSchema.shape.purpose.options.some((p) => p === purpose);
    // Persist only a safe summary: gateway replies can echo the entire OTP message.
    const row = await this.db.smsLog.create({ data: { phone, purpose, message: otp ? message.replace(/\d/g, '*') : message, result: 'PENDING', campaignId, orderId } });
    let failed = false; let gatewayResult = 'Accepted';
    try {
      if (config.SMS_DRIVER === 'muthofun' && !config.MUTHOFUN_API_KEY) {
        // ADR 0007: without a key, development prints the message; production refuses to send.
        if (config.NODE_ENV === 'production') throw new Error('SMS is not configured');
        this.log.log(`[console sms] to=${phone}\n${message}`);
        gatewayResult = 'Printed to console (no gateway key)';
      } else await this.driver.send(phone, message);
    } catch { failed = true; }
    await this.db.smsLog.update({ where: { id: row.id }, data: { result: failed ? 'FAILED' : 'SENT', gatewayResult: failed ? 'Not accepted' : gatewayResult, error: failed ? 'SMS gateway did not accept the message' : null } });
    if (failed && otp) throw new ServiceUnavailableException('SMS could not be sent. Please try again later.');
    return !failed;
  }
}
