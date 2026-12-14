import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { fromMinor, type CartDTO } from '@roopelle/shared';
import type { Response } from 'express';
import { CART_COOKIE, cookieOptions, hashToken, newToken, type AppRequest } from '../../common/auth.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { PrismaService, type Tx } from '../../infra/prisma.service.js';
import { availableQuantity, currentPrice } from '../catalog/pricing.js';
import { evaluateCoupon, type CouponResult } from './coupon.js';
import { activeDiscount, type DiscountResult } from './discount.js';
import { delivery, packagingOptions, type Charge, type DeliveryZone, type Packaging } from './shipping.js';

const GUEST_DAYS = 30;
export const cartInclude = {
  items: {
    orderBy: { createdAt: 'asc' },
    include: { variant: { include: { inventory: true, image: true, attributes: { include: { attribute: true, value: true } }, product: { include: { images: { orderBy: { position: 'asc' }, take: 1 }, categories: { include: { category: true } } } } } } },
  },
} satisfies Prisma.CartInclude;
export type CartRow = Prisma.CartGetPayload<{ include: typeof cartInclude }>;

export interface Quote {
  lines: { item: CartRow['items'][number]; unit: number; regular: number; line: number; max: number; issue: string | null; onSale: boolean }[];
  subtotal: number; discount: number; shipping: number | null; total: number; coupon: CouponResult | null;
  /** The automatic Discount, and the coupon's share after it (the coupon never takes more than the items total leaves). `discount` is the sum of both. */
  auto: DiscountResult | null; couponMinor: number;
  charge: Charge | null; zones: DeliveryZone[]; packagings: Packaging[]; packaging: Packaging | null; issues: string[];
}

@Injectable()
export class CartService {
  constructor(private readonly db: PrismaService) {}

  async find(req: AppRequest): Promise<CartRow | null> {
    if (req.user) return this.db.cart.findUnique({ where: { userId: req.user.id }, include: cartInclude });
    const token = (req.cookies as Record<string, string>)[CART_COOKIE];
    return token ? this.db.cart.findUnique({ where: { guestTokenHash: hashToken(token) }, include: cartInclude }) : null;
  }
  private async findOrCreate(req: AppRequest, res: Response): Promise<{ id: string }> {
    if (req.user) return this.db.cart.upsert({ where: { userId: req.user.id }, update: {}, create: { userId: req.user.id } });
    const existing = await this.find(req);
    if (existing) return existing;
    const token = newToken(); // never adopt a client-supplied token (session fixation)
    res.cookie(CART_COOKIE, token, cookieOptions(GUEST_DAYS));
    return this.db.cart.create({ data: { guestTokenHash: hashToken(token), expiresAt: new Date(Date.now() + GUEST_DAYS * 86_400_000) } });
  }

  /** All totals are computed here, from database prices only. */
  async quote(cart: CartRow, who: { userId?: string; email?: string | null; phone?: string }, db: Tx = this.db): Promise<Quote> {
    const cats = await db.category.findMany({ select: { id: true, parentId: true } });
    const parent = new Map(cats.map((c) => [c.id, c.parentId]));
    const ancestors = (id: string) => { const out: string[] = []; for (let p = parent.get(id); p; p = parent.get(p)) out.push(p); return out; };
    const lines = cart.items.map((item) => {
      const v = item.variant; const p = v.product;
      const pr = currentPrice(v); const max = availableQuantity(v.inventory);
      const visible = p.status === 'ACTIVE' && !p.deletedAt && v.isActive;
      const issue = !visible ? 'No longer available' : max === 0 ? 'Out of stock' : item.quantity > max ? `Only ${max} left` : null;
      return { item, unit: pr.price, regular: pr.regular, line: visible && max > 0 ? pr.price * item.quantity : 0, max: visible ? max : 0, issue, onSale: pr.onSale };
    });
    const subtotal = lines.reduce((s, l) => s + l.line, 0);
    const coupon = cart.couponCode && lines.length
      ? await evaluateCoupon(db, cart.couponCode, lines.map((l) => ({ productId: l.item.variant.productId, lineMinor: l.line, onSale: l.onSale, categoryPaths: l.item.variant.product.categories.map((c) => ({ id: c.categoryId, ancestorIds: ancestors(c.categoryId) })) })), who)
      : null;
    const auto = lines.length ? await activeDiscount(db, subtotal) : null;
    const couponMinor = coupon?.ok ? Math.min(coupon.discountMinor, subtotal - (auto?.amountMinor ?? 0)) : 0;
    const discount = (auto?.amountMinor ?? 0) + couponMinor;
    const { charge, zones } = lines.length ? await delivery(db, { district: cart.district, policeStationId: cart.policeStationId }, subtotal - discount, coupon?.ok === true && coupon.freeShipping) : { charge: null, zones: [] };
    const packagings = lines.length ? await packagingOptions(db, subtotal - discount) : [];
    const packaging = packagings.find((p) => p.id === cart.packagingOptionId) ?? packagings[0] ?? null;
    const shipping = charge?.costMinor ?? null;
    return { lines, subtotal, discount, shipping, total: subtotal - discount + (shipping ?? 0) + (packaging?.costMinor ?? 0), coupon, auto, couponMinor, charge, zones, packagings, packaging, issues: lines.filter((l) => l.issue).map((l) => `${l.item.variant.product.name}: ${l.issue}`) };
  }

