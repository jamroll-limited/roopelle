import type { CutoffOverrideMode, CutoffScope } from './cutoff';
import type { AccountCategory, AccountType, CustomDeliveryStatus, DASHBOARD_ALERT_DEFAULTS, DashboardAlertName, DashboardQueueName, MoneyMethod, OrderStatus, PartnerKind, PartnerSource, PurchaseActivityKind, PurchaseLineQaStatus, PurchaseStage, PurchaseStatus, RefundStatus, SHIPMENT_STATUSES } from './enums';
/** API response shapes shared by backend, storefront and admin. Money is always a 2-decimal string. */
export interface Paginated<T> {
  items: T[];
  total: number;
  page: number;
  perPage: number;
  totalPages: number;
}

export interface ImageDTO { id: string; url: string; alt: string | null; width: number | null; height: number | null }

export interface ProductCardDTO {
  id: string;
  slug: string;
  name: string;
  type: 'SIMPLE' | 'VARIABLE';
  brand: { name: string; slug: string } | null;
  price: string; // current lowest price
  regularPrice: string; // regular price for the variant with lowest current price
  maxPrice: string;
  onSale: boolean;
  discountPercent: number;
  inStock: boolean;
  image: ImageDTO | null;
  hoverImage: ImageDTO | null;
  defaultVariantId: string | null; // for 1-click add to cart on simple products
  ratingAvg: number;
  ratingCount: number;
  /** Showcase tiles only: first tag (or brand) and the short description as plain text. */
  kind?: string | null;
  tagline?: string | null;
}

export interface VariantDTO {
  id: string;
  sku: string | null;
  name: string | null;
  price: string;
  regularPrice: string;
  onSale: boolean;
  inStock: boolean;
  stockQuantity: number | null; // null when inventory not tracked
  maxPurchasable: number;
  imageId: string | null;
  attributes: Record<string, string>; // attribute slug → value slug
}

export interface ProductDetailDTO extends ProductCardDTO {
  sku: string | null;
  shortDescription: string | null;
  description: string | null;
  images: ImageDTO[];
  categories: { id: string; name: string; path: string }[];
  breadcrumbs: { name: string; href: string }[];
  variationAttributes: { slug: string; name: string; type: string; values: { slug: string; value: string; colorHex: string | null }[] }[];
  specs: { name: string; values: string[] }[];
  variants: VariantDTO[];
  tags: string[];
  soldLast30Days: number;
  /** Neighbours in the order the shop lists products. */
  previous: { slug: string; name: string } | null;
  next: { slug: string; name: string } | null;
  seoTitle: string | null;
  seoDescription: string | null;
  /** This product's own returns text; null means the store's settings apply. */
  returnWindow: string | null;
  returnRules: string | null;
  updatedAt: string;
}

export interface CartLineDTO {
  id: string;
  variantId: string;
  productId: string;
  slug: string;
  name: string;
  variantName: string | null;
  attributes: Record<string, string>;
  sku: string | null;
  image: ImageDTO | null;
  unitPrice: string;
  regularPrice: string;
  quantity: number;
  lineTotal: string;
  maxPurchasable: number;
  available: boolean;
  issue: string | null;
}

export interface CartDTO {
  id: string;
  items: CartLineDTO[];
  itemCount: number;
  subtotal: string;
  discountTotal: string;
  shippingTotal: string | null;
  grandTotal: string;
  coupon: { code: string; description: string | null; discount: string; freeShipping: boolean } | null;
  /** The automatic Discount the items total earned (stacks with the coupon); `discountTotal` is its amount plus the coupon's. */
  discount: { name: string; amount: string } | null;
  couponError: string | null;
  /** The Zone that prices this cart's delivery; null until a district or Police station is chosen. `source` says whether the station, its Zone or the fallback Zone set the charge. */
  delivery: { zone: string; estimatedDays: string | null; codAllowed: boolean; isFree: boolean; source: 'station' | 'zone' | 'fallback' } | null;
  /** Every Zone with its charge for this cart; the chosen district or Police station decides which one applies. */
  deliveryZones: { id: string; name: string; cost: string; isFree: boolean; isSelected: boolean }[];
  packagingOptions: { id: string; name: string; imageUrl: string | null; cost: string; price: string; freeOverAmount: string | null; features: string[] }[];
  selectedPackagingId: string | null;
  packagingTotal: string;
  district: string | null;
  policeStationId: string | null;
  freeShippingThreshold: string | null;
  issues: string[];
}

export interface SessionUserDTO {
  id: string;
  email: string | null;
  name: string;
  phone: string | null;
  isStaff: boolean;
  roles: string[];
  permissions: string[];
}

export interface EmployeeDTO {
  id: string; name: string; email: string | null; phone: string | null; joiningDate: string | null;
  status: 'ACTIVE' | 'DISABLED'; lastLoginAt: string | null; roles: { role: { name: string } }[];
}

export interface PaymentMethodDTO { id: string; label: string; description: string | null; available: boolean }

export interface DeliveryInfoDTO { name: string; cost: string; freeOver: string | null; estimatedDays: string | null; codAllowed: boolean }

/** Public location tree for the address pickers: Division > District > active Police stations. */
export interface LocationDivisionDTO { id: string; name: string; districts: { id: string; name: string; stations: { id: string; name: string }[] }[] }

