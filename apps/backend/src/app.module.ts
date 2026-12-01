import { Controller, Get, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { AppGuard } from './common/auth.js';
import { InfraModule } from './infra/infra.module.js';
import { PrismaService } from './infra/prisma.service.js';
import { RedisService } from './infra/redis.service.js';
import { AdminCatalogController } from './modules/admin/admin-catalog.controller.js';
import { AdminInsightsController } from './modules/admin/admin-insights.controller.js';
import { AdminStoreController } from './modules/admin/admin-store.controller.js';
import { ProductsService } from './modules/admin/products.service.js';
import { AuthController } from './modules/auth/auth.controller.js';
import { AuthService } from './modules/auth/auth.service.js';
import { CartController } from './modules/cart/cart.controller.js';
import { CartService } from './modules/cart/cart.service.js';
import { WishlistService } from './modules/cart/wishlist.service.js';
import { AggregateService } from './modules/catalog/aggregate.service.js';
import { CatalogController } from './modules/catalog/catalog.controller.js';
import { CatalogService } from './modules/catalog/catalog.service.js';
import { ContentController, MediaController } from './modules/content/content.controller.js';
import { ContentService } from './modules/content/content.service.js';
import { ImportsController } from './modules/imports/imports.controller.js';
import { ImportsService } from './modules/imports/imports.service.js';
import { MigrationImagesService } from './modules/imports/migration-images.service.js';
import { OrdersController } from './modules/orders/orders.controller.js';
import { OrdersService } from './modules/orders/orders.service.js';

@Controller('health')
class HealthController {
  constructor(private readonly db: PrismaService, private readonly redis: RedisService) {}
  @Get() async check() {
    const db = await this.db.$queryRaw`SELECT 1`.then(() => 'up', () => 'down');
    const redis = await this.redis.client.ping().then(() => 'up', () => 'down');
    return { status: db === 'up' ? 'ok' : 'error', db, redis };
  }
}

@Module({
  imports: [InfraModule],
  controllers: [HealthController, AuthController, CatalogController, CartController, OrdersController, ContentController, MediaController, ImportsController, AdminCatalogController, AdminInsightsController, AdminStoreController],
  providers: [AuthService, CatalogService, AggregateService, CartService, WishlistService, OrdersService, ContentService, ProductsService, ImportsService, MigrationImagesService, { provide: APP_GUARD, useClass: AppGuard }],
})
export class AppModule {}
