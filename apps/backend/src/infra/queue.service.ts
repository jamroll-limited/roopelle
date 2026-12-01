import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { Queue, Worker, type Job, type JobsOptions } from 'bullmq';
import { config } from '../config.js';

function connection() {
  const u = new URL(config.REDIS_URL);
  return { host: u.hostname, port: Number(u.port || 6379), db: Number(u.pathname.slice(1) || 0), username: u.username || undefined, password: u.password || undefined, maxRetriesPerRequest: null };
}
const prefix = `${config.REDIS_PREFIX}bull`;

/** Thin BullMQ wrapper. In dev/test the API process also runs workers; in production run a separate WORKER_MODE process. */
@Injectable()
export class QueueService implements OnModuleDestroy {
  private readonly log = new Logger('Queue');
  private readonly queues = new Map<string, Queue>();
  private readonly workers: Worker[] = [];
  readonly runWorkers = config.WORKER_MODE || config.NODE_ENV !== 'production';

  private queue(name: string) {
    let q = this.queues.get(name);
    if (!q) {
      q = new Queue(name, { connection: connection(), prefix });
      this.queues.set(name, q);
    }
    return q;
  }
  add(name: string, data: unknown, opts: JobsOptions = {}) {
    return this.queue(name).add(name, data, { attempts: 3, backoff: { type: 'exponential', delay: 2000 }, removeOnComplete: 500, removeOnFail: 1000, ...opts });
  }
  /** Recurring job. Safe to call on every boot: the scheduler id is upserted. */
  every(name: string, ms: number) {
    if (!this.runWorkers) return;
    this.queue(name).upsertJobScheduler(name, { every: ms }, { name, opts: { removeOnComplete: 10, removeOnFail: 50 } }).catch((e: Error) => this.log.warn(e.message));
  }
  process<T>(name: string, handler: (data: T, job: Job) => Promise<unknown>, concurrency = 1) {
    if (!this.runWorkers) return;
    const w = new Worker(name, (job) => handler(job.data as T, job), { connection: connection(), prefix, concurrency });
    w.on('failed', (job, e) => this.log.error(`${name} ${job?.id}: ${e.message}`));
    this.workers.push(w);
  }
  async onModuleDestroy() {
    await Promise.all(this.workers.map((w) => w.close()));
    await Promise.all([...this.queues.values()].map((q) => q.close()));
  }
}