/** A Delivery partner as the Admin lists it. An in-house partner shows its Employee; `zones` and `stations` count where it is the default or the override. */
export interface DeliveryPartnerDTO {
  id: string; kind: PartnerKind; name: string; phone: string | null; courierCode: string | null; isActive: boolean;
  employee: { id: string; name: string; email: string | null; status: string } | null;
  zones: number; stations: number; createdAt: string;
}
export interface PartnerRefDTO { id: string; name: string; kind: PartnerKind }
export interface AssignablePartnerOptionDTO extends PartnerRefDTO { phone: string | null }
export interface CustomDeliveryManDTO {
  partnerId: string | null;
  partner: PartnerRefDTO | null;
  name: string;
  phone: string | null;
  note: string | null;
  status: CustomDeliveryStatus | null;
  custom: boolean;
}
/** Who delivers to a Police station and which level of the Zone lookup said so. */
export interface StationPartnerDTO { partner: PartnerRefDTO; source: PartnerSource }
/** A page of a Delivery man's own records. `partner` is null for an Employee who holds the Role but is not set up as a Delivery partner yet. */
export interface DeliveryManPageDTO<T> extends Paginated<T> { partner: PartnerRefDTO | null }
/**
 * The Partner ledger: cash a Delivery partner owes Roopelle, oldest line first. Amounts are signed (plus = he owes more, minus = he owes less) and `balance`
 * on a line is the running total after it, so the last line's balance is the top-level `balance`. `reversed` marks a Cash receipt line that a later reversal cancelled.
 */
export type PartnerLedgerKind = 'CASH_COLLECTED' | 'DELIVERY_CHARGE' | 'COD_FEE' | 'PATHAO_PAYOUT' | 'MISSING_GOODS' | 'PAYMENT' | 'REVERSAL';
export interface PartnerLedgerLineDTO {
  id: string; date: string; kind: PartnerLedgerKind; note: string; amount: string; balance: string;
  orderId: string | null; orderNumber: string | null; paymentId: string | null; voucherNumber: string | null; reversed: boolean;
}
export interface DeliveryManLedgerDTO { partner: PartnerRefDTO | null; balance: string; lines: PartnerLedgerLineDTO[] }
/** An order a Delivery partner still owes on: `charged` is what the ledger put on it (cash collected, Missing goods), `paid` what Cash receipts allocated to it, `remaining` the difference. `ageDays` counts Bangladesh calendar days since its outcome. */
export interface PartnerUnpaidOrderDTO { orderId: string; orderNumber: string; outcomeAt: string; ageDays: number; charged: string; paid: string; remaining: string }
/** A Cash receipt (or its reversal row) as the voucher prints it. `orders` is what it paid off, `unallocated` what was left over as credit; `balanceAfter` is his balance right after it. */
export interface CashReceiptDTO {
  id: string; voucherNumber: string | null; partner: PartnerRefDTO & { phone: string | null }; amount: string; note: string | null; createdAt: string; createdByName: string | null;
  orders: { orderId: string; orderNumber: string; amount: string }[]; unallocated: string; balanceAfter: string;
  reversalOfId: string | null; reversalOfVoucher: string | null; reversedBy: { id: string; createdAt: string; note: string | null } | null;
  method: string; reference: string | null; receivedAt: string; account: { id: string; name: string } | null;
}
/** One row of the Cash receipts history; a reversal is its own row with a negative amount. */
export interface CashReceiptRowDTO {
  id: string; voucherNumber: string | null; partner: { id: string; name: string }; amount: string; method: string; reference: string | null; note: string | null; receivedAt: string; createdAt: string; createdBy: string | null;
  account: { id: string; name: string } | null; reversalOfId: string | null; reversalOfVoucher: string | null; reversed: boolean;
}
/** A Delivery partner in the Cash receipt picker, with what he holds now and how many unpaid orders that covers. */
export interface CashReceiptPartnerDTO { id: string; name: string; kind: PartnerKind; phone: string | null; balance: string; unpaidOrders: number }
/** The receivable report: per partner the unpaid orders oldest first. `owed` is the sum of the partner's unpaid orders, `credit` his unallocated cash, and `balance` = owed - credit = his ledger balance. */
/** `aging` is what is unpaid by age (AGING_BUCKETS); `overdue` when the oldest order is older than the Dashboard's cash alert (`overdueAfterDays`). */
export interface ReceivablePartnerDTO { aging: string[]; overdue: boolean; id: string; name: string; kind: PartnerKind; phone: string | null; owed: string; credit: string; balance: string; oldestDays: number; orders: PartnerUnpaidOrderDTO[] }
/** A Delivery partner's ledger for some days: the balance before them, the lines (each with the balance right after it, whatever is filtered) and the balance after them. */
export interface PartnerStatementDTO { partner: PartnerRefDTO; balance: string; opening: string; added: string; taken: string; closing: string; total: number; lines: PartnerLedgerLineDTO[] }
export interface ReceivableReportDTO { overdueAfterDays: number; overduePartners: number; aging: string[]; rows: ReceivablePartnerDTO[]; totals: { partners: number; orders: number; owed: string; credit: string; balance: string } }

