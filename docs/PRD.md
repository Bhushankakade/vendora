# VENDORA
## Product Requirements Document (PRD — Updated Implementation Baseline)

**Product:** Vendora  
**Product type:** Multi-vendor e-commerce marketplace (Backend API)  
**Architecture:** Modular Monolith (NestJS + TypeScript)  
**Initial market:** India  
**Default currency:** INR (₹, stored as integer paise)  
**Document status:** Updated to reflect implemented codebase, verified schema/migrations, and active integrations  
**Purpose:** Product, architecture, API, database, and engineering reference

---

# 1. Product Overview

Vendora is a multi-vendor e-commerce marketplace backend built as a **Modular Monolith** using **NestJS**, **TypeScript**, **PostgreSQL**, **Prisma 7**, and **Redis/BullMQ**.

Customers register under a unified account model, browse approved seller shops (`CommerceSpace`s) and catalog products, combine items from multiple sellers into one cart, execute an all-or-nothing checkout in INR, pay online or via OTP-verified Cash on Delivery (COD), track deliveries, verify delivery via OTP, cancel pre-shipment orders, request full or partial refunds, write verified-purchase reviews, and view GST invoices/credit notes.

Sellers apply as individuals or businesses, undergo onboarding and admin approval, automatically receive an initial commerce space (and can create additional spaces), manage products, images, and variant-level stock, process seller-specific orders with manual courier tracking, handle delivery/return workflows, track earnings in an append-only wallet, and request withdrawals.

Administrators operate the marketplace via role-based permissions and audit-logged workflows: approving sellers and products, configuring commissions, COD limits, and failed-delivery policies, reviewing flagged GSTIN logs, managing refunds, withdrawals, credit-note revisions, coupons, reviews, disputes, GST reports, and background maintenance jobs.

---

# 2. User Accounts and Roles

## 2.1 Common user account

- Vendora uses **one common user account model** (`User` + `UserRole`).
- A single user may hold multiple roles (`CUSTOMER`, `SELLER`, `ADMIN`, `SUPER_ADMIN`).
- Every newly registered user (`POST /api/v1/auth/register`) receives the `CUSTOMER` role by default.
- Customer, Seller, and Admin all authenticate through the shared login endpoint (`POST /api/v1/auth/login`).
- `SELLER` access is granted upon admin approval of a seller onboarding application.
- `ADMIN` / `SUPER_ADMIN` roles are granted via seeded super-admin or `POST /api/v1/admin/users/:userId/roles`.
- Authorization enforces both role guards (`RolesGuard`) and resource ownership checks across all customer, seller, and admin endpoints.

## 2.2 Authentication, OTP & Password Reset

- JWT access tokens (`JWT_ACCESS_SECRET`, default `15m`) paired with opaque SHA-256-hashed rotating refresh tokens stored in PostgreSQL (`7d` TTL).
- Registration (`POST /api/v1/auth/register`) automatically creates a 6-digit `AUTH_VERIFY` OTP challenge (SHA-256 hashed, 10-minute TTL, max 3 attempts, max 3 resends) and emails it via **Mailpit / SMTP** (`MailService`).
- Contact verification (`POST /api/v1/auth/otp/request`, `POST /api/v1/auth/otp/verify`) and password reset (`POST /api/v1/auth/password-reset/request`, `POST /api/v1/auth/password-reset/confirm`) use the same OTP engine and revoke active refresh tokens on reset.
- In non-production environments (`NODE_ENV !== 'production'`), `devOtp` is returned for local/Swagger testing without requiring live email delivery.

---

# 3. Customer & Storefront Requirements

Customers can:
- Manage profile, preferred notification language (`EN`, `HI`, `MR`), and delivery addresses (`/api/v1/users/me*`).
- **Browse Shops (Storefronts):**
  - Search/list active approved seller commerce spaces (`GET /api/v1/shops`).
  - View a shop's storefront details, COD support, GST status, and approved products (`GET /api/v1/shops/:slugOrId`).
- **Browse Catalog:**
  - List 2-level categories/subcategories (`GET /api/v1/catalog/categories`) and GST tax categories (`GET /api/v1/catalog/tax-categories`).
  - Search approved products (`GET /api/v1/catalog/products`) and view product/variant availability (`GET /api/v1/catalog/products/:id`).
