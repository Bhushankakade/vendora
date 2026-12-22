# Vendora: Product Requirements Document

**Product:** Vendora  
**Type:** Multi-vendor e-commerce backend API  
**Architecture:** Modular monolith (NestJS 11 and TypeScript)  
**Target Market:** India  
**Currency:** INR (all prices and balances stored in integer paise)  
**Scope:** 20 modules, 17 controllers, 114 REST endpoints, 39 database models, and 30 enums  

## 1. Overview

Vendora is a backend API for an Indian multi-vendor marketplace. It supports customers, sellers, and platform administrators through a single shared API.

- **Customers** can register, manage delivery addresses, browse seller shops and products, keep items from multiple sellers in one cart, place combined checkouts, pay online or with OTP-verified Cash on Delivery (COD), track shipments, verify delivery with an OTP, cancel orders before shipment, request refunds, leave verified reviews, and view GST invoices and credit notes.
- **Sellers** apply to onboard as individuals or businesses, wait for admin approval, get a default store (`CommerceSpace`) plus the ability to open more stores, upload product images and documents, manage products and variant stock, ship orders with courier tracking, handle failed deliveries and returns, track earnings in a wallet, and request bank withdrawals.
- **Admins** review seller applications and product listings, set global or category/seller commission rates, control COD limits, review flagged GSTIN checks, approve refunds and payouts, handle escalated disputes/returns/credit notes, run maintenance jobs, and inspect audit logs.

## 2. User Accounts and Security

### 2.1 Shared User Account and Roles

- Every person has one `User` record with one or more entries in `UserRole` (`CUSTOMER`, `SELLER`, `ADMIN`, `SUPER_ADMIN`).
- New signups via `POST /api/v1/auth/register` start with the `CUSTOMER` role.
- All roles sign in through `POST /api/v1/auth/login`.
- The `SELLER` role is added automatically when an admin approves a seller application.
- `ADMIN` and `SUPER_ADMIN` roles come from the database seed or `POST /api/v1/admin/users/:userId/roles`.
- Access checks verify both the user's role (`RolesGuard`) and resource ownership (for example, a seller can only edit their own products and orders).

### 2.2 Login Tokens, OTPs, and Password Reset

- Access tokens are signed JWTs (default `15m` expiry). Refresh tokens are random opaque strings stored as SHA-256 hashes in PostgreSQL (`7d` expiry) and rotated on each refresh.
- Signing up creates a 6-digit `AUTH_VERIFY` OTP (SHA-256 hashed, 10-minute expiry, max 3 wrong attempts, max 3 resends) and sends it by email through `MailService` (Mailpit locally or SMTP in production).
- Contact verification (`POST /api/v1/auth/otp/request`, `POST /api/v1/auth/otp/verify`) and password reset (`POST /api/v1/auth/password-reset/request`, `POST /api/v1/auth/password-reset/confirm`) use the same OTP rules. Resetting a password revokes active refresh tokens.
- When `NODE_ENV` is not `production`, responses include `devOtp` so local and Swagger testing work without setting up external mail or SMS accounts.

## 3. Customer Features and Storefronts

Customers can:

- Update their profile, notification language (`EN`, `HI`, `MR`), and delivery addresses (`/api/v1/users/me*`).
- Browse approved stores (`GET /api/v1/shops`) and view a specific store's details, COD support, GST status, and approved products (`GET /api/v1/shops/:slugOrId`).
- Browse 2-level categories (`GET /api/v1/catalog/categories`), GST tax categories (`GET /api/v1/catalog/tax-categories`), and approved products (`GET /api/v1/catalog/products`, `GET /api/v1/catalog/products/:id`).
- Manage one cart containing variants from any number of stores (`/api/v1/cart*`).
- Place checkouts (`POST /api/v1/orders/checkout`), list orders (`GET /api/v1/orders/my`, `GET /api/v1/orders/my/:id`), and check delivery tracking (`GET /api/v1/orders/seller-orders/:id/tracking`).
- Cancel eligible seller orders before shipment (`POST /api/v1/orders/seller-orders/:id/cancel`).
- Request full or partial refunds (`/api/v1/payments/refunds`) and check refund status.
- Post reviews on delivered products (`POST /api/v1/reviews`) and file disputes (`POST /api/v1/reviews/disputes`).
- View GST invoices (`GET /api/v1/gst/invoices/:id`), credit notes (`GET /api/v1/gst/credit-notes`), and customer wallet balance (`GET /api/v1/wallets/customer/me`).
- Set notification opt-in preferences and Firebase FCM device tokens (`/api/v1/notifications/preferences`).

