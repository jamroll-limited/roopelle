import { Controller, Get, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { AppGuard } from './common/auth.js';
import { InfraModule } from './infra/infra.module.js';
import { PrismaService } from './infra/prisma.service.js';
import { RedisService } from './infra/redis.service.js';
import { AdminCatalogController } from './modules/admin/admin-catalog.controller.js';
import { AdminInsightsController } from './modules/admin/admin-insights.controller.js';
import { AdminStoreController } from './modules/admin/admin-store.controller.js';
import { SuppliersController } from './modules/admin/suppliers.controller.js';
import { ProductsService } from './modules/admin/products.service.js';
import { AuthController } from './modules/auth/auth.controller.js';
import { AuthService } from './modules/auth/auth.service.js';
import { OtpService } from './modules/auth/otp.service.js';
import { SmsLogController } from './modules/admin/sms-log.controller.js';
import { SmsCampaignsController } from './modules/sms/campaigns.controller.js';
import { SmsCampaignsService } from './modules/sms/campaigns.service.js';
import { CartController } from './modules/cart/cart.controller.js';
import { CartService } from './modules/cart/cart.service.js';
import { WishlistService } from './modules/cart/wishlist.service.js';
import { AggregateService } from './modules/catalog/aggregate.service.js';
import { CatalogController } from './modules/catalog/catalog.controller.js';
import { CatalogService } from './modules/catalog/catalog.service.js';
import { InventoryExportService } from './modules/demand/inventory-export.service.js';
import { PriceRequestsController } from './modules/demand/price-requests.controller.js';
import { PriceRequestsService } from './modules/demand/price-requests.service.js';
import { ContentController, MediaController } from './modules/content/content.controller.js';
import { BannersController } from './modules/content/banners.controller.js';
import { BannersService } from './modules/content/banners.service.js';
import { ContentService } from './modules/content/content.service.js';
import { ImportsController } from './modules/imports/imports.controller.js';
import { ImportsService } from './modules/imports/imports.service.js';
import { MigrationImagesService } from './modules/imports/migration-images.service.js';
import { RedirectsController } from './modules/redirects/redirects.controller.js';
import { RedirectsService } from './modules/redirects/redirects.service.js';
import { DeliveryManController } from './modules/delivery/delivery-man.controller.js';
import { HandoversController } from './modules/delivery/handovers.controller.js';
import { HandoversService } from './modules/delivery/handovers.service.js';
import { PartnersController } from './modules/delivery/partners.controller.js';
import { CustomersController } from './modules/customers/customers.controller.js';
import { CustomersService } from './modules/customers/customers.service.js';
import { LocationsController } from './modules/locations/locations.controller.js';
import { OrdersController } from './modules/orders/orders.controller.js';
import { OrdersService } from './modules/orders/orders.service.js';
import { PackingController } from './modules/orders/packing.controller.js';
import { PackingService } from './modules/orders/packing.service.js';
import { OrderSmsService } from './modules/orders/order-sms.service.js';
import { ReturnsController } from './modules/returns/returns.controller.js';
import { ReturnsService } from './modules/returns/returns.service.js';
import { UnfitService } from './modules/returns/unfit.service.js';
import { AdjustmentsController } from './modules/stock/adjustments.controller.js';
import { AdjustmentsService } from './modules/stock/adjustments.service.js';
import { StockService } from './modules/stock/stock.service.js';
import { PurchasesController } from './modules/purchases/purchases.controller.js';
import { PurchasesService } from './modules/purchases/purchases.service.js';
import { ReportsController } from './modules/reports/reports.controller.js';
import { CancellationsController } from './modules/reports/cancellations.controller.js';
import { ReportsService } from './modules/reports/reports.service.js';
import { SupplierPaymentsController } from './modules/purchases/supplier-payments.controller.js';
import { SupplierPaymentsService } from './modules/purchases/supplier-payments.service.js';
import { PurchaseSheetController } from './modules/purchases/purchase-sheet.controller.js';
import { PurchaseSheetService } from './modules/purchases/purchase-sheet.service.js';
import { DropController } from './modules/drop/drop.controller.js';
import { DropService } from './modules/drop/drop.service.js';
import { IncompleteOrdersController } from './modules/drop/incomplete-orders.controller.js';
import { IncompleteOrdersService } from './modules/drop/incomplete-orders.service.js';
import { PathaoController } from './modules/pathao/pathao.controller.js';
import { PathaoWebhookController } from './modules/pathao/webhook.controller.js';
import { PathaoService } from './modules/pathao/pathao.service.js';
import { PathaoPayoutController } from './modules/pathao/pathao-payout.controller.js';
import { PathaoPayoutService } from './modules/pathao/pathao-payout.service.js';
import { pathaoAdapterProvider } from './modules/pathao/pathao.providers.js';
import { MissingGoodsService } from './modules/delivery/missing-goods.service.js';
import { PartnerLedgerController } from './modules/delivery/partner-ledger.controller.js';
import { PartnerLedgerService } from './modules/delivery/partner-ledger.service.js';
import { AdvancesController } from './modules/orders/advances.controller.js';
import { AdvancesService } from './modules/orders/advances.service.js';
import { OutcomesService } from './modules/delivery/outcomes.service.js';
import { ExpensesController } from './modules/expenses/expenses.controller.js';
import { ExpensesService } from './modules/expenses/expenses.service.js';
import { NetProfitService } from './modules/expenses/net-profit.service.js';
import { AccountsController } from './modules/accounts/accounts.controller.js';
import { AccountsService } from './modules/accounts/accounts.service.js';
import { UnplacedService } from './modules/accounts/unplaced.service.js';
import { AccountsOverviewService } from './modules/accounts/overview.service.js';
import { DashboardController } from './modules/dashboard/dashboard.controller.js';
import { DashboardService } from './modules/dashboard/dashboard.service.js';
import { CutoffController } from './modules/cutoff/cutoff.controller.js';
import { CutoffService } from './modules/cutoff/cutoff.service.js';
import { TargetsController } from './modules/targets/targets.controller.js';
import { TargetsService } from './modules/targets/targets.service.js';
import { MarketingController } from './modules/marketing/marketing.controller.js';
import { MarketingService } from './modules/marketing/marketing.service.js';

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
  controllers: [HealthController, AuthController, CatalogController, CartController, OrdersController, ContentController, BannersController, MediaController, LocationsController, ImportsController, AdminCatalogController, AdminInsightsController, CustomersController, AdminStoreController, SmsLogController, SmsCampaignsController, SuppliersController, PartnersController, DeliveryManController, PartnerLedgerController, HandoversController, AdjustmentsController, PurchasesController, PurchaseSheetController, SupplierPaymentsController, PackingController, DropController, IncompleteOrdersController, RedirectsController, PathaoController, PathaoPayoutController, PathaoWebhookController, ReturnsController, ExpensesController, AdvancesController, ReportsController, CancellationsController, DashboardController, TargetsController, AccountsController, CutoffController, MarketingController, PriceRequestsController],
  providers: [CutoffService, MarketingService, AuthService, OtpService, CustomersService, CatalogService, AggregateService, CartService, WishlistService, StockService, AdjustmentsService, PurchasesService, PurchaseSheetService, SupplierPaymentsService, OrdersService, PackingService, HandoversService, OutcomesService, MissingGoodsService, PartnerLedgerService, AdvancesService, ReturnsService, UnfitService, DropService, IncompleteOrdersService, OrderSmsService, PathaoService, PathaoPayoutService, pathaoAdapterProvider, ContentService, BannersService, ProductsService, ImportsService, MigrationImagesService, SmsCampaignsService, RedirectsService, ExpensesService, NetProfitService, ReportsService, DashboardService, TargetsService, AccountsService, AccountsOverviewService, UnplacedService, PriceRequestsService, InventoryExportService, { provide: APP_GUARD, useClass: AppGuard }],
})
export class AppModule {}