- Manage a unified multi-seller cart (`/api/v1/cart*`).
- Place all-or-nothing multi-seller checkouts (`POST /api/v1/orders/checkout`), view orders (`GET /api/v1/orders/my`, `GET /api/v1/orders/my/:id`), and view delivery tracking (`GET /api/v1/orders/seller-orders/:id/tracking`).
- Cancel eligible seller orders before shipment (`POST /api/v1/orders/seller-orders/:id/cancel`).
- Request full or partial refunds (`/api/v1/payments/refunds`) and track refund retry attempts.
- Write verified-purchase reviews (`POST /api/v1/reviews`) and raise disputes (`POST /api/v1/reviews/disputes`).
- View invoices (`GET /api/v1/gst/invoices/:id`), credit notes (`GET /api/v1/gst/credit-notes`), and Vendora customer wallet (`GET /api/v1/wallets/customer/me`).
- Manage notification preferences and register Firebase FCM tokens (`/api/v1/notifications/preferences`).

## 3.1 Multi-seller cart and all-or-nothing checkout

- One cart may contain variants from multiple commerce spaces and sellers.
- Checkout runs inside a PostgreSQL transaction using deterministic row-level locks (`SELECT ... FOR UPDATE` ordered by `variantId`) to prevent deadlocks and overselling.
- If any item is unapproved, inactive, or lacks `stockQty - reservedQty >= quantity`, the entire checkout fails cleanly (`409` / `400`) with zero partial orders or reservations created.
- A successful checkout groups items by `commerceSpaceId`, creating one parent `CheckoutOrder` and one child `SellerOrder` per commerce space.
- One parent `Payment` covers the checkout, with seller-specific `PaymentAllocation` records tracking commission and net seller share.
- Each `SellerOrder` maintains an independent lifecycle while `CheckoutOrder` aggregates overall status (`CONFIRMED`, `PARTIALLY_COMPLETED`, `COMPLETED`, `CANCELLED`, `EXPIRED`).

## 3.2 Inventory reservation (15 minutes)

- Checkout creates `InventoryReservation` records (`ACTIVE`) and increments `ProductVariant.reservedQty` for **15 minutes** (`RESERVATION_TTL_MINUTES`).
- Successful payment or COD OTP verification confirms reservations (`CONFIRMED`) and decrements both `reservedQty` and `stockQty`.
- Payment retries (`POST /api/v1/payments/initiate`) are permitted only within the original 15-minute `reservationExpiresAt` deadline; retrying does not extend the window.
- Expired unconfirmed checkouts are released idempotently by `releaseExpiredReservations()` (BullMQ / scheduled maintenance job), restoring `reservedQty` and cancelling child `SellerOrder`s.
- **Late payment arrival:** If payment capture arrives after reservation expiry, Vendora rechecks all required variants atomically:
  - If all items still have sufficient available stock, `stockQty` is deducted and the checkout is fulfilled.
  - If any item lacks stock, the all-or-nothing rule applies: the payment is recorded `CAPTURED` and a full `APPROVED` refund is initiated automatically.
- Backorders are not supported; out-of-stock variants cannot be added to cart or checked out.

---

# 4. Seller & Catalog Requirements

## 4.1 Onboarding and commerce spaces

- Individuals and businesses apply or resubmit using the same account (`POST /api/v1/sellers/apply`), including PAN, optional GSTIN, bank account details, and KYC document URLs.
- If GSTIN check fails, sellers may opt to continue as `UNREGISTERED` (`continueUnregisteredIfGstinFails: true`).
- Admin approval (`POST /api/v1/admin/sellers/:sellerId/approve`) grants the `SELLER` role, creates the seller's `Wallet`, and automatically creates their initial `CommerceSpace`.
- Admin rejection requires a reason; sellers can correct and resubmit without creating a new account.
- Approved sellers can create additional `CommerceSpace`s (`POST /api/v1/sellers/me/spaces`), update space details/COD settings (`PATCH /api/v1/sellers/me/spaces/:spaceId`), and update payout bank details (`PATCH /api/v1/sellers/me/bank-account`).

## 4.2 Product catalog, variants, and media storage