/**
 * Pathao payouts (ticket 21). A payout file row is matched by Pathao's consignment ID: MATCHED posted now, ALREADY_POSTED was posted before (a webhook or an
 * earlier file) and the same, UNMATCHED could not be matched to a consignment or has bad numbers, DIFFERENCE differs from what was posted. Only MATCHED posts.
 */
export type PathaoPayoutRowStatus = 'MATCHED' | 'ALREADY_POSTED' | 'UNMATCHED' | 'DIFFERENCE';
export interface PathaoPayoutRowDTO {
  row: number; status: PathaoPayoutRowStatus; invoiceId: string; consignmentId: string; orderNumber: string | null;
  collected: string | null; deliveryCharge: string | null; codFee: string | null; payout: string | null; reason: string | null;
}
export interface PathaoPayoutResultDTO { matched: number; alreadyPosted: number; unmatched: number; differences: number; rows: PathaoPayoutRowDTO[]; /** What this upload put in the chosen wallet, one per invoice. */ deposits: { invoiceId: string; amount: string }[]; depositProblems: string[] }
/** A posted Pathao invoice. `waiting` is the part of `payout` not in any wallet yet. */
export interface PathaoInvoiceDTO { invoiceId: string; orders: number; collected: string; deliveryCharge: string; codFee: string; payout: string; postedAt: string; waiting: string; waitingOrders: number; deposits: { id: string; amount: string; at: string; account: { id: string; name: string } }[] }
export interface PathaoInvoiceLineDTO { orderId: string; orderNumber: string; consignmentId: string; source: 'WEBHOOK' | 'FILE'; collected: string; deliveryCharge: string; codFee: string; payout: string; postedAt: string; deposited: boolean }
/** Something in a payout that was not posted and needs a person. `source` says whether it came from a webhook or a file. */
export interface PathaoPayoutIssueDTO {
  id: string; code: string; source: 'WEBHOOK' | 'FILE'; invoiceId: string | null; consignmentId: string | null; orderNumber: string | null; reason: string; createdAt: string;
}
/** Unpaid after the configured delivery age. For partial delivery, collection is unknown until Pathao reports it or return intake confirms the kept sale. Expected requires both collection and fee. */
export interface PathaoUnpaidDTO {
  orderId: string; orderNumber: string; consignmentId: string; invoiceId: string | null; deliveredAt: string; ageDays: number; collected: string | null; fee: string | null; expected: string | null;
}

/** One order line of a Handed-over (or finished) order as the Delivery man and Store see it. `refused` is `quantity - keptQuantity` once an outcome is set, else 0; `missing` is what Store recorded as not brought back. */
export interface OutcomeLineDTO { itemId: string; name: string; variant: string | null; sku: string | null; unitPrice: string; quantity: number; keptQuantity: number | null; refused: number; missing: number }
/** An order in a Delivery man's list. `cashToCollect` is the order total to collect now; `outcome` is set once he reported (or a Manager corrected) it. */
export interface DeliveryOrderDTO {
  id: string; orderNumber: string; invoiceNumber: number | null; status: string; customerName: string; phone: string; address: string; policeStation: string | null;
  paymentStatus: string; cashToCollect: string; outcomeTotal: string | null; cashCollected: string | null; outcomeAt: string | null; lines: OutcomeLineDTO[];
}
/** The Missing goods rows of an order, and what is still expected back per line. */
export interface MissingGoodsRowDTO { id: string; orderItemId: string; productName: string; quantity: number; unitPrice: string; amount: string; note: string | null; createdBy: string | null; createdAt: string }
export interface OrderRefusedDTO { orderId: string; partner: PartnerRefDTO | null; lines: OutcomeLineDTO[]; missingGoods: MissingGoodsRowDTO[] }

/** One line of a Return. `fit`, `unfit` and `missing` are null until Store checked the Return; `quantity` is what came back. */
export interface ReturnLineDTO { id: string; orderItemId: string; name: string; variant: string | null; sku: string | null; quantity: number; fit: number | null; unfit: number | null; missing: number | null; opened: boolean; unfitReason: string | null }
/** Returned goods received for an order, OPEN until Store checks them. */
export interface ReturnDTO {
  id: string; orderId: string; orderNumber: string; status: 'OPEN' | 'CHECKED'; late: boolean; reason: string | null; note: string | null; customerName: string; createdBy: string | null; createdAt: string;
  checkedBy: string | null; checkedAt: string | null; lines: ReturnLineDTO[];
}
/** What an order still allows to be received per line: the units the Customer refused that no Return or Missing goods row accounts for yet (a Delivered order: what the Customer holds, when Late returns is on). */
export interface ReturnRoomDTO { orderId: string; status: string; allowed: boolean; reason: string | null; lines: { itemId: string; name: string; variant: string | null; sku: string | null; keptQuantity: number | null; room: number; waiting: boolean }[] }
/** An order whose returned goods are not in stock yet: still on their way to the store (`lines[].room`), or received and waiting for the check (`open`). */
export interface PendingReturnDTO {
  orderId: string; orderNumber: string; status: string; customerName: string; phone: string; /** When it was returned or partly delivered. */ returnedAt: string;
  /** Who has the goods: the Delivery man, or Pathao. */ carrier: { name: string; phone: string | null } | null; lines: ReturnRoomDTO['lines']; open: ReturnDTO[];
}
/** Unfit stock waiting on the Unfit list. `pending` is held by write-offs waiting for approval, `available` is what can still be written off or sent back. `unitCost` is null for people who may not see costs. */
export interface UnfitItemDTO {
  id: string; productId: string; productName: string; variantId: string; variantName: string | null; sku: string | null; batchId: string; batchCode: string; expiresAt: string | null;
  orderId: string; orderNumber: string; quantity: number; remaining: number; pending: number; available: number; reason: string; createdAt: string;
  supplier: { id: string; name: string } | null; unitCost: string | null;
}
export interface SupplierReturnDTO { id: string; supplierId: string; supplierName: string; variantId: string; productName: string; batchCode: string; quantity: number; unitCost?: string; amount?: string; note: string | null; createdAt: string }

