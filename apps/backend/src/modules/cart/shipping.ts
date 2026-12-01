import { toMinor } from '@roopelle/shared';
import type { Tx } from '../../infra/prisma.service.js';

export interface DeliveryZone { id: string; name: string; costMinor: number; isSelected: boolean }
export interface ShippingOption { id: string; name: string; costMinor: number; estimatedDays: string | null; codAllowed: boolean; freeOverMinor: number | null }

/** Zone lookup: explicit district match first, then the fallback zone. Without a district no zone is selected. */
export async function delivery(db: Tx, district: string | null, subtotalMinor: number, freeShipping = false): Promise<{ options: ShippingOption[]; zones: DeliveryZone[] }> {
  const zones = await db.shippingZone.findMany({ where: { isActive: true }, orderBy: { sortOrder: 'asc' }, include: { methods: { where: { isActive: true }, orderBy: { sortOrder: 'asc' } } } });
  const d = district?.trim().toLowerCase();
  const zone = d ? (zones.find((z) => z.districts.some((x) => x.toLowerCase() === d)) ?? zones.find((z) => z.isFallback)) : undefined;
  const methods = (z: (typeof zones)[number]): ShippingOption[] => z.methods
    .filter((m) => !m.minOrderAmount || subtotalMinor >= toMinor(m.minOrderAmount))
    .map((m) => {
      const freeOver = m.freeOverAmount ? toMinor(m.freeOverAmount) : null;
      const free = freeShipping || (freeOver !== null && subtotalMinor >= freeOver);
      return { id: m.id, name: m.name, costMinor: free ? 0 : toMinor(m.cost), estimatedDays: m.estimatedDays, codAllowed: m.codAllowed, freeOverMinor: freeOver };
    });
  return { options: zone ? methods(zone) : [], zones: zones.map((z) => ({ z, m: methods(z) })).filter(({ m }) => m.length).map(({ z, m }) => ({ id: z.id, name: z.name, costMinor: Math.min(...m.map((x) => x.costMinor)), isSelected: z === zone })) };
}

export interface Packaging { id: string; name: string; imageUrl: string | null; priceMinor: number; costMinor: number; freeOverMinor: number | null; features: string[] }
export async function packagingOptions(db: Tx, subtotalMinor: number): Promise<Packaging[]> {
  const rows = await db.packagingOption.findMany({ where: { isActive: true }, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] });
  return rows.map((p) => {
    const priceMinor = toMinor(p.price); const freeOverMinor = p.freeOverAmount ? toMinor(p.freeOverAmount) : null;
    return { id: p.id, name: p.name, imageUrl: p.imageUrl, priceMinor, costMinor: freeOverMinor !== null && subtotalMinor >= freeOverMinor ? 0 : priceMinor, freeOverMinor, features: p.features };
  });
}
