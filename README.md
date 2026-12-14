# Vendora

[![Vendora CI](https://github.com/Bhushankakade/vendora/actions/workflows/ci.yml/badge.svg)](https://github.com/Bhushankakade/vendora/actions/workflows/ci.yml)

Backend API for an Indian multi-vendor e-commerce marketplace (INR currency and GST billing), built with NestJS 11, TypeScript, PostgreSQL 16, Prisma 7, and Redis / BullMQ.

The codebase is organized as a modular monolith with 20 NestJS modules, 17 controllers, 114 endpoints, 39 Prisma models, and 30 database enums.

## Live Demo

- **Swagger UI:** https://vendora-api-avz2.onrender.com/api/docs
- **Health Check:** https://vendora-api-avz2.onrender.com/api/v1/health
- **API Base URL:** `https://vendora-api-avz2.onrender.com/api/v1`
- **Seeded Admin Account:** `admin@vendora.in` / `Admin@Vendora123`

> Hosted on Render free tier with Neon PostgreSQL. If the server has been idle for 15 minutes, the first request takes around 30 to 50 seconds to wake up. Registration, COD, and delivery flows return `devOtp` in responses so all endpoints can be tested directly in Swagger.

## Architecture

![Vendora System Architecture](docs/project-flowchart-diagram.png)

Full requirements and domain rules are in [docs/PRD.md](docs/PRD.md).

## What It Does

- **Multi-seller cart and checkout:** Customers can add products from multiple sellers into one cart. Checkout groups items by store and creates one parent `CheckoutOrder` and child `SellerOrder` records inside a single database transaction.
- **Stock locking and reservations:** Checkout locks variant rows using `SELECT ... FOR UPDATE` sorted by `variantId` to prevent overselling and deadlocks, alongside a PostgreSQL `CHECK` constraint (`chk_variant_stock`). Stock is reserved for 15 minutes (`InventoryReservation`). If a payment webhook arrives after the reservation expires, stock is rechecked across all items and automatically refunded if anything is out of stock.
- **Wallets and escrow payouts:** All prices and balances are stored as integer paise (`100` paise = `1` INR) to avoid floating-point rounding issues. Online order earnings go into `pendingPaise` when captured and move to `availablePaise` after delivery OTP confirmation. Wallet movements are stored as append-only `WalletTransaction` rows with unique `idempotencyKey` values.
- **Payments, COD, and refunds:** Integrates Razorpay (`razorpay` SDK) with a local mock mode for testing, plus HMAC-SHA256 webhook verification deduplicated in `WebhookEvent`. COD orders require a 6-digit OTP (10-minute expiry, 3 max attempts). Failed gateway refunds retry after 1, 5, and 15 minutes before escalating to admin review.
- **GST billing and exports:** Extracts tax from GST-inclusive prices and calculates `CGST + SGST` (intra-state) or `IGST` (inter-state) based on store and shipping states. Generates sequential financial-year invoices (`INV-<SELLER>-<FY>-<SEQ>`), manages credit note reviews (48-hour seller review, 24-hour admin revision), and exports reports in JSON, CSV, PDF (`pdfkit`), and Excel (`exceljs`).
- **Auth and security:** Uses JWT access tokens, rotating SHA-256 refresh tokens stored in PostgreSQL, role guards (`CUSTOMER`, `SELLER`, `ADMIN`, `SUPER_ADMIN`), resource ownership checks, `helmet`, rate limiting (120 requests/minute), strict DTO validation (`whitelist` + `forbidNonWhitelisted`), and `crypto.randomInt` / `timingSafeEqual` OTP checks.
- **Background jobs and external services:** Runs scheduled BullMQ jobs on Redis (`maintenance-tick` for expired reservations/retries/SLAs and `weekly-gstin` re-verification), with a `setInterval` fallback when `REDIS_ENABLED=false`. Supports Cloudinary (images and documents), Mailpit or SMTP (`nodemailer`), and Firebase FCM (`firebase-admin`), with local mock/disk fallbacks for local development.
- **Monitoring:** Provides `/api/v1/health` (`@nestjs/terminus`), `/api/v1/metrics` (`prom-client` for Prometheus and Grafana), and OpenTelemetry tracing (`OTEL_ENABLED=true`).

## Tech Stack

- **Backend:** NestJS 11, TypeScript 5.7, Node.js 22
- **Database:** PostgreSQL 16, Prisma 7 (`@prisma/adapter-pg`, `pg`)
- **Cache & Queues:** Redis 7, BullMQ, `ioredis`
- **Auth & Validation:** Passport JWT, `bcryptjs`, `helmet`, `@nestjs/throttler`, `class-validator`
- **Payments & Exports:** `razorpay`, `pdfkit`, `exceljs`
- **Storage & Messaging:** `cloudinary`, `multer`, `nodemailer`, `firebase-admin`
- **Infra & Testing:** Docker, Docker Compose, Nginx, Prometheus, Grafana, OpenTelemetry, GitHub Actions, Jest, Supertest

## Modules (`src/modules/`)

- `auth`, `users`: Registration, login, JWT refresh rotation, OTP verification, password reset, user profiles, and addresses.
- `sellers`: Seller onboarding (PAN, GSTIN, KYC docs), approval/rejection flow, multiple commerce spaces, and payout bank details.
- `shops`, `catalog`, `storage`: Public storefront endpoints (`/shops`), 2-level categories, GST slabs, variant inventory, product moderation, and file uploads.
- `cart`, `orders`, `coupons`, `reviews`: Multi-seller cart, atomic checkout, 15-minute stock holds, delivery OTPs, 3-attempt failed delivery handling, 48-hour return SLA, discounts, verified-purchase reviews, and disputes.
- `payments`, `wallets`, `gst`: Razorpay/mock checkout, COD OTP, webhooks, refunds with retries, append-only wallet ledger, withdrawal approvals, GST invoices, credit notes, and tax exports.
- `notifications`, `mail`, `jobs`, `audit`, `settings`, `admin`, `health`: Multi-language notifications (`EN`, `HI`, `MR`) with 9 AM to 9 PM 1/day promo limits, email dispatch, BullMQ workers, `AuditLog` tracking, platform config, admin actions, and health/metrics routes.

## Project Structure

```text
.
├── .github/workflows/ci.yml      # CI workflow (Postgres, Redis, Prisma, build, Jest)
├── docs/
│   ├── PRD.md                    # Product specification and business rules
│   └── project-flowchart-diagram.png
├── infra/
│   ├── nginx/nginx.conf          # Reverse proxy config
│   └── prometheus/prometheus.yml # Prometheus scrape config
├── prisma/
│   ├── migrations/               # Database migrations
│   ├── schema.prisma             # 39 models and 30 enums
│   └── seed.ts                   # Admin, GST slabs, categories, and default settings
├── src/
│   ├── common/                   # Guards, decorators, filters, interceptors, utils
│   ├── modules/                  # 20 NestJS feature modules
│   ├── observability/            # OpenTelemetry setup
│   ├── prisma/                   # PrismaService with @prisma/adapter-pg
│   ├── app.module.ts
│   └── main.ts
├── test/
│   ├── app.e2e-spec.ts           # Live DB lifecycle and concurrency tests
│   └── all-endpoints.e2e-spec.ts # API endpoint coverage tests
├── Dockerfile
├── docker-compose.yml
└── .env.example
```

## Setup and Running Locally

### 1. Start PostgreSQL, Redis, and Mailpit

```bash
docker compose up -d postgres redis mailpit
```

Optional Docker services:

```bash
docker compose --profile observability up -d prometheus grafana
docker compose --profile proxy up -d nginx
```

### 2. Create Environment File

```bash
cp .env.example .env
```

Default settings work locally in mock mode. Verification emails go to Mailpit (`http://localhost:8025`), and dev OTPs are returned in non-production API responses. Add provider keys in `.env` if you want to connect live Razorpay, Cloudinary, Firebase FCM, or SMTP.

### 3. Install Packages, Run Migrations, and Seed

```bash
npm install
npx prisma generate
npx prisma migrate deploy
npm run prisma:seed
```

### 4. Start the Server

```bash
npm run start:dev
```

- API base URL: `http://localhost:3000/api/v1`
- Swagger UI: `http://localhost:3000/api/docs`
- Mailpit web inbox: `http://localhost:8025`
- Health check: `http://localhost:3000/api/v1/health`
- Prometheus metrics: `http://localhost:3000/api/v1/metrics`

### Seeded Admin Login

- Email: `admin@vendora.in`
- Password: `Admin@Vendora123`

## Tests

```bash
# Compile TypeScript
npm run build

# Run unit tests (4 suites, 15 tests)
npm test

# Run E2E tests (requires PostgreSQL running with migrations applied)
npm run test:e2e
```

## More Documentation

- [Product Requirements (PRD)](docs/PRD.md)
- [Local & Swagger Testing Guide](testing.md)
- [Environment Variables Template](.env.example)