/** One scanned parcel of a Handover. `cashToCollect` is what the Delivery man takes at the door (0.00 when already paid). */
export interface HandoverItemDTO {
  id: string; orderId: string; orderNumber: string; invoiceNumber: number | null; customerName: string; phone: string; address: string; policeStation: string | null;
  cashToCollect: string; scannedAt: string; flagged: boolean; flagReason: string | null;
}
/** A Handover as listed. `parcels` counts the scanned parcels not flagged; `ageMinutes` runs from opening to acceptance (or to now while it waits). */
export interface HandoverRowDTO {
  id: string; partner: PartnerRefDTO; deliveryDate: string; status: 'OPEN' | 'ACCEPTED'; createdAt: string; createdBy: string | null;
  acceptedAt: string | null; acceptedBy: string | null; ageMinutes: number; parcels: number; flagged: number; cashToCollect: string;
}
/** One Handover with its parcels, the latest scan first. */
export interface HandoverDTO extends HandoverRowDTO { items: HandoverItemDTO[] }
/** A scan's answer. `warning` is set when the order's Police station is assigned to a different Delivery partner than this Handover's; the parcel was still added. */
export interface HandoverScanDTO extends HandoverDTO { warning?: { assignedPartner: { id: string; name: string }; message: string } }

/** A wallet by name only, for pickers: anyone who records money may see these, never the balance. */
export interface AccountOptionDTO { id: string; name: string; type: AccountType; defaultForMethod: MoneyMethod | null }
/** `locked`: money has moved, so the opening balance and date can no longer be edited. `closedThrough`: the last closed Bangladesh day. */
export interface FinancialAccountDTO extends AccountOptionDTO {
  provider: string | null; accountNumber: string | null; openingBalance: string; openingDate: string; isActive: boolean; balance: string; locked: boolean; closedThrough: string | null;
}
/** One line of a wallet statement or of the cashbook. `balance` runs over every line of the wallets asked for, so a filter never changes it. `kind` OPENING is a wallet's opening balance. */
export interface AccountLineDTO {
  id: string; kind: 'OPENING' | 'ENTRY'; accountId: string; accountName: string; occurredAt: string; direction: 'IN' | 'OUT'; amount: string; balance: string; category: AccountCategory | null;
  referenceType: string | null; referenceId: string | null; referenceNumber: string | null; note: string | null; isReversal: boolean; reversed: boolean; createdBy: string | null;
}
/** `opening + opened + moneyIn - moneyOut = closing` for the days and wallets asked for; `opened` is the opening balance of wallets that start inside the days. `filtered` covers only the lines the filters keep. */
export interface CashbookDTO extends Paginated<AccountLineDTO> {
  from: string; to: string; opening: string; opened: string; moneyIn: string; moneyOut: string; closing: string; filtered: { moneyIn: string; moneyOut: string };
}
export interface AccountTransferDTO {
  id: string; from: { id: string; name: string }; to: { id: string; name: string }; amount: string; fee: string; reference: string | null; note: string | null; transferredAt: string; createdBy: string | null;
  reversalOfId: string | null; reversedById: string | null;
}
export interface CashClosingDTO {
  id: string; accountId: string; accountName: string; day: string; expectedBalance: string; countedBalance: string; difference: string; posted: boolean; note: string | null; closedBy: string | null; closedAt: string;
  reopenedBy: string | null; reopenedAt: string | null; reopenReason: string | null;
}