  async dto(cart: CartRow | null, who: { userId?: string }): Promise<CartDTO> {
    if (!cart) return { id: '', items: [], itemCount: 0, subtotal: '0.00', discountTotal: '0.00', shippingTotal: null, grandTotal: '0.00', coupon: null, discount: null, couponError: null, delivery: null, deliveryZones: [], packagingOptions: [], selectedPackagingId: null, packagingTotal: '0.00', district: null, policeStationId: null, freeShippingThreshold: null, issues: [] };
    const q = await this.quote(cart, who);
    return {
      id: cart.id,
      items: q.lines.map(({ item, unit, regular, line, max, issue }) => {
        const v = item.variant; const image = v.image ?? v.product.images[0];
        return {
          id: item.id, variantId: v.id, productId: v.productId, slug: v.product.slug, name: v.product.name, variantName: v.name, sku: v.sku,
          attributes: Object.fromEntries(v.attributes.map((a) => [a.attribute.name, a.value.value])),
          image: image ? { id: image.id, url: image.url, alt: image.alt, width: image.width, height: image.height } : null,
          unitPrice: fromMinor(unit), regularPrice: fromMinor(regular), quantity: item.quantity, lineTotal: fromMinor(line), maxPurchasable: max, available: !issue, issue,
        };
      }),
      itemCount: cart.items.reduce((s, i) => s + i.quantity, 0), subtotal: fromMinor(q.subtotal), discountTotal: fromMinor(q.discount),
      shippingTotal: q.shipping === null ? null : fromMinor(q.shipping), grandTotal: fromMinor(q.total),
      coupon: q.coupon?.ok ? { code: q.coupon.code, description: q.coupon.description, discount: fromMinor(q.couponMinor), freeShipping: q.coupon.freeShipping } : null,
      discount: q.auto ? { name: q.auto.name, amount: fromMinor(q.auto.amountMinor) } : null,
      couponError: q.coupon && !q.coupon.ok ? q.coupon.error : null,
      delivery: q.charge && { zone: q.charge.zoneName, estimatedDays: q.charge.estimatedDays, codAllowed: q.charge.codAllowed, isFree: q.charge.costMinor === 0, source: q.charge.source },
      deliveryZones: q.zones.map((z) => ({ id: z.id, name: z.name, cost: fromMinor(z.costMinor), isFree: z.costMinor === 0, isSelected: z.isSelected })),
      packagingOptions: q.packagings.map((p) => ({ id: p.id, name: p.name, imageUrl: p.imageUrl, cost: fromMinor(p.costMinor), price: fromMinor(p.priceMinor), freeOverAmount: p.freeOverMinor === null ? null : fromMinor(p.freeOverMinor), features: p.features })),
      selectedPackagingId: q.packaging?.id ?? null, packagingTotal: fromMinor(q.packaging?.costMinor ?? 0),
      district: cart.district, policeStationId: cart.policeStationId,
      freeShippingThreshold: q.charge?.freeOverMinor ? fromMinor(q.charge.freeOverMinor) : null, issues: q.issues,
    };
  }
  private async result(cartId: string, req: AppRequest) {
    const cart = await this.db.cart.findUniqueOrThrow({ where: { id: cartId }, include: cartInclude });
    return this.dto(cart, { userId: req.user?.id });
  }

