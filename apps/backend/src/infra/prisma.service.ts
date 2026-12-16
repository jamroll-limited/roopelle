import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { config } from '../config.js';
import { PrismaClient, type Prisma } from '../generated/prisma/client.js';

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleDestroy {
  constructor() {
    // The driver sends times as UTC text, so the session must read them as UTC whatever the server's own time zone is.
    // Poolers may ignore `options`; Supabase sessions are UTC already.
    // Longer limits than Prisma's 2 s and 5 s: a hosted database adds its network delay to every query.
    super({
      // Prisma issues sibling relation reads concurrently on a transaction's single connection.
      adapter: new PrismaPg({ connectionString: config.DATABASE_URL, max: config.DATABASE_POOL_MAX, options: '-c timezone=UTC', pipeline: true }),
      transactionOptions: { maxWait: 10_000, timeout: 20_000 },
    });
  }
  async onModuleDestroy() {
    await this.$disconnect();
  }
}
export type Tx = Prisma.TransactionClient;