/** The Accounts landing page. A part is missing when the Role may not see it. `margin` is a percent with one decimal, null when nothing was sold. */
export interface AccountsOverviewDTO {
  day: string; monthFrom: string; wallets: FinancialAccountDTO[]; walletTotal: string;
  receivables?: { partners: string; pathao: string; pathaoOrders: number; /** Orders whose expected payout Pathao has not made known; not in the total. */ pathaoUnknown: number; total: string;
    /** Cash partners paid ahead of their orders. */ credit: string; /** Unpaid by age, one figure per AGING_BUCKETS entry. */ aging: string[]; overduePartners: number; /** Payout rows that still need a person. */ payoutIssues: number;
    lastReceipt: { id: string; amount: string; partner: string; at: string } | null };
  payables?: { toPay: string; advance: string; suppliers: number; overdue: string; /** Age in days of the oldest unpaid invoice. */ oldestDays: number | null;
    /** The Suppliers owed most, largest first. `billed` is all they invoiced, `settled` what payments and returns took off it. */ top: { id: string; name: string; invoices: number; billed: string; settled: string; balance: string }[];
    lastPayment: { id: string; amount: string; supplier: string; at: string } | null; payments: number; totalPaid: string };
  pendingAdvances: { count: number; amount: string };
  pendingRefunds: { count: number; amount: string };
  expenses?: { spent: string; /** Null when the month has no budget. */ budget: string | null; overBudget: string[]; count: number; byCategory: { category: string; total: string }[]; /** Active recurring templates. */ recurring: number; waiting: { count: number; amount: string } };
  /** Records since the wallets were opened that are in none of them. */ unplaced: number;
  profit?: { netSale: string; netProfit: string; margin: string | null; cogs: string; grossProfit: string; /** Pathao, gateway and wallet transfer fees. */ fees: string; expenses: string; stockLoss: string };
  /** Daily closings of this month still in force, and the last day ever closed. */ closings: { month: number; last: string | null };
}
/** Money through the wallets in the current month, day by day. `opened` is the opening balance of wallets that start inside it; `latest` is newest first. */
export interface CashFlowDTO {
  from: string; to: string; opening: string; opened: string; moneyIn: string; moneyOut: string; closing: string;
  days: { day: string; moneyIn: string; moneyOut: string; balance: string }[];
  categories: { category: AccountCategory; moneyIn: string; moneyOut: string }[];
  latest: AccountLineDTO[];
}

/** An Advance as the order page and the Accounts list show it. */
export interface AdvanceDTO {
  id: string; orderId: string; orderNumber: string; method: string; transactionId: string; amount: string; status: 'PENDING' | 'VERIFIED' | 'REJECTED';
  createdBy: string | null; createdAt: string; verifiedBy: string | null; verifiedAt: string | null; rejectedBy: string | null; rejectedAt: string | null; rejectReason: string | null;
  senderPhone: string | null; /** File name of the payment screenshot, served by `/admin/advances/image/:file`. */ proof: string | null; account: { id: string; name: string } | null;
}
/** A list page with the total of every row the filters keep, not only this page. */
export interface MoneyPage<T> extends Paginated<T> { totalAmount: string }
/** A Refund record: money Accounts gave back outside the system, or (PENDING) still has to. */
export interface RefundDTO {
  id: string; orderId: string; orderNumber: string; amount: string; method: string; reference: string | null; note: string | null; createdBy: string | null; createdAt: string; status: RefundStatus; account: { id: string; name: string } | null;
  paidBy: string | null; paidAt: string | null; cancelledBy: string | null; cancelledAt: string | null; cancelReason: string | null;
}
/** What the order page shows for money: the verified Advances, the Refund records, the cash still to collect and the net sale. */
export interface OrderMoneyDTO { advances: AdvanceDTO[]; refunds: RefundDTO[]; cashToCollect: string; netSale: string; verifiedAdvances: string; refunded: string; refundable: string }

/**
 * Area-wise sales (ticket 29), one level per request: Divisions, or the Districts of one Division (`divisionId`), or the Police stations of one District
 * (`districtId`). Rows are those with a delivered order in the days or in the same number of days right before them. `sold` is delivered value minus
 * returns; `change` is `sold - previousSold`; `changePercent` is null when the previous period is 0. At Division level the orders with no Police station are
 * one "No Police station" row (`id` null, not drillable), so the rows always add up to `totals`, and each Division row equals the total of its Districts.
 */
export type AreaLevel = 'DIVISION' | 'DISTRICT' | 'STATION';
export interface AreaRowDTO {
  id: string | null; name: string; orders: number; sold: string; previousOrders: number; previousSold: string; change: string; changePercent: string | null;
}
export interface AreaTotalsDTO { orders: number; sold: string; previousOrders: number; previousSold: string; change: string; changePercent: string | null }
export interface AreaReportDTO {
  level: AreaLevel; from: string; to: string; previousFrom: string; previousTo: string;
  /** The Division and District being looked into, null at the level above. */
  division: { id: string; name: string } | null; district: { id: string; name: string } | null;
  rows: AreaRowDTO[]; totals: AreaTotalsDTO;
}
/** One figure of the Monthly summary. `section` groups rows on screen; `quantity` or `value` is null where the figure has none. */
export interface SummaryRowDTO { section: string; label: string; quantity: number | null; value: string | null }
export interface SummaryReportDTO { from: string; to: string; rows: SummaryRowDTO[] }

