import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { MuthofunDriver } from '../src/infra/sms.service.js';

/** Muthofun stand-in: records each request and answers with whatever the test sets. It is not the real gateway. */
let reply: { status: number; body: unknown }; let seen: { auth?: string; body: Record<string, unknown> }[] = [];
let server: Server; let sms: MuthofunDriver;
beforeAll(async () => {
  server = createServer((req, res) => {
    const parts: Buffer[] = []; req.on('data', (c: Buffer) => parts.push(c)).on('end', () => {
      seen.push({ auth: req.headers.authorization, body: JSON.parse(Buffer.concat(parts).toString()) });
      res.writeHead(reply.status, { 'content-type': 'application/json' }).end(JSON.stringify(reply.body));
    });
  });
  await once(server.listen(0, '127.0.0.1'), 'listening');
  sms = new MuthofunDriver({ apiKey: 'KEY', apiUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/send-sms` });
});
afterAll(() => server.close());
beforeEach(() => { seen = []; });
const ok = (receiver: string, status = 'Pending') => ({ status: 200, body: { code: 200, data: [{ receiver, status }] } });

it('sends a national number with the token, and accepts a Pending or Delivered row for that number', async () => {
  reply = ok('8801712345678');
  await sms.send('+8801712345678', 'Your code is 123456');
  expect(seen).toEqual([{ auth: 'Token KEY', body: { receiver: '01712345678', message: 'Your code is 123456', remove_duplicate: true } }]);
  reply = ok('01712345678', 'Delivered');
  await expect(sms.send('01712345678', 'hi')).resolves.toBeUndefined();
});

it('refuses HTTP errors, other numbers, failed rows and unexpected replies without echoing the message', async () => {
  for (const r of [
    { status: 401, body: { code: 401 } },
    ok('01800000000'),
    ok('01712345678', 'Failed'),
    { status: 200, body: { code: '200', data: [{ receiver: '01712345678', status: 'Pending' }] } },
    { status: 200, body: 'queued' },
  ]) {
    reply = r;
    const err = await sms.send('01712345678', 'Your code is 654321').catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).not.toContain('654321');
  }
});

it('sends the sender id only when one is set', async () => {
  const port = (server.address() as AddressInfo).port;
  reply = ok('01712345678');
  await new MuthofunDriver({ apiKey: 'KEY', apiUrl: `http://127.0.0.1:${port}/`, senderId: 'Roopelle' }).send('01712345678', 'hi');
  expect(seen[0]!.body.sender_id).toBe('Roopelle');
});
