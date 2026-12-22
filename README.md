# Vendora

[![Vendora CI](https://github.com/Bhushankakade/vendora/actions/workflows/ci.yml/badge.svg)](https://github.com/Bhushankakade/vendora/actions/workflows/ci.yml)

Backend API for an Indian multi-vendor e-commerce marketplace built with NestJS 11, TypeScript, PostgreSQL 16, Prisma 7, and Redis with BullMQ. All prices and wallet balances are stored in integer paise for INR, with built-in GST invoicing and credit note workflows.

## Live Deployment

- **Swagger UI:** https://vendora-api-avz2.onrender.com/api/docs
- **Health Check:** https://vendora-api-avz2.onrender.com/api/v1/health
- **API Base URL:** `https://vendora-api-avz2.onrender.com/api/v1`
- **Seeded Admin Login:** `admin@vendora.in` with password `Admin@Vendora123`

The live server runs on Render free tier using `vendora-api` and `vendora-redis` Key Value, backed by Neon PostgreSQL. If the app has been idle for 15 minutes, the first request takes around 30 to 50 seconds to wake up. Non-production OTPs are returned as `devOtp` in responses so auth, COD, and delivery OTP flows can be tested directly in Swagger.

## Architecture

![Vendora System Architecture](docs/project-flowchart-diagram.png)

Full product requirements and business rules are in [docs/PRD.md](docs/PRD.md).

## Core Flows

- **Multi-seller cart and checkout:** Customers can add variants from multiple stores into one cart. Checkout runs inside a PostgreSQL transaction using `$transaction`, locks variant rows with `SELECT ... FOR UPDATE` ordered by `variantId` to prevent overselling and deadlocks, and splits the cart into one parent `CheckoutOrder` and separate `SellerOrder` rows per store.
- **Inventory reservations:** Checkout creates `InventoryReservation` records and increments `reservedQty` for 15 minutes, backed by the database `CHECK` constraint `chk_variant_stock`. Payment retries are allowed only before that 15-minute window expires. If a payment webhook arrives late, stock is rechecked across all items and automatically refunded if anything is out of stock.
- **Payments, COD, and refunds:** Supports Razorpay via the `razorpay` SDK and a mock sandbox mode, with HMAC-SHA256 webhook checks deduplicated via `WebhookEvent`. COD orders require a 6-digit OTP valid for 10 minutes with up to 3 attempts. Failed gateway refunds retry after 1, 5, and 15 minutes before moving to `ESCALATED_ADMIN`.
- **Escrow wallets:** All amounts use integer paise where 100 paise equals 1 INR. Wallet entries are append-only in `WalletTransaction` using unique `idempotencyKey` values. Online earnings land in `pendingPaise` at payment capture and move to `availablePaise` only after delivery OTP verification.
- **Indian GST billing and exports:** Extracts tax from GST-inclusive prices and calculates `CGST` plus `SGST` for same-state orders or `IGST` for inter-state orders. Generates immutable sequential invoices per financial year formatted as `INV-SELLERCODE-FY-SEQ`, manages 48-hour seller and 24-hour admin credit note reviews, and exports reports in JSON, CSV, PDF using `pdfkit`, and Excel using `exceljs`.
- **Auth and security:** Uses one `User` table supporting multiple roles across `CUSTOMER`, `SELLER`, `ADMIN`, and `SUPER_ADMIN`. Uses JWT access tokens, SHA-256 hashed rotating refresh tokens in PostgreSQL, `helmet`, `@nestjs/throttler` at 120 requests per minute, strict `ValidationPipe` rules, and `crypto.randomInt` with `timingSafeEqual` for OTP verification.
- **Background jobs, Redis caching, and integrations:** BullMQ on Redis runs `maintenance-tick` every minute for expired holds, refund retries, SLA escalations, and deferred promos, plus a weekly `weekly-gstin` check. When `REDIS_ENABLED` is `false`, it falls back to an in-process `setInterval` timer. `RedisCacheService` uses `ioredis` for cache-aside lookups with TTL expiry and write invalidation on categories, GST tax slabs, public shop listings, and platform settings, while inventory, checkout, and wallets stay directly in PostgreSQL. Uses Cloudinary for images and PDFs, Mailpit or SMTP via `nodemailer` for email, and Firebase FCM via `firebase-admin` for push notifications, with local fallbacks for development.
- **Monitoring:** Exposes `/api/v1/health` with `@nestjs/terminus`, `/api/v1/metrics` with `prom-client`, and optional OpenTelemetry tracing when `OTEL_ENABLED` is `true`.

## Design Notes

- **Modular monolith over microservices:** Multi-seller checkout, inventory holds, GST invoices, and wallet credits all commit together inside a single PostgreSQL ACID transaction without distributed commit overhead.
- **Deterministic row locking:** Sorting variant IDs before executing `SELECT ... FOR UPDATE` eliminates lock-order deadlocks when concurrent checkouts buy overlapping items.
- **Integer money and append-only ledger:** Storing paise as integers avoids floating-point rounding drift during GST extraction and commission splits, while `idempotencyKey` prevents duplicate wallet credits or debits on retries.
- **Graceful Redis fallback:** Scheduled maintenance falls back to `setInterval` if Redis is turned off, so local setups and tests run without extra infrastructure.

## Core Database Relations

```text
User ──< UserRole
  │
  ├──< Address
  ├─── Seller ──< CommerceSpace ──< Product ──< ProductVariant
  │                                               │
  └─── Cart ──< CartItem ─────────────────────────┘
         │
         ▼
  CheckoutOrder ──< SellerOrder ──< OrderItem
         │               │
         │               ├─── Invoice ──< CreditNote
         │               └─── DeliveryAttempt
         ▼
      Payment ──< PaymentAllocation
         │
         └─── Refund ──< RefundAttempt

Wallet ──< WalletTransaction
```

## Key API Endpoints

| Area | Method | Path | Access |
|---|---|---|---|
| Auth | `POST` | `/api/v1/auth/register` | Public |
| Auth | `POST` | `/api/v1/auth/login` | Public |
| Shops | `GET` | `/api/v1/shops` | Public |
| Catalog | `GET` | `/api/v1/catalog/products` | Public |
| Seller | `POST` | `/api/v1/sellers/apply` | Authenticated |
| Seller | `POST` | `/api/v1/catalog/products` | `SELLER` |
| Storage | `POST` | `/api/v1/storage/upload` | Authenticated |
| Cart | `POST` | `/api/v1/cart/items` | Authenticated |
| Checkout | `POST` | `/api/v1/orders/checkout` | Authenticated |
| Payments | `POST` | `/api/v1/payments/initiate` | Authenticated |
| COD | `POST` | `/api/v1/payments/cod/:checkoutOrderId/verify-otp` | Authenticated |
| Delivery | `POST` | `/api/v1/orders/seller-orders/:id/verify-delivery-otp` | `SELLER` |
| Refunds | `POST` | `/api/v1/payments/refunds` | Authenticated |
| GST | `GET` | `/api/v1/gst/invoices/:id` | Authenticated |
| GST | `GET` | `/api/v1/gst/reports/seller` | `SELLER` |
| Wallet | `GET` | `/api/v1/wallets/seller/me` | `SELLER` |
| Wallet | `POST` | `/api/v1/wallets/seller/withdrawals` | `SELLER` |
| Admin | `POST` | `/api/v1/admin/sellers/:sellerId/approve` | `ADMIN` |
| Admin | `PATCH` | `/api/v1/admin/products/:productId/moderate` | `ADMIN` |
| Admin | `POST` | `/api/v1/admin/refunds/:refundId/review` | `ADMIN` |

## Quick API Examples

Check live server and database health:

```bash
curl https://vendora-api-avz2.onrender.com/api/v1/health
```

Log in with the seeded admin account to get a JWT access token:

```bash
curl -X POST https://vendora-api-avz2.onrender.com/api/v1/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email":"admin@vendora.in","password":"Admin@Vendora123"}'
```

List approved public storefronts:

```bash
curl https://vendora-api-avz2.onrender.com/api/v1/shops
```

## Tech Stack and Repo Layout

- **Runtime:** NestJS 11, TypeScript 5.7, Node.js 22
- **Database:** PostgreSQL 16, Prisma 7 with `@prisma/adapter-pg` and `pg`, 39 models, 30 enums
- **Queues and Cache:** Redis 7, BullMQ, `ioredis`
- **External SDKs:** `razorpay`, `cloudinary`, `nodemailer`, `firebase-admin`, `pdfkit`, `exceljs`
- **DevOps and Testing:** Docker, Docker Compose, Nginx, Prometheus, Grafana, OpenTelemetry, GitHub Actions, Jest, Supertest

```text
.
├── .github/workflows/ci.yml
├── docs/
│   ├── PRD.md
│   └── project-flowchart-diagram.png
├── infra/
│   ├── nginx/nginx.conf
│   └── prometheus/prometheus.yml
├── prisma/
│   ├── migrations/
│   ├── schema.prisma
│   └── seed.ts
├── src/
│   ├── common/
│   ├── modules/
│   ├── observability/telemetry.ts
│   ├── prisma/
│   ├── redis/
│   ├── app.module.ts
│   └── main.ts
├── test/
│   ├── app.e2e-spec.ts
│   └── all-endpoints.e2e-spec.ts
├── Dockerfile
├── docker-compose.yml
└── .env.example
```

**Modules in `src/modules/`:** `auth`, `users`, `sellers`, `shops`, `catalog`, `storage`, `cart`, `orders`, `coupons`, `reviews`, `payments`, `wallets`, `gst`, `notifications`, `mail`, `jobs`, `audit`, `settings`, `admin`, `health`.

## Local Setup

### 1. Start PostgreSQL, Redis, and Mailpit

```bash
docker compose up -d postgres redis mailpit
```

Optional Docker profiles for Nginx, Prometheus, and Grafana:

```bash
docker compose --profile proxy up -d nginx
docker compose --profile observability up -d prometheus grafana
```

### 2. Configure `.env`

```bash
cp .env.example .env
```

Default settings work locally in mock mode, with emails captured by Mailpit at `http://localhost:8025` and dev OTPs included in API responses. Key variables:

| Variable | Local Default | Purpose |
|---|---|---|
| `DATABASE_URL` | `postgresql://vendora:...@localhost:5433/vendora` | PostgreSQL connection string |
| `REDIS_ENABLED`, `REDIS_HOST`, `REDIS_PORT` | `true`, `localhost`, `6379` | Enables BullMQ queues and Redis caching, or uses DB and `setInterval` fallbacks when `false` |
| `JWT_ACCESS_SECRET` | dev secret | Signing key for JWT access tokens |
| `PAYMENT_PROVIDER`, `RAZORPAY_*` | `mock` | Set `razorpay` with keys for Razorpay SDK payments |
| `STORAGE_PROVIDER`, `IMAGE_STORAGE_PROVIDER` | `local` | Set `cloudinary` with `CLOUDINARY_*` keys for cloud uploads |
| `EMAIL_PROVIDER`, `SMTP_*` | `mailpit` on `localhost:1025` | Set `smtp` with credentials for external email delivery |
| `FCM_PROVIDER`, `FCM_*` | `mock` | Set `fcm` with Firebase service account credentials for push alerts |
| `OTEL_ENABLED` | `false` | Set `true` to enable OpenTelemetry tracing |

### 3. Install Dependencies, Migrate, and Seed

```bash
npm install
npx prisma generate
npx prisma migrate deploy
npm run prisma:seed
```

### 4. Start the Dev Server

```bash
npm run start:dev
```

- **API base URL:** `http://localhost:3000/api/v1`
- **Swagger docs:** `http://localhost:3000/api/docs`
- **Mailpit inbox:** `http://localhost:8025`
- **Health check:** `http://localhost:3000/api/v1/health`
- **Prometheus metrics:** `http://localhost:3000/api/v1/metrics`

Seeded admin login is `admin@vendora.in` with password `Admin@Vendora123`.

## Build and Tests

```bash
npm run build
npm test
npm run test:e2e
```

- `npm test` runs the 5 Jest unit suites covering Redis cache behavior, GST and commission math, notification localization and promo limits, order and return flows, and payment and refund retries.
- `npm run test:e2e` runs against live PostgreSQL using `test/app.e2e-spec.ts` and `test/all-endpoints.e2e-spec.ts`. Make sure PostgreSQL is running and migrations are applied first.

## Other Docs

- [Product Requirements](docs/PRD.md)
- [Swagger and Local Testing Guide](testing.md)
- [Environment Template](.env.example)