/** Net merchandise, not fees. Category rows overlap their ancestors; totals count each kept line once. */
export interface MerchandiseRowDTO { id: string | null; name: string; units: number; value: string }
export interface MerchandiseReportDTO {
  from: string; to: string; categories: MerchandiseRowDTO[]; brands: MerchandiseRowDTO[]; totals: { units: number; value: string };
}
export interface HandoverReportRowDTO {
  partnerId: string; name: string; customers: number; invoices: number; discount: string; deliveryCharge: string; delivered: string; returned: string;
}
/** Expected is all scanned COD; accepted excludes flagged parcels. Neither number is a cash receipt. */
export interface AcceptanceRowDTO {
  id: string; deliveryDate: string; status: HandoverRowDTO['status']; acceptedAt: string | null; scanned: number; flagged: number;
  expected: string; accepted: string; difference: string;
}
export interface HandoverReportDTO {
  from: string; to: string; partners: { id: string; name: string }[]; rows: HandoverReportRowDTO[]; handovers: AcceptanceRowDTO[];
}
/** Days sum all known fees, but only reconciled expected net, payout and difference. Unknown amounts stay null. */
export interface ShipmentAmountsDTO {
  cod: string; collected: string | null; returned: string | null; fees: string | null; expectedNet: string | null; payout: string | null; difference: string | null;
}
export interface ShipmentDayDTO extends ShipmentAmountsDTO { day: string; shipments: number; reconciled: number; unsettled: number; incomplete: number }
export interface ShipmentRowDTO extends ShipmentAmountsDTO {
  day: string; orderId: string; orderNumber: string; consignmentId: string; status: (typeof SHIPMENT_STATUSES)[number]; pathaoStatus: string | null;
  invoiceId: string | null; settlement: 'RECONCILED' | 'UNSETTLED' | 'INCOMPLETE';
}
export interface ShipmentReportDTO { from: string; to: string; rows: ShipmentDayDTO[]; consignments: ShipmentRowDTO[] }

/**
 * Dashboard figures (ticket 25, extended by ticket 35). Each part is left out when the Role may not see it: `orders` needs Order view, `sold` Report view, and each alert count its own area's permission.
 * `today` counts orders that moved into the status on the Bangladesh day `day` (what the Orders list shows for entered=STATUS&enteredFrom=day&enteredTo=day); `tomorrow` counts open orders
 * with that Delivery date by status (the Orders list with status and deliveryFrom/deliveryTo). `sold` is delivered minus returns by delivery day (the Reports' Sold). Cached for `cacheSeconds`.
 * `days` (Order view) is the day cards, today and tomorrow by Delivery date; its `value` is money and appears only with Report view. `month` is the Current month summary: `orders` needs Order view,
 * `deliveredAmount` Report view, `purchases` Purchase view; `month` itself is left out when the Role may see none of them.
 */
export interface DashboardFiguresDTO {
  day: string; updatedAt: string; cacheSeconds: number;
  orders?: { today: Record<'pending' | 'confirmed' | 'rejected' | 'delivered' | 'returned', number>; tomorrow: { day: string; rows: { status: string; count: number }[] } };
  sold?: { today: string; month: string; monthFrom: string };
  days?: { today: DashboardDayDTO; tomorrow: DashboardDayDTO };
  month?: DashboardMonthDTO;
  alerts: Partial<Record<DashboardAlertName, number>>;
  /** Every queue the Role works on, empty ones too, in the order they are shown. */ queues: DashboardQueueDTO[];
  /** All orders by where they stand now, as the tabs of the Orders list count them. */ pipeline?: Record<'AWAITING_PAYMENT' | OrderStatus, number>;
  thresholds: Record<keyof typeof DASHBOARD_ALERT_DEFAULTS, number>;
}
/** Work waiting in one place. `oldestAt` is when the longest waiting item came in, `amount` the cash in it, `ref` words that name it (a Purchase, or the Pathao status all of them share). */
export interface DashboardQueueDTO { key: DashboardQueueName; count: number; oldestAt?: string; amount?: string; ref?: string }
/** Orders going out on Bangladesh day `day` (Delivery date), Confirmed or later and not Rejected or Cancelled: distinct Customers, invoices (orders with an invoice number), units and total `value`. */
export interface DashboardDayDTO { day: string; customers: number; invoices: number; units: number; value?: string }
/**
 * The current Bangladesh month, `from` its first day to `to` today. `orders`: Total orders and Total Customers (distinct) are orders placed in the month; Order units their units; Rejected and Cancelled
 * units those placed orders now in that status; `deliveredUnits` the kept quantity of orders delivered in the month; `newCustomers` Customers registered in the month.
 * `deliveredAmount` is the Reports' Sold for the month; `purchases` are the Purchase report's units and amount for the month.
 */
export interface DashboardMonthDTO {
  from: string; to: string;
  orders?: { orders: number; customers: number; units: number; rejectedUnits: number; cancelledUnits: number; deliveredUnits: number; newCustomers: number };
  deliveredAmount?: string;
  purchases?: { units: number; amount: string };
}
/** The items behind each alert, live (never cached). `unitCost` appears only on belowCost, which needs Product cost. */
export interface PendingAlertDTO { orderId: string; orderNumber: string; placedAt: string; ageMinutes: number; customerName: string; phone: string; total: string }
export interface ExpiryAlertDTO { batchId: string; code: string; expiresAt: string; daysLeft: number; quantity: number; variantId: string; sku: string | null; productId: string; name: string }
export interface BelowCostAlertDTO { orderId: string; orderNumber: string; placedAt: string; itemId: string; name: string; sku: string | null; quantity: number; unitPrice: string; unitCost: string; lineTotal: string }
export interface LowStockAlertDTO { variantId: string; sku: string | null; productId: string; name: string; quantity: number; threshold: number }

/**
 * Monthly Targets (ticket 26). One figures block per goal: `achieved` is Sold (delivered minus late returns) by Bangladesh delivery day and `delivered` the orders behind it. `percent` is real
 * (above 100 when beaten); `left` and `ordersLeft` stop at 0; `perDay` is what each remaining day, today included, must bring in to still reach the goal (0 when met or no day is left).
 * The order-count fields are null when the Target has no order-count goal.
 */