  async add(req: AppRequest, res: Response, variantId: string, quantity: number) {
    const v = await this.db.productVariant.findFirst({ where: { id: variantId, isActive: true, product: { status: 'ACTIVE', deletedAt: null } }, include: { inventory: true } });
    if (!v) throw new NotFoundException('This product is not available');
    const max = availableQuantity(v.inventory);
    const cart = await this.findOrCreate(req, res);
    const existing = await this.db.cartItem.findUnique({ where: { cartId_variantId: { cartId: cart.id, variantId } } });
    const next = (existing?.quantity ?? 0) + quantity;
    if (max === 0) throw new BadRequestException('This product is out of stock');
    if (next > max) throw new BadRequestException(`Only ${max} available`);
    await this.db.cartItem.upsert({ where: { cartId_variantId: { cartId: cart.id, variantId } }, create: { cartId: cart.id, variantId, quantity }, update: { quantity: next } });
    return this.result(cart.id, req);
  }

  async update(req: AppRequest, itemId: string, quantity: number) {
    const cart = await this.find(req);
    const item = cart?.items.find((i) => i.id === itemId); // ownership check
    if (!cart || !item) throw new NotFoundException('Cart item not found');
    if (quantity === 0) await this.db.cartItem.delete({ where: { id: itemId } });
    else {
      const max = availableQuantity(item.variant.inventory);
      if (quantity > max) throw new BadRequestException(max ? `Only ${max} available` : 'This product is out of stock');
      await this.db.cartItem.update({ where: { id: itemId }, data: { quantity } });
    }
    return this.result(cart.id, req);
  }

  async setCoupon(req: AppRequest, code: string | null) {
    const cart = await this.find(req);
    if (!cart) throw new BadRequestException('Your cart is empty');
    if (code) {
      const q = await this.quote({ ...cart, couponCode: code }, { userId: req.user?.id });
      if (!q.coupon) throw new BadRequestException('Your cart is empty');
      if (!q.coupon.ok) throw new BadRequestException(q.coupon.error);
    }
    await this.db.cart.update({ where: { id: cart.id }, data: { couponCode: code } });
    return this.result(cart.id, req);
  }
  /** A Police station decides the Zone and fixes the district; a district alone clears the station and is priced by its stations' shared Zone or the fallback. */
  async setShipping(req: AppRequest, d: { district?: string; policeStationId?: string; packagingOptionId?: string }) {
    const cart = await this.find(req);
    if (!cart) throw new BadRequestException('Your cart is empty');
    if (d.packagingOptionId && !(await this.db.packagingOption.count({ where: { id: d.packagingOptionId, isActive: true } }))) throw new BadRequestException('This packaging is not available');
    let where: { district: string; policeStationId: string | null } | undefined;
    if (d.policeStationId) {
      const station = await this.db.policeStation.findFirst({ where: { id: d.policeStationId, isActive: true }, select: { id: true, district: { select: { name: true } } } });
      if (!station) throw new BadRequestException('This Police station is not available');
      where = { district: station.district.name, policeStationId: station.id };
    } else if (d.district !== undefined) where = { district: d.district, policeStationId: null };
    await this.db.cart.update({ where: { id: cart.id }, data: { ...where, ...(d.packagingOptionId ? { packagingOptionId: d.packagingOptionId } : {}) } });
    return this.result(cart.id, req);
  }

  /** Quantities are summed and capped at stock. The guest cart is deleted first, so a replay merges nothing. */
  async merge(guestToken: string, userId: string) {
    await this.db.$transaction(async (tx) => {
      const guest = await tx.cart.findUnique({ where: { guestTokenHash: hashToken(guestToken) }, include: cartInclude });
      if (!guest) return;
      const del = await tx.cart.deleteMany({ where: { id: guest.id } });
      if (!del.count) return;
      const cart = await tx.cart.upsert({ where: { userId }, update: {}, create: { userId } });
      if (!cart.couponCode && guest.couponCode) await tx.cart.update({ where: { id: cart.id }, data: { couponCode: guest.couponCode } });
      for (const i of guest.items) {
        const existing = await tx.cartItem.findUnique({ where: { cartId_variantId: { cartId: cart.id, variantId: i.variantId } } });
        const quantity = Math.max(1, Math.min((existing?.quantity ?? 0) + i.quantity, availableQuantity(i.variant.inventory)));
        await tx.cartItem.upsert({ where: { cartId_variantId: { cartId: cart.id, variantId: i.variantId } }, create: { cartId: cart.id, variantId: i.variantId, quantity }, update: { quantity } });
      }
    });
  }
}
