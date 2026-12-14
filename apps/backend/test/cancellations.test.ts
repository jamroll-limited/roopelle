import { afterAll, expect, it } from 'vitest';
import { boot, uniq } from './helpers.js';

const t = await boot();
const admin = await t.admin();
afterAll(async () => { await t.app.close(); });

it('counts only Cancelled in the Dhaka day, including payment, customer and unknown history, and exports the same orders', async () => {
  const url = '/admin/reports/cancellations'; const range = '?from=2003-01-02&to=2003-01-02';
  const start = new Date('2003-01-01T18:00Z'); const end = new Date('2003-01-02T18:00Z');
  const staff = await t.db.user.findUniqueOrThrow({ where: { email: 'admin@test.local' } });
  const customer = await t.db.user.create({ data: { name: uniq('Customer') } });
  const make = (date: Date, note?: string, actorId?: string, status: 'CANCELLED' | 'REJECTED' = 'CANCELLED') => t.db.order.create({ data: {
    status, cancelledAt: date, paymentMethod: 'sslcommerz', phone: '01700000000', subtotal: '12.25', grandTotal: '12.25', userId: customer.id,
    statusHistory: note ? { create: { toStatus: status, note, actorId, createdAt: date } } : undefined,
  } });
  const a = await make(start, '=refund: no stock', staff.id);
  await make(start, 'Cancelled by customer', customer.id);
  await make(start, 'Payment window expired');
  await make(new Date(end.getTime() - 1));
  const rejected = await make(start, 'Duplicate', staff.id, 'REJECTED');
  const next = await make(end);
  try {
    const { body } = await admin.get(url + range).expect(200);
    expect(body.total).toBe('49.00');
    expect(body.groups).toHaveLength(4);
    expect(body.rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: a.id, source: 'Staff', who: staff.name, reason: '=refund: no stock' }),
      expect.objectContaining({ source: 'Customer', who: customer.name }),
      expect.objectContaining({ source: 'Automatic payment', who: 'System' }),
      expect.objectContaining({ source: 'Unknown', who: 'Unknown', reason: 'Unknown' }),
    ]));
    const { text } = await admin.get(`${url}/export.csv${range}`).expect(200);
    expect(text).toContain(`RP-${a.number},Staff,${staff.name},'=refund: no stock,12.25`);
    expect(text).not.toContain(`RP-${next.number}`);
    expect(text).not.toContain(`RP-${rejected.number}`);
    await admin.get(`${url}?from=2003-01-03&to=2003-01-02`).expect(400);
  } finally {
    await t.db.order.deleteMany({ where: { userId: customer.id } });
    await t.db.user.delete({ where: { id: customer.id } });
  }
});