- Each `Product` belongs to exactly one `CommerceSpace`, one subcategory (`Category` with `parentId`), and one `TaxCategory`.
- Variants (`ProductVariant`) store unique `sku`, `title`, JSON `attributes`, GST-inclusive `pricePaise`, `stockQty`, and `reservedQty`.
- New products enter `PENDING` moderation and require admin approval (`APPROVED`) before appearing in public `/shops` or `/catalog/products` endpoints.
- Sellers can list own products (`GET /api/v1/catalog/seller/products`), update products (`PATCH /api/v1/catalog/products/:id`), add variants (`POST /api/v1/catalog/products/:id/variants`), update variant stock/price (`PATCH /api/v1/catalog/variants/:variantId`), and manage images (`POST/DELETE /api/v1/catalog/products/:id/images`).
- **Media & File Storage (`StorageModule`):** `POST /api/v1/storage/upload` supports multipart uploads (`jpeg`, `png`, `webp`, `pdf`, 10 MB max) backed by:
  - **Cloudinary** (`IMAGE_STORAGE_PROVIDER=cloudinary`) for images
  - **AWS S3** (`STORAGE_PROVIDER=s3`) for KYC/dispute documents and files
  - **Local disk** (`STORAGE_PROVIDER=local`) fallback served via `GET /api/v1/storage/files/:folder/:filename`

## 4.3 Order fulfillment, delivery OTP, and failed deliveries

- Sellers manage only their own `SellerOrder`s (`GET /api/v1/orders/seller`).
- Permitted status transitions (`PATCH /api/v1/orders/seller-orders/:id/status`): `CONFIRMED`, `PACKED`, `SHIPPED` (requires `courierName` and `trackingNumber`), `OUT_FOR_DELIVERY` (issues 2-hour Delivery OTP), and `CANCELLED`.
- **Delivery OTP:** Valid for **2 hours**, max **3** incorrect attempts, max **3** resends (`POST /api/v1/orders/seller-orders/:id/resend-delivery-otp`). Verification (`POST /api/v1/orders/seller-orders/:id/verify-delivery-otp`) marks `DELIVERED`, confirms COD cash collection if COD, and releases net earnings to the seller's available wallet.
- **Failed Delivery Policy:** Sellers may record up to **3** failed delivery attempts (`POST /api/v1/orders/seller-orders/:id/delivery-failed`). On the 3rd failure, the order auto-cancels to `RETURN_PENDING`, sets a **48-hour** return confirmation deadline, and applies the configured failed-delivery charge (`FAILED_DELIVERY_CHARGE_PAISE`, seller-borne by default).
- Seller return confirmation (`POST /api/v1/orders/seller-orders/:id/confirm-return`) restores `stockQty` only if `isSellable === true` and triggers automatic prepaid refund + draft credit note.
- Overdue returns (> 48 hours) are escalated to `RETURN_ESCALATED` with an auto-created `Dispute` for admin resolution (`POST /api/v1/admin/orders/:sellerOrderId/resolve-return`).

---

# 5. Payment, COD, and Refund Requirements

## 5.1 Payment methods & gateway integration

- **Currency:** INR only (`paise` integers).
- **Online Payments:** Supports UPI, cards, net banking, and wallets via **Razorpay** (`PAYMENT_PROVIDER=razorpay` using official `razorpay` SDK) or **mock** sandbox (`PAYMENT_PROVIDER=mock`).
- **Webhooks (`POST /api/v1/payments/webhooks`):** Verifies `x-razorpay-signature` or `x-vendora-signature` (HMAC-SHA256) and deduplicates events via unique `WebhookEvent(provider, eventId)`.

## 5.2 Cash on Delivery (COD)

- Admin configures global COD enabled/disabled and maximum COD order value (`PATCH /api/v1/admin/settings/cod`, default ₹10,000 / `1000000` paise).
- COD can also be disabled per seller or per commerce space.
- COD checkouts require customer 6-digit OTP verification (`POST /api/v1/payments/cod/:checkoutOrderId/verify-otp`): **10-minute** validity, max **3** attempts, max **3** resends (`POST /api/v1/payments/cod/:checkoutOrderId/resend-otp`).
- If the 15-minute inventory reservation expires before COD verification completes, the order expires and inventory is released.

## 5.3 Cancellation and refunds