export interface TargetFiguresDTO {
  salesValue: string; orderCount: number | null;
  achieved: string; delivered: number;
  percent: number; orderPercent: number | null;
  left: string; ordersLeft: number | null;
  perDay: string; ordersPerDay: number | null;
}
/** `kind`: an order-team Employee is credited by the orders they entered or confirmed; a Delivery man by the orders on his accepted Handovers. */
export interface TargetSplitDTO extends TargetFiguresDTO { employeeId: string; name: string; kind: 'ORDER_TEAM' | 'DELIVERY_MAN' }
export interface TargetCandidateDTO { employeeId: string; name: string; kind: 'ORDER_TEAM' | 'DELIVERY_MAN' }
/**
 * `target` is null when the month has none. `total` and `difference` (month total minus the splits' sum) appear only for a caller who may manage Targets, who also gets every split and the
 * `candidates`; anyone else gets only their own split (`splits` has at most one row). `locked` is a past month, which can no longer be changed.
 */
export interface TargetProgressDTO {
  month: string; today: string; daysLeft: number; daysInMonth: number; locked: boolean; canManage: boolean;
  target: { total?: TargetFiguresDTO; splits: TargetSplitDTO[]; splitsTotal?: string; difference?: string; updatedAt: string } | null;
  candidates?: TargetCandidateDTO[];
}

/**
 * One row of the Purchase list. `units` and `total` leave out the damaged units once the quality check found them. `paid` and `balance` (left to pay) are 0 until it is
 * in stock; then they count linked payments, and the Supplier's other payments and returns on the oldest debt first, like the payable report.
 */
export interface PurchaseRowDTO {
  id: string; purchaseNumber: string; status: PurchaseStatus; stage: PurchaseStage; supplier: { id: string; name: string; isSystem: boolean }; invoiceNo: string | null; purchasedAt: string;
  total: string; paid: string; balance: string; units: number; lineCount: number;
}
/** `counts` is how many Purchases match the other filters in each stage, whatever stage is chosen; `ALL` is their sum. */
export interface PurchaseListDTO extends Paginated<PurchaseRowDTO> { counts: Record<PurchaseStage | 'ALL', number> }
/** `quantity` is what was ordered; `quantity - damagedQuantity` is good. `batchId` is null until the Purchase is in stock, and stays null when every unit was damaged. `lineTotal` is for the good units. `unitCost` and `lineTotal` need Product cost. */
export interface PurchaseLineDTO {
  id: string; variantId: string; sku: string | null; productId: string; productName: string; variantName: string | null; quantity: number; unitCost?: string; lineTotal?: string;
  batchId: string | null; batchCode: string; expiresAt: string | null; qaStatus: PurchaseLineQaStatus; damagedQuantity: number; qaNote: string | null;
}
/** The lines a step was about: the damaged units found, or the units replaced (with the Batch number and expiry they came with). */
export interface PurchaseActivityLineDTO { lineId: string; name: string; quantity: number; of: number; note: string | null; batchCode?: string; expiresAt?: string | null }
export interface PurchaseActivityDTO {
  id: string; kind: PurchaseActivityKind; note: string | null; actorName: string | null; createdAt: string;
  /** `verifiedBy`: who did the check, when somebody else recorded it. `recheck`: the check followed a replacement (older Purchases). `paid`: paid to the Supplier while approving. `receivedBy`: who took the products in, when somebody else recorded it. */
  meta: { lines?: PurchaseActivityLineDTO[]; recheck?: boolean; paid?: string; receivedBy?: string; verifiedBy?: string } | null;
}
/** An active employee who can be named as the receiver or checker of a Purchase. */
export interface PurchaseReceiverDTO { id: string; name: string; roles: string[] }
/** A Purchase with its lines, payments and timeline, oldest step first. Purchases from before approval steps existed have an empty timeline. `orderedTotal` counts every ordered unit, damaged or not. */
export interface PurchaseDetailDTO extends Omit<PurchaseRowDTO, 'units' | 'lineCount' | 'supplier'> {
  /** With the contact details its printed invoice shows. */
  supplier: PurchaseRowDTO['supplier'] & { ownerName: string | null; phone: string | null; address: string | null };
  note: string | null; createdAt: string; createdByName: string | null; orderedTotal: string;
  receivedAt: string | null; receivedByName: string | null; qaVerifiedAt: string | null; qaVerifiedByName: string | null;
  approvedAt: string | null; approvedByName: string | null;
  cancelledAt: string | null; cancelledByName: string | null; cancelReason: string | null;
  payments: { id: string; amount: string; method: string; reference: string | null; paidAt: string }[];
  lines: PurchaseLineDTO[]; activities: PurchaseActivityDTO[];
}

/** One row of the Supplier payments history; a reversal is its own row with a negative amount. */
export interface SupplierPaymentRowDTO {
  id: string; supplier: { id: string; name: string }; purchase: { id: string; purchaseNumber: string } | null; amount: string; method: string; reference: string | null; note: string | null; paidAt: string; createdBy: string | null;
  account: { id: string; name: string } | null; reversalOfId: string | null; reversed: boolean;
}
/** What is still owed on one Purchase (or the opening balance, `purchaseId` null) when a payment linked to a Purchase pays that Purchase, and all other payments and returns pay the oldest first. `dueInDays` below zero is overdue; null without a credit term. */
export interface OpenPayableDTO { purchaseId: string | null; label: string; invoiceNo: string | null; date: string; ageDays: number; total: string; remaining: string; dueInDays: number | null }

