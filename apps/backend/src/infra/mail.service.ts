import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import nodemailer from 'nodemailer';
import { config } from '../config.js';
import { QueueService } from './queue.service.js';

export interface Mail { to: string; subject: string; html: string }
export const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

@Injectable()
export class MailService implements OnModuleInit {
  private readonly log = new Logger('Mail');
  private readonly smtp = config.MAIL_DRIVER === 'smtp' ? nodemailer.createTransport(config.SMTP_URL) : null;
  /** Test driver only (MAIL_DRIVER=memory). */
  readonly sent: Mail[] = [];

  constructor(private readonly queue: QueueService) {}
  onModuleInit() {
    this.queue.process<Mail>('email', (m) => this.deliver(m), 3);
  }
  /** dedupeKey becomes the job id, so the same event never sends two emails. */
  async send(to: string, subject: string, body: string, dedupeKey?: string) {
    const mail: Mail = { to, subject, html: `<div style="font-family:Arial,sans-serif;max-width:600px;margin:auto;color:#333"><h1 style="color:#BF1740">Roopelle</h1>${body}</div>` };
    if (config.MAIL_DRIVER === 'memory') { this.sent.push(mail); return; }
    await this.queue.add('email', mail, dedupeKey ? { jobId: dedupeKey.replace(/:/g, '-') } : {}).catch((e: Error) => this.log.error(`Could not queue email: ${e.message}`));
  }
  private async deliver(m: Mail) {
    if (this.smtp) await this.smtp.sendMail({ from: config.MAIL_FROM, ...m });
    else this.log.log(`[console mail] to=${m.to} subject="${m.subject}"\n${m.html}`);
  }
}