- Customers can cancel directly only before `SHIPPED` (`PENDING_CONFIRMATION`, `CONFIRMED`, `PACKED`). Post-shipment cancellations are rejected and must use the refund workflow.
- Full and partial item-level refunds (`POST /api/v1/payments/refunds`) support `ORIGINAL_METHOD` (via Razorpay/mock) or `VENDORA_WALLET` (instant customer wallet credit).
- Admin approves or rejects refunds (`POST /api/v1/admin/refunds/:refundId/review`), can pause/resume retries (`POST /api/v1/admin/refunds/:refundId/pause`), and can manually resolve escalated refunds (`POST /api/v1/admin/refunds/:refundId/resolve`).
- **Automatic Retry Schedule:** Failed gateway refund attempts log `RefundAttempt` and retry automatically at **1 minute, 5 minutes, and 15 minutes** (max 3 retries), then escalate to `ESCALATED_ADMIN`.
- Successful refunds reconcile the seller's wallet (`REFUND_DEBIT`) idempotently and trigger localized refund status notifications.

---

# 6. Commissions, Wallets, and Financial Operations

- Commission rate resolution order: `Seller.commissionRateBps` → `Category.commissionRateBps` → platform default (`1000` bps / 10%).
- Seller and customer wallets (`Wallet`) use an **append-only, idempotent ledger** (`WalletTransaction` with unique `idempotencyKey` and row-level `FOR UPDATE` locking).
- Prepaid seller earnings credit `pendingPaise` at payment capture and move to `availablePaise` upon delivery OTP verification. COD earnings credit `availablePaise` upon delivery OTP cash collection.
- Sellers request withdrawals from `availablePaise` (`POST /api/v1/wallets/seller/withdrawals`), creating a `WITHDRAWAL_HOLD` debit pending admin approval (`POST /api/v1/admin/withdrawals/:withdrawalId/review`); rejection reverses the hold back to `availablePaise`.
- Admin can execute audit-logged manual wallet adjustments (`POST /api/v1/admin/wallets/:walletId/adjust`).

---

# 7. Coupons, Reviews, Disputes, and Notifications

- **Coupons:** Separate admin (`PLATFORM` scope via `POST /api/v1/admin/coupons`) and seller (`SELLER`, `COMMERCE_SPACE`, `PRODUCT` scopes via `POST /api/v1/coupons/seller`) creation, proportional checkout allocation, and deactivation (`PATCH /api/v1/coupons/:id/deactivate`).
- **Reviews & Disputes:** Verified-purchase enforcement (requires `SellerOrder.status === DELIVERED` for the product), admin review moderation (`PATCH /api/v1/admin/reviews/:reviewId/moderate`), and dispute filing/listing/resolution.
- **Notifications & Localization (`EN`, `HI`, `MR`):**
  - Channels: `IN_APP`, `EMAIL` (**Mailpit / SMTP**), `PUSH` (**Firebase FCM**), and `SMS` (zero-cost dev/mock OTP logger; paid Twilio removed per project cost policy).
  - Promotional policy: opt-in required, max **1** promotional notification per customer per local calendar day, delivered only between **9:00 AM and 9:00 PM** in the customer's timezone (out-of-window promos defer to the next 9:00 AM slot). Mandatory transactional notifications bypass promo limits.

---

# 8. GST, Invoicing, and Credit Notes

**Legal/Tax Disclaimer:** GST workflows, numbering, classifications, and reporting in Vendora are software implementations of planning requirements and must be validated by a qualified Indian GST professional before production launch.

- **GSTIN Lifecycle:** Supports `VERIFIED` and `UNREGISTERED` sellers, periodic weekly GSTIN re-verification (`runWeeklyGstinReverification`), admin review of flagged logs (`POST /api/v1/admin/gstin-logs/:logId/review`), and seller notifications on issues.
- **Tax Calculation:** Product prices are GST-inclusive; checkout extracts taxable value and splits intra-state (`CGST` + `SGST`) vs inter-state (`IGST`) by comparing `CommerceSpace.state` and shipping address `state`.
- **Invoices (`Invoice`):** Immutable once issued; one invoice per `SellerOrder` with seller-specific, Indian financial-year (`YYYY-YY`, April–March) sequential numbering (`INV-<SELLER>-<FY>-<SEQ>`).
- **Credit Notes (`CreditNote`):** Draft created automatically on approved refunds with a **48-hour** seller review window (`POST /api/v1/gst/credit-notes/:id/review`). Seller rejection sends it to admin (**24-hour** SLA) for revision (`POST /api/v1/admin/credit-notes/:creditNoteId/revise`); overdue drafts escalate to `ESCALATED_ADMIN`.
- **GST Reports:** Seller (`GET /api/v1/gst/reports/seller`) and Platform (`GET /api/v1/admin/gst/reports/platform`) reports exportable in **`json`**, **`csv`**, **`pdf`** (`pdfkit`), and **`xlsx`** (`exceljs`).