### 3.1 Multi-Seller Cart and All-or-Nothing Checkout

- A single cart can hold items from multiple stores and sellers.
- Checkout runs inside a PostgreSQL transaction using `SELECT ... FOR UPDATE` sorted by `variantId` so concurrent checkouts do not oversell or deadlock.
- If any item is inactive, unapproved, or has fewer available units (`stockQty - reservedQty`) than requested, the entire checkout stops and returns an error (`400` or `409`) without creating partial orders.
- A valid checkout groups items by `commerceSpaceId`, creating one `CheckoutOrder` and one `SellerOrder` per store, along with one `Payment` and per-seller `PaymentAllocation` rows.
- Each `SellerOrder` tracks its own fulfillment progress while `CheckoutOrder` tracks the combined status (`CONFIRMED`, `PARTIALLY_COMPLETED`, `COMPLETED`, `CANCELLED`, `EXPIRED`).

### 3.2 Inventory Reservations (15 Minutes)

- Checkout creates `InventoryReservation` records (`ACTIVE`) and increases `ProductVariant.reservedQty` for 15 minutes (`RESERVATION_TTL_MINUTES`).
- Payment capture or COD OTP verification confirms those reservations (`CONFIRMED`) and subtracts from both `reservedQty` and `stockQty`.
- Payment retries (`POST /api/v1/payments/initiate`) are allowed only before `reservationExpiresAt` passes; retrying does not extend the 15-minute timer.
- Expired reservations are released by `releaseExpiredReservations()`, which restores `reservedQty` and cancels unconfirmed child `SellerOrder`s.
- **Late payment arrival:** If a payment capture arrives after the 15-minute reservation expired, the system rechecks live stock for every item inside a transaction:
  - If all items still have enough stock, `stockQty` is reduced and the order is confirmed.
  - If any item lacks stock, the payment is recorded as `CAPTURED` and a full `APPROVED` refund is created automatically.
- Backorders are not allowed; out-of-stock items cannot be added to cart or checked out.

## 4. Seller Onboarding, Catalog, and Fulfillment

### 4.1 Onboarding and Stores (`CommerceSpace`)

- Users submit or resubmit a seller application (`POST /api/v1/sellers/apply`) with business details, PAN, optional GSTIN, optional bank account details, and optional KYC document links.
- If GSTIN verification fails, sellers can set `continueUnregisteredIfGstinFails: true` to continue as `UNREGISTERED`.
- When an admin approves the application (`POST /api/v1/admin/sellers/:sellerId/approve`), the user gets the `SELLER` role, a seller `Wallet`, and an initial active `CommerceSpace`.
- Rejected sellers receive a reason and can edit and resubmit on the same account.
- Approved sellers can add more stores (`POST /api/v1/sellers/me/spaces`), update store info and COD settings (`PATCH /api/v1/sellers/me/spaces/:spaceId`), and update payout bank details (`PATCH /api/v1/sellers/me/bank-account`).

### 4.2 Products, Variants, and File Storage

