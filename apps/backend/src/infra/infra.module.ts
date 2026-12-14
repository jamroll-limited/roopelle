import { Global, Module } from '@nestjs/common';
import { MailService } from './mail.service.js';
import { PrismaService } from './prisma.service.js';
import { QueueService } from './queue.service.js';
import { RedisService } from './redis.service.js';
import { SmsService } from './sms.service.js';
import { StorageService } from './storage.service.js';
import { AuditService } from '../common/audit.service.js';

const providers = [PrismaService, RedisService, QueueService, MailService, SmsService, StorageService, AuditService];
@Global()
@Module({ providers, exports: providers })
export class InfraModule {}
