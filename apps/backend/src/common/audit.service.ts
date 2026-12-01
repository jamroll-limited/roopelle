import { Injectable } from '@nestjs/common';
import { PrismaService } from '../infra/prisma.service.js';
import type { Prisma } from '../generated/prisma/client.js';

const json = (v: unknown) => (v === undefined ? undefined : (JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue));
@Injectable()
export class AuditService {
  constructor(private readonly db: PrismaService) {}
  log(actorId: string | null, action: string, entityType: string, entityId: string | null, before?: unknown, after?: unknown, ip?: string) {
    return this.db.auditLog.create({ data: { actorId, action, entityType, entityId, before: json(before), after: json(after), ip } });
  }
}