- Every `Product` belongs to one `CommerceSpace`, one subcategory (`Category` with a `parentId`), and one `TaxCategory`.
- Variants (`ProductVariant`) hold a unique `sku`, `title`, JSON `attributes`, GST-inclusive `pricePaise`, `stockQty`, and `reservedQty`.
- New products start in `PENDING` status and require admin approval (`APPROVED`) before showing up on `/shops` or `/catalog/products`.
- Sellers can manage their products (`GET /api/v1/catalog/seller/products`, `PATCH /api/v1/catalog/products/:id`), variants (`POST /api/v1/catalog/products/:id/variants`, `PATCH /api/v1/catalog/variants/:variantId`), and images (`POST/DELETE /api/v1/catalog/products/:id/images`).
- **File Uploads (`StorageModule`):** `POST /api/v1/storage/upload?folder=products|kyc|disputes` accepts `jpeg`, `png`, `webp`, and `pdf` files up to 10 MB:
  - **Cloudinary** (`IMAGE_STORAGE_PROVIDER=cloudinary` for images, `STORAGE_PROVIDER=cloudinary` for images and PDFs)
  - **Local disk** (`STORAGE_PROVIDER=local`) fallback served via `GET /api/v1/storage/files/:folder/:filename`

### 4.3 Order Fulfillment, Delivery OTP, and Failed Deliveries

- Sellers list and manage only their own `SellerOrder`s (`GET /api/v1/orders/seller`).
- Allowed status updates (`PATCH /api/v1/orders/seller-orders/:id/status`): `CONFIRMED`, `PACKED`, `SHIPPED` (requires `courierName` and `trackingNumber`), `OUT_FOR_DELIVERY` (creates a 2-hour Delivery OTP), and `CANCELLED`.
- **Delivery OTP:** Valid for 2 hours, max 3 wrong attempts, max 3 resends (`POST /api/v1/orders/seller-orders/:id/resend-delivery-otp`). Verifying it (`POST /api/v1/orders/seller-orders/:id/verify-delivery-otp`) marks the order `DELIVERED`, marks COD cash as collected if applicable, and moves seller earnings into `availablePaise`.
- **Failed Deliveries:** Sellers can log up to 3 failed delivery attempts (`POST /api/v1/orders/seller-orders/:id/delivery-failed`). On the 3rd failure, the order switches to `RETURN_PENDING`, sets a 48-hour return confirmation deadline, and applies `FAILED_DELIVERY_CHARGE_PAISE` (default `5000` paise / Rs 50).
- When the seller confirms return receipt (`POST /api/v1/orders/seller-orders/:id/confirm-return`), `stockQty` is restored only if `isSellable === true`, and a prepaid refund plus draft credit note are triggered.
- Returns overdue past 48 hours move to `RETURN_ESCALATED` with an automatic `Dispute` for admin resolution (`POST /api/v1/admin/orders/:sellerOrderId/resolve-return`).

## 5. Payments, COD, and Refunds

### 5.1 Online Payments and Webhooks

- **Currency:** INR only, stored in integer paise.
- **Online checkout:** Uses Razorpay (`PAYMENT_PROVIDER=razorpay` via the `razorpay` SDK) or a local mock sandbox (`PAYMENT_PROVIDER=mock`).
- **Webhooks (`POST /api/v1/payments/webhooks`):** Verifies `x-razorpay-signature` or `x-vendora-signature` (HMAC-SHA256) and ignores duplicate deliveries using unique `WebhookEvent(provider, eventId)`.

### 5.2 Cash on Delivery (COD)

- Admins toggle global COD and set the max COD order amount (`PATCH /api/v1/admin/settings/cod`, default `1000000` paise / Rs 10,000).
- COD can also be turned off per seller or per store (`CommerceSpace`).
- COD orders require a 6-digit customer OTP (`POST /api/v1/payments/cod/:checkoutOrderId/verify-otp`): 10-minute expiry, max 3 attempts, max 3 resends (`POST /api/v1/payments/cod/:checkoutOrderId/resend-otp`).
- If the 15-minute reservation expires before COD verification completes, the checkout expires and stock holds are released.

### 5.3 Cancellations and Refunds

