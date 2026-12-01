import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { config } from '../config.js';
import { PrismaClient, type Prisma } from '../generated/prisma/client.js';

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleDestroy {
  constructor() {
    // The driver sends times as UTC text, so the session must read them as UTC whatever the server's own time zone is.
    super({ adapter: new PrismaPg({ connectionString: config.DATABASE_URL, max: 15, options: '-c timezone=UTC' }) });
  }
  async onModuleDestroy() {
    await this.$disconnect();
  }
}
export type Tx = Prisma.TransactionClient;