export interface RecurringExpenseDTO { id: string; category: string; defaultAmount: string; paymentMethod: string | null; account: { id: string; name: string } | null; dayOfMonth: number; paidBy: string; note: string | null; isActive: boolean; /** This month's date for it, and whether its Expense was already made. */ dueOn: string; due: boolean; made: boolean }
/** One category of a month: `spent` is approved Expenses, `waiting` those not approved yet. `percent` is whole percent of the limit. */
export interface BudgetRowDTO { category: string; limit: string | null; spent: string; waiting: string; percent: number | null; level: 'none' | 'ok' | 'warn' | 'over' }
export interface BudgetMonthDTO { month: string; rows: BudgetRowDTO[]; totals: { limit: string; spent: string } }
export interface ExpenseMonthDTO { month: string; open: boolean; changedBy: string | null; changedAt: string | null; reason: string | null }

/** A Net profit statement in 2-place strings. `courier` and `gateway` come from Pathao's payouts and the payment gateway, never from hand-entered Expenses. */
export interface ProfitFiguresDTO {
  from: string; to: string; sales: string; returns: string; refunds: string; netSale: string; cogs: string; grossProfit: string; grossMargin: string | null;
  courierDelivery: string; courierCod: string; gatewayFees: string; transferFees: string; expenses: string; adjustmentLoss: string; netProfit: string; netMargin: string | null;
}
export interface ProfitExtrasDTO {
  /** Pathao orders of these days whose fee, and online payments whose gateway fee, nobody has reported. */
  unknown: { courier: number; gateway: number };
  /** Delivery charged to the Customers of Pathao orders against what Pathao took for them. */
  delivery: { orders: number; charged: string; cost: string; result: string };
  /** Hand-entered Expenses in a courier category: they may count Pathao's fee a second time. */
  courierExpenses: string;
  previous: ProfitFiguresDTO;
  /** Percent change against `previous`; null when that was zero. */
  change: Record<'netSale' | 'grossProfit' | 'expenses' | 'netProfit', string | null>;
}
export interface ProfitTrendDTO { month: string; netSale: string; grossProfit: string; netProfit: string }
export interface UnplacedDTO { type: 'advance' | 'refund' | 'cash-receipt' | 'supplier-payment' | 'expense' | 'payment'; id: string; label: string; href: string; direction: 'IN' | 'OUT'; method: string | null; amount: string; at: string }

/* ---------- daily operations cutoff ---------- */
export type CutoffState = 'DISABLED' | 'OPEN' | 'WARNING' | 'LOCKED';
/** An exception for one Bangladesh day. It stops counting at midnight, so nobody has to remember to undo it. */
export interface CutoffOverride { date: string; mode: CutoffOverrideMode; extendedCutoffTime?: string; reason: string; updatedByName: string; updatedAt: string }
export interface CutoffSettings {
  enabled: boolean;
  /** "HH:mm" in Bangladesh, as is `reopenTime`. A reopen time that is not after the cutoff means the next day. */
  cutoffTime: string; reopenTime: string;
  /** 0 (Sunday) to 6 (Saturday): the days whose cutoff locks. The lock of an active day runs on past midnight even when the next day is not active. */
  activeDays: number[];
  lockScope: Record<CutoffScope, boolean>;
  allowSuperAdminBypass: boolean;
  override: CutoffOverride | null;
}
export interface CutoffStatusDTO {
  enabled: boolean; locked: boolean; state: CutoffState;
  serverNowIso: string; /** "3:42 PM" */ bdTimeLabel: string; bdDate: string;
  /** The regular cutoff; `effectiveCutoffTime` is today's, extended or not. */
  cutoffTime: string; effectiveCutoffTime: string; reopenTime: string; activeDays: number[];
  /** Until the lock starts (open) or ends (locked); null when nothing will change. `nextChangeIso` is the same moment. */
  secondsUntilChange: number | null; nextChangeIso: string | null;
  /** Orders placed before this moment belong to the current cycle, later ones to the next. Null when the cutoff is off. */
  cycleCutoffIso: string | null;
  lockScope: Record<CutoffScope, boolean>; allowSuperAdminBypass: boolean; override: CutoffOverride | null;
  reasonText: string;
}
export interface PublicCutoffDTO { enabled: boolean; locked: boolean; cutoffTime: string; reopenTime: string }

/* ---------- Customer demand ---------- */
interface WantedVariant { variantId: string; productId: string; productName: string; variantName: string | null; sku: string | null; /** What a Customer would pay today. */ sellingPrice: string; onHand: number }
/** A Customer's offer for a product that was out of stock when they made it. */
export interface PriceRequestDTO extends WantedVariant { id: string; customer: { id: string; name: string; phone: string | null }; offeredPrice: string; quantity: number; note: string | null; status: 'NEW' | 'IN_PROGRESS' | 'RESOLVED' | 'CLOSED'; createdAt: string }
/** The open offers for one variant, added up. */
export interface WantedProductDTO extends WantedVariant { customers: number; quantity: number; bestOffer: string }