- Customers can cancel orders directly only before `SHIPPED` (`PENDING_CONFIRMATION`, `CONFIRMED`, `PACKED`). Shipped orders must go through the refund process.
- Full and partial item-level refunds (`POST /api/v1/payments/refunds`) support `ORIGINAL_METHOD` (Razorpay or mock) or `VENDORA_WALLET` (instant customer wallet credit).
- Admins approve or reject refunds (`POST /api/v1/admin/refunds/:refundId/review`), pause or resume automatic retries (`POST /api/v1/admin/refunds/:refundId/pause`), and manually resolve escalated refunds (`POST /api/v1/admin/refunds/:refundId/resolve`).
- Failed gateway refund attempts log a `RefundAttempt` and retry automatically after 1 minute, 5 minutes, and 15 minutes (max 3 retries) before changing status to `ESCALATED_ADMIN`.
- Completed refunds debit the seller's wallet (`REFUND_DEBIT`) idempotently and notify the customer and seller.

## 6. Commissions and Wallets

- Commission rate lookup order: `Seller.commissionRateBps` -> `Category.commissionRateBps` -> platform default (`1000` bps / 10%).
- Customer and seller wallets (`Wallet`) track balances using an append-only `WalletTransaction` table with unique `idempotencyKey` constraints and row-level `FOR UPDATE` locking.
- Online payments credit `pendingPaise` at capture and release net earnings to `availablePaise` when delivery OTP is verified. COD orders credit `availablePaise` on delivery OTP confirmation.
- Sellers request withdrawals from `availablePaise` (`POST /api/v1/wallets/seller/withdrawals`), creating a `WITHDRAWAL_HOLD` debit until an admin approves or rejects it (`POST /api/v1/admin/withdrawals/:withdrawalId/review`); rejection returns the held amount to `availablePaise`.
- Admins can make audit-logged manual wallet adjustments (`POST /api/v1/admin/wallets/:walletId/adjust`).

## 7. Coupons, Reviews, Disputes, and Notifications

- **Coupons:** Admins create platform-wide coupons (`POST /api/v1/admin/coupons`), and sellers create store/product coupons (`POST /api/v1/coupons/seller`). Discounts split proportionally across checkout items and can be deactivated (`PATCH /api/v1/coupons/:id/deactivate`).
- **Reviews and Disputes:** Only customers with a `DELIVERED` order containing the product can post a review. Admins moderate reviews (`PATCH /api/v1/admin/reviews/:reviewId/moderate`) and resolve disputes (`PATCH /api/v1/admin/disputes/:disputeId`).
- **Notifications (`EN`, `HI`, `MR`):**
  - Channels: `IN_APP`, `EMAIL` (Mailpit or SMTP via `nodemailer`), `PUSH` (Firebase FCM via `firebase-admin`), and `SMS` (local dev logger; paid SMS providers are not included).
  - Promotional messages require customer opt-in, allow at most 1 promo per local calendar day, and only send between 9:00 AM and 9:00 PM in the customer's timezone (messages outside this window wait for the next 9:00 AM slot). Transactional alerts bypass promo limits.

## 8. GST, Invoices, and Credit Notes

**Note:** GST calculations, invoice numbering, and reports in this codebase implement application requirements and must be reviewed by a qualified Indian GST practitioner before production use.

- **GSTIN Checks:** Supports `VERIFIED` and `UNREGISTERED` sellers, runs weekly GSTIN re-checks (`runWeeklyGstinReverification`), lets admins review flagged logs (`POST /api/v1/admin/gstin-logs/:logId/review`), and notifies sellers on status changes.
- **Tax Calculation:** Product prices are GST-inclusive. Checkout extracts taxable value and splits tax into `CGST` + `SGST` (when store state equals shipping state) or `IGST` (when states differ).
- **Invoices (`Invoice`):** Immutable once issued, one per `SellerOrder`, numbered sequentially per seller and Indian financial year (`YYYY-YY`, April to March) as `INV-<SELLER_CODE>-<FY>-<SEQ>`.
- **Credit Notes (`CreditNote`):** Drafts are created automatically on approved refunds. Sellers have 48 hours to approve or reject (`POST /api/v1/gst/credit-notes/:id/review`). Rejections give admins 24 hours to revise (`POST /api/v1/admin/credit-notes/:creditNoteId/revise`), and overdue drafts escalate to `ESCALATED_ADMIN`.
- **GST Reports:** Seller (`GET /api/v1/gst/reports/seller`) and platform (`GET /api/v1/admin/gst/reports/platform`) reports export in `json`, `csv`, `pdf` (`pdfkit`), and `xlsx` (`exceljs`).

