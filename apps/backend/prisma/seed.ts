/** Idempotent baseline: roles, permissions, first Admin, locations, delivery Zones, homepage sections. No products. */
import 'dotenv/config';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PrismaPg } from '@prisma/adapter-pg';
import argon2 from 'argon2';
import { ALL_PERMISSIONS, DEFAULT_ROLES, passwordSchema } from '@roopelle/shared';
import { PrismaClient, type Prisma } from '../src/generated/prisma/client.js';

const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL, options: '-c timezone=UTC' }) });

type LocationsFile = { divisions: { id: string; name: string; bn_name: string; districts: { id: string; name: string; bn_name: string; police_stations: { id: string; name: string; bn_name?: string; kind: 'upazila' | 'metro_thana'; unit?: string }[] }[] }[] };

/** Divisions, Districts and Police stations from prisma/data/bd-locations.json. Rows are matched by code, so re-running only adds what is missing and never touches Admin edits. */
async function seedLocations() {
  const file: LocationsFile = JSON.parse(readFileSync(fileURLToPath(new URL('./data/bd-locations.json', import.meta.url)), 'utf8'));
  await db.division.createMany({ data: file.divisions.map((d) => ({ code: d.id, name: d.name, bnName: d.bn_name })), skipDuplicates: true });
  const divisions = new Map((await db.division.findMany()).map((d) => [d.code, d.id]));
  const districtRows = file.divisions.flatMap((d) => d.districts.map((x) => ({ code: x.id, divisionId: divisions.get(d.id)!, name: x.name, bnName: x.bn_name })));
  await db.district.createMany({ data: districtRows, skipDuplicates: true });
  const districts = new Map((await db.district.findMany()).map((d) => [d.code, d.id]));
  const stations = file.divisions.flatMap((d) => d.districts.flatMap((x) => x.police_stations.map((p) => ({ code: p.id, districtId: districts.get(x.id)!, name: p.name, bnName: p.bn_name ?? null, kind: p.kind === 'metro_thana' ? ('METRO_THANA' as const) : ('UPAZILA' as const), unit: p.unit ?? null }))));
  await db.policeStation.createMany({ data: stations, skipDuplicates: true });
}