---

# 9. Architecture & Technology Stack

| Area | Implemented Technology |
|---|---|
| Backend framework | NestJS 11 (Modular Monolith) |
| Language | TypeScript 5.7 |
| Database | PostgreSQL 16 (Docker Compose port `5433:5432`) |
| ORM & Migrations | Prisma 7 (`prisma@7.10.1`, `@prisma/adapter-pg`, Prisma Migrate) |
| Cache & Queues | Redis 7 + BullMQ (`@nestjs/bullmq`, `bullmq`) with in-process fallback |
| File Storage | AWS S3 (`@aws-sdk/client-s3`) + local disk fallback |
| Image Storage | Cloudinary (`cloudinary`) + local disk fallback |
| Email | Mailpit (local dev) / SMTP (`nodemailer`) |
| Push Notifications | Firebase FCM (`firebase-admin`) |
| SMS / OTP | Dev/Mock OTP logger (`SMS_PROVIDER=mock`, no paid SMS dependency) |
| Payments | Razorpay (`razorpay`) + mock sandbox + HMAC webhooks |
| Reports | `pdfkit@0.15.2` (PDF), `exceljs` (XLSX), CSV, JSON |
| API Docs & Validation | Swagger (`/api/docs`), `class-validator`, `class-transformer` |
| Security | Helmet, CORS, `@nestjs/throttler`, JWT + rotating refresh tokens, RBAC |
| Observability | `@nestjs/terminus` (`/health`), `prom-client` (`/metrics`), OpenTelemetry (`@opentelemetry/sdk-node`) |
| Infra & CI/CD | Docker Compose (`name: vendora`), `Dockerfile`, Nginx, Prometheus, Grafana, GitHub Actions |

## Backend Modules (`src/modules/`)
`auth`, `users`, `sellers`, `shops`, `catalog`, `cart`, `orders`, `payments`, `wallets`, `coupons`, `reviews`, `gst`, `storage`, `mail`, `notifications`, `audit`, `settings`, `jobs`, `admin`, `health`.

---

# 10. Database & Verification Status

- **Prisma Schema:** [prisma/schema.prisma](file:///c:/Users/kakad/OneDrive/Desktop/New%20folder/prisma/schema.prisma) defines **39 models** and 25 enums.
- **Migrations:**
  - `20261126000000_init`: Core marketplace schema + `chk_variant_stock` `CHECK` constraint (`stockQty >= 0 AND reservedQty >= 0 AND reservedQty <= stockQty`).
  - `20261127000001_add_fcm_token`: Adds `fcmToken` to `NotificationPreference`.
- **Verification:**
  - `npx prisma validate`, `npx prisma generate`, `npm run build` — **Passing**
  - `npm test` (unit suites: financial/GST, notifications/localization/promo policy, checkout/delivery/returns, payments/retries) — **Passing (`4/4` suites, `15/15` tests)**
  - `npm run test:e2e` ([test/app.e2e-spec.ts](file:///c:/Users/kakad/OneDrive/Desktop/New%20folder/test/app.e2e-spec.ts)) — Verified passing against Docker PostgreSQL prior to the final `fcmToken` migration & provider updates; re-run `npx prisma migrate deploy && npm run test:e2e` after starting Docker Desktop.

---

# 11. Pre-Production Validation Checklist

Before production launch:
- Validate Indian GST rules, invoice/credit-note numbering, HSN mappings, and authorized GSTN verification API with a qualified Indian CA/GST practitioner.
- Configure production secrets and live keys (`JWT_ACCESS_SECRET`, `RAZORPAY_*`, `AWS_*`, `CLOUDINARY_*`, `FCM_*`, `SMTP_*`, `OTEL_ENABLED=true`) and set `NODE_ENV=production`.
- Attach a real Indian SMS DLT provider if SMS OTP delivery is required in production (currently zero-cost `SMS_PROVIDER=mock`).
- Finalize data-retention, privacy export/deletion, and return-logistics policies.