## 9. Tech Stack and Module List

| Area | Technology |
|---|---|
| Backend framework | NestJS 11 |
| Language | TypeScript 5.7 |
| Database | PostgreSQL 16 (Docker Compose host port `5433:5432`) |
| ORM and migrations | Prisma 7 (`prisma@7.10.1`, `@prisma/adapter-pg`, `pg`, Prisma Migrate) |
| Queues and cache | Redis 7 + BullMQ (`bullmq`, `ioredis`) for background jobs and cache-aside reads (categories, tax slabs, shop listings, platform settings) with `setInterval` and DB fallbacks |
| File and image storage | Cloudinary (`cloudinary`) and local disk fallback |
| Email | Mailpit (local dev inbox `:8025`) or SMTP (`nodemailer`) |
| Push notifications | Firebase FCM (`firebase-admin`) |
| SMS / OTP | Local dev logger (`SMS_PROVIDER=mock`) |
| Payments | Razorpay (`razorpay`) + mock sandbox + HMAC-SHA256 webhooks |
| Reports | `pdfkit@0.15.2` (PDF), `exceljs` (XLSX), CSV, JSON |
| API docs and validation | Swagger (`/api/docs`), `class-validator`, `class-transformer` |
| Security | `helmet`, CORS, `@nestjs/throttler`, JWT + refresh rotation, RBAC guards |
| Monitoring | `@nestjs/terminus` (`/api/v1/health`), `prom-client` (`/api/v1/metrics`), OpenTelemetry (`@opentelemetry/sdk-node`) |
| Infra and CI | Docker Compose (`postgres`, `redis`, `mailpit`, `nginx`, `prometheus`, `grafana`), `Dockerfile`, GitHub Actions |

### Modules (`src/modules/`)

`admin`, `audit`, `auth`, `cart`, `catalog`, `coupons`, `gst`, `health`, `jobs`, `mail`, `notifications`, `orders`, `payments`, `reviews`, `sellers`, `settings`, `shops`, `storage`, `users`, `wallets`.

## 10. Database and Verification Status

- **Prisma schema:** [prisma/schema.prisma](../prisma/schema.prisma) has 39 models and 30 enums.
- **Migrations:**
  - `20261126000000_init`: Core marketplace schema plus `chk_variant_stock` `CHECK` constraint (`stockQty >= 0 AND reservedQty >= 0 AND reservedQty <= stockQty`).
  - `20261127000001_add_fcm_token`: Adds `fcmToken` to `NotificationPreference`.
- **Test suites:**
  - Unit tests (`npm test`): 5 suites (`redis-cache.service.spec.ts`, `financial.util.spec.ts`, `notifications.service.spec.ts`, `orders.service.spec.ts`, `payments.service.spec.ts`).
  - E2E tests (`npm run test:e2e`): [test/app.e2e-spec.ts](../test/app.e2e-spec.ts) and [test/all-endpoints.e2e-spec.ts](../test/all-endpoints.e2e-spec.ts) test API flows and concurrency against live PostgreSQL.
  - Build (`npm run build`): Passes with 0 errors.

## 11. Pre-Production Checklist

Before deploying to real production traffic:

- Have a qualified Indian CA or GST consultant verify tax splits, HSN usage, invoice/credit-note numbering, and authorized GSTN API integration.
- Set production secrets and live keys (`JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `RAZORPAY_*`, `CLOUDINARY_*`, `FCM_*`, `SMTP_*`, `OTEL_ENABLED=true`) and set `NODE_ENV=production`.
- Connect a DLT-registered Indian SMS provider if SMS OTP delivery is needed (currently `SMS_PROVIDER=mock`).
- Define data retention, user data export/deletion, and return logistics policies.