export async function seed() {
  for (const key of ALL_PERMISSIONS) await db.permission.upsert({ where: { key }, create: { key }, update: {} });
  const perms = new Map((await db.permission.findMany()).map((p) => [p.key, p.id]));
  for (const [name, r] of Object.entries(DEFAULT_ROLES)) {
    const role = await db.role.upsert({ where: { name }, create: { name, description: r.description, isSystem: true }, update: { description: r.description } });
    await db.rolePermission.deleteMany({ where: { roleId: role.id } });
    await db.rolePermission.createMany({ data: r.permissions.map((k) => ({ roleId: role.id, permissionId: perms.get(k)! })) });
  }
  const email = process.env.SEED_ADMIN_EMAIL?.toLowerCase(); const password = process.env.SEED_ADMIN_PASSWORD;
  if (email && password && !(await db.user.findUnique({ where: { email } }))) {
    passwordSchema.parse(password);
    const role = await db.role.findUniqueOrThrow({ where: { name: 'ADMIN' } });
    await db.user.create({ data: { email, name: 'Admin', isStaff: true, emailVerifiedAt: new Date(), passwordHash: await argon2.hash(password, { type: argon2.argon2id }), roles: { create: { roleId: role.id } } } });
  }
  await seedLocations();
  if (!(await db.zone.count())) {
    const inside = await db.zone.create({ data: { name: 'Inside Dhaka', charge: '70', freeOverAmount: '2000', estimatedDays: '1–2 business days' } });
    await db.zone.create({ data: { name: 'Outside Dhaka', charge: '130', freeOverAmount: '2000', estimatedDays: '2–5 business days', isFallback: true } });
    await db.policeStation.updateMany({ where: { district: { name: 'Dhaka' } }, data: { zoneId: inside.id } });
  }
  if (!(await db.packagingOption.count())) {
    await db.packagingOption.createMany({ data: [{ name: 'Regular Shopping Bag', price: '0', freeOverAmount: '1000', features: ['Branded premium bag', 'Extra protection', 'Great for daily orders'], sortOrder: 0 }, { name: 'Gift-Ready Box', price: '100', freeOverAmount: '5000', features: ['Elegant gift box', 'Great for occasions', 'Makes it extra special'], sortOrder: 1 }] });
  }
  await seedOpeningStockSupplier();
  await seedPathaoPartner();
  const cats: [string, string][] = [['Skincare', 'skincare'], ['Body', 'body'], ['Makeup', 'makeup'], ['Hair', 'hair'], ['Sunscreen', 'sunscreen']];
  for (const [i, [name, slug]] of cats.entries()) await db.category.upsert({ where: { path: slug }, create: { name, slug, path: slug, sortOrder: i, showInMenu: true }, update: {} });
  const settings: Record<string, Prisma.InputJsonValue> = { 'store.name': 'Roopelle', 'store.announcement': 'Free shipping on orders over ৳2,000', 'store.phone': '', 'store.email': '', 'store.address': '', 'store.company': '', 'store.licence': '', 'store.returnWindow': 'Within 45 days of purchase', 'store.returnRules': 'Contact us within 3 days for damaged, defective, expired, or incorrect products.\nItems must generally be unused and unopened and in original packaging.\nPhoto/video evidence may be required.\nOpened or used cosmetics, skincare, perfumes, and personal-preference returns are not accepted.', 'store.currency': 'BDT', 'store.social': {} };
  settings['adjustment.reasons'] = ['Damaged', 'Expired', 'Lost', 'Sample or gift', 'Count correction'];
  settings['expense.categories'] = ['Rent', 'Salary', 'Ads', 'Packaging', 'Fuel', 'Utility', 'Other'];
  settings['order.rejectReasons'] = ['Customer unreachable', 'Customer asked to cancel', 'Fake or duplicate order', 'Out of stock', 'Delivery not possible to this address'];
  settings['drop.callOutcomes'] = ['Will order', 'Not interested', 'No answer', 'Phone off', 'Wrong number', 'Call back later'];
  settings['order.cancelReasons'] = ['Customer asked to cancel', 'Customer unreachable', 'Out of stock', 'Item damaged or expired', 'Delivery not possible to this address', 'Duplicate order'];
  settings['returns.late'] = false;
  settings['returns.reasons'] = ['Customer refused at the door', 'Customer not reachable', 'Wrong or damaged product', 'Ordered by mistake', 'Delivery took too long', 'Other'];
  for (const [key, value] of Object.entries(settings)) await db.setting.upsert({ where: { key }, create: { key, value }, update: {} });
  if (!(await db.homepageSection.count())) {
    const s: Prisma.HomepageSectionCreateInput[] = [
      { key: 'hero', type: 'HERO', eyebrow: 'Authentic beauty', title: 'Skincare you can trust', subtitle: 'Original products from the brands you love, delivered across Bangladesh.', config: { ctaLabel: 'Shop now', ctaUrl: '/shop' } },
      { key: 'categories', type: 'CATEGORY_GRID', title: 'Shop by category' },
      { key: 'flash', type: 'PRODUCT_COLLECTION', eyebrow: 'Flash sales', title: 'Limited time deals', config: { source: 'on_sale', limit: 10, columns: 5, viewMoreUrl: '/shop?onSale=true' } },
      { key: 'popular', type: 'PRODUCT_COLLECTION', eyebrow: 'Most popular', title: 'Best selling products', config: { source: 'bestsellers', limit: 20, columns: 5, viewMoreUrl: '/shop?sort=popularity' } },
      { key: 'brands', type: 'BRAND_CAROUSEL', eyebrow: 'Brands', title: 'Top skincare brands' },
      { key: 'trending', type: 'PRODUCT_COLLECTION', eyebrow: 'Trending', title: 'Trending skincare picks', config: { source: 'trending', limit: 10, columns: 5 } },
      { key: 'request', type: 'PRODUCT_REQUEST', title: 'Can’t find what you’re looking for?', subtitle: 'Tell us the product and we’ll try to source it for you.' },
    ];
    await db.homepageSection.createMany({ data: s.map((x, position) => ({ ...x, position })) as Prisma.HomepageSectionCreateManyInput[] });
  }
}

/** The system Supplier that carries go-live stock; the migration creates it too, so this only covers a database seeded without it. */
async function seedOpeningStockSupplier() {
  await db.supplier.upsert({ where: { name: 'Opening stock' }, create: { id: 'supplier_opening_stock', name: 'Opening stock', isSystem: true }, update: {} });
}
/** The courier Delivery partner; the migration creates it too, so this only covers a database seeded without it. */
async function seedPathaoPartner() {
  await db.deliveryPartner.upsert({ where: { courierCode: 'PATHAO' }, create: { kind: 'COURIER', name: 'Pathao', courierCode: 'PATHAO' }, update: {} });
}
await seed();
await db.$disconnect();
