# Vendora — Multi-Vendor E-Commerce Marketplace Backend

[![Vendora CI](https://github.com/Bhushankakade/vendora-/actions/workflows/ci.yml/badge.svg)](https://github.com/Bhushankakade/vendora-/actions/workflows/ci.yml)
![NestJS](https://img.shields.io/badge/NestJS-11-E0234E?logo=nestjs&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-5.7-3178C6?logo=typescript&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-16-4169E1?logo=postgresql&logoColor=white)
![Prisma](https://img.shields.io/badge/Prisma-7.10-2D3748?logo=prisma&logoColor=white)
![Redis](https://img.shields.io/badge/Redis%20%2B%20BullMQ-7-DC382D?logo=redis&logoColor=white)
![Docker](https://img.shields.io/badge/Docker-Ready-2496ED?logo=docker&logoColor=white)

**Vendora** is a production-structured multi-vendor e-commerce marketplace backend built for India (`INR` / `paise`, Indian GST compliance) as a **NestJS Modular Monolith** backed by **PostgreSQL 16**, **Prisma 7**, and **Redis / BullMQ**.

Designed with strong concurrency safety, financial auditability, and modular domain boundaries, the codebase spans **20 NestJS modules**, **17 controllers**, **114 REST API endpoints**, **39 Prisma models**, and **30 database enums**.

---

## System Architecture

![Vendora System Architecture](docs/project-flowchart-diagram.png)

> Full specification & domain rules: [docs/PRD.md](docs/PRD.md)

---

## Key Engineering & System Design Highlights

- **Deadlock-Free Concurrency & Overselling Prevention**
  - Multi-seller checkout executes inside PostgreSQL interactive transactions (`$transaction`) using **pessimistic row-level locks (`SELECT ... FOR UPDATE`)** sorted deterministically by `variantId` to prevent race conditions and deadlocks ([`orders.service.ts`](src/modules/orders/orders.service.ts)).
  - Enforced at the storage layer with a PostgreSQL `CHECK` constraint (`chk_variant_stock`: `stockQty >= 0 AND reservedQty >= 0 AND reservedQty <= stockQty`).
  - **15-minute inventory reservations** (`InventoryReservation`): if a payment webhook arrives after expiration, Vendora atomically rechecks live stock across all items and triggers an automatic full refund if any SKU lacks stock.

- **Append-Only Financial Ledger & Two-Bucket Escrow Wallets**
  - All monetary amounts use integer **`paise`** (integer arithmetic) to avoid floating-point rounding drift ([`financial.util.ts`](src/common/utils/financial.util.ts)).
  - Immutable `WalletTransaction` ledger enforced with unique `idempotencyKey` constraints and row-level locking ([`wallets.service.ts`](src/modules/wallets/wallets.service.ts)).
  - Prepaid seller earnings land in `pendingPaise` upon payment capture and settle into `availablePaise` only after **delivery OTP verification**; withdrawal holds reverse cleanly if rejected by admin.

- **Idempotent Payments, COD OTPs & Refund Retry Backoff**
  - Supports Razorpay (`razorpay` SDK) and a local mock adapter, plus HMAC-SHA256 webhook verification (`x-razorpay-signature` / `x-vendora-signature`) deduplicated via `WebhookEvent(provider, eventId)` ([`payments.service.ts`](src/modules/payments/payments.service.ts)).
  - COD checkout protection with 6-digit OTPs (10-minute TTL, max 3 attempts, max 3 resends).
  - Automatic stepped refund retries (**1m → 5m → 15m**) logged in `RefundAttempt`, escalating to `ESCALATED_ADMIN` with pause/resume/manual-resolution admin controls.

- **Indian GST Compliance & Document Generation**
  - Extracts GST from GST-inclusive prices and splits tax into **CGST + SGST** (intra-state) or **IGST** (inter-state) by comparing `CommerceSpace.state` vs shipping `state`.
  - Generates immutable seller-specific **Indian financial-year (`YYYY-YY`) sequential invoices** (`INV-<SELLER>-<FY>-<SEQ>`) and draft **credit notes** with `48h` seller review and `24h` admin revision SLAs ([`gst.service.ts`](src/modules/gst/gst.service.ts)).
  - Exports seller and platform GST reports in **JSON**, **CSV**, **PDF** (`pdfkit`), and **Excel `.xlsx`** (`exceljs`).

- **Security, RBAC & Cryptographic OTPs**
  - Global `ThrottlerGuard` (120 req/min), `JwtAuthGuard`, `RolesGuard` (`CUSTOMER`, `SELLER`, `ADMIN`, `SUPER_ADMIN`), resource-ownership checks, `helmet`, strict `ValidationPipe` (`whitelist`, `forbidNonWhitelisted`, `transform`), and `AllExceptionsFilter`.
  - Rotating SHA-256 refresh tokens stored in PostgreSQL and `crypto.randomInt` + `crypto.timingSafeEqual` OTP challenges ([`otp.util.ts`](src/common/utils/otp.util.ts)).

- **Background Workers, Cloud Integrations & Observability**
  - **BullMQ + Redis** repeatable jobs (`maintenance-tick` for expired reservations/SLAs/refund retries/deferred promos, `weekly-gstin` re-verification) with automatic in-process `setInterval` fallback when `REDIS_ENABLED=false` ([`jobs.service.ts`](src/modules/jobs/jobs.service.ts)).
  - Pluggable storage (**Cloudinary** images, **AWS S3** documents, local fallback), **Mailpit / SMTP** (`nodemailer`), **Firebase FCM** push notifications, and localized (`EN` / `HI` / `MR`) notifications respecting a 9 AM–9 PM local timezone 1/day promotional cap.
  - Built-in `/api/v1/health` (`@nestjs/terminus`), `/api/v1/metrics` (`prom-client`), **OpenTelemetry** auto-instrumentation (`OTEL_ENABLED=true`), and Docker Compose **Nginx + Prometheus + Grafana** profiles.

---

## Tech Stack

| Layer | Technology |
|---|---|
| **Framework & Language** | NestJS 11 (`@nestjs/common` `11.2.x`), TypeScript `5.7`, Node.js `22` |
| **Database & ORM** | PostgreSQL `16`, Prisma `7.10.1` (`@prisma/adapter-pg`, `pg`, Prisma Migrate) |
| **Queue & Cache** | Redis `7`, BullMQ (`@nestjs/bullmq`, `ioredis`) with in-process fallback |
| **Auth & Security** | JWT (`@nestjs/jwt`, `passport-jwt`), `bcryptjs`, `helmet`, `@nestjs/throttler`, `class-validator` |
| **Payments & Tax Docs** | `razorpay`, `pdfkit`, `exceljs` |
| **Storage, Email & Push** | `@aws-sdk/client-s3`, `cloudinary`, `multer`, `nodemailer` (Mailpit/SMTP), `firebase-admin` (FCM) |
| **Observability** | `@nestjs/terminus`, `prom-client`, `@opentelemetry/sdk-node`, Prometheus, Grafana |
| **Infra & Testing** | Docker, Docker Compose, Nginx, GitHub Actions, Jest, Supertest |

---

## Domain Modules (`src/modules/`)

| Domain | Modules | Key Capabilities |
|---|---|---|
| **Identity & Access** | `auth`, `users`, `sellers` | Multi-role RBAC, JWT + refresh rotation, OTP verification, seller KYC onboarding & GSTIN checks |
| **Storefront & Catalog** | `shops`, `catalog`, `storage` | Public shop storefronts (`/shops`), 2-level categories, GST slabs, variant inventory, Cloudinary/S3 uploads |
| **Checkout & Fulfillment** | `cart`, `orders`, `payments`, `coupons` | Multi-seller cart, atomic checkout splitting, 15m reservations, Razorpay/COD/webhooks, delivery OTP, 3-fail SLA |
| **Finance & Tax** | `wallets`, `gst` | Append-only escrow ledger, withdrawals, FY invoices, credit-note workflows, CSV/PDF/XLSX reports |
| **Engagement & Ops** | `reviews`, `notifications`, `mail`, `jobs`, `audit`, `settings`, `admin`, `health` | Verified reviews & disputes, EN/HI/MR comms, BullMQ workers, immutable `AuditLog`, admin moderation, health/metrics |

---

## Project Structure

```text
.
├── .github/workflows/ci.yml      # GitHub Actions CI (Postgres + Redis + Prisma + Build + Jest)
├── docs/
│   ├── PRD.md                    # Full product requirements & business policies
│   └── project-flowchart-diagram.png
├── infra/
│   ├── nginx/nginx.conf          # Reverse proxy configuration
│   └── prometheus/prometheus.yml # Prometheus scrape config for /api/v1/metrics
├── prisma/
│   ├── migrations/               # SQL migrations (incl. chk_variant_stock & fcmToken)
│   ├── schema.prisma             # 39 models & 30 enums
│   └── seed.ts                   # Idempotent seed (Admin, GST slabs, categories, settings)
├── src/
│   ├── common/                   # Guards, decorators, filters, interceptors, financial & OTP utils
│   ├── modules/                  # 20 NestJS domain modules
│   ├── observability/            # OpenTelemetry NodeSDK setup
│   ├── prisma/                   # Global PrismaService with @prisma/adapter-pg pool
│   ├── app.module.ts
│   └── main.ts
├── test/
│   ├── app.e2e-spec.ts           # Live-DB lifecycle, concurrency Promise.all & RBAC E2E tests
│   └── all-endpoints.e2e-spec.ts # Full 114-endpoint API coverage suite
├── Dockerfile                    # Multi-stage production container build
├── docker-compose.yml            # postgres, redis, mailpit (+ proxy & observability profiles)
└── .env.example                  # All environment variables & provider switches
```

---

## Quick Start

### 1. Start Local Infrastructure (PostgreSQL, Redis & Mailpit)

```bash
docker compose up -d postgres redis mailpit
```

> Optional observability & proxy stacks:
> - `docker compose --profile observability up -d prometheus grafana` (Prometheus `:9090`, Grafana `:3001`)
> - `docker compose --profile proxy up -d nginx` (Nginx `:80`)

### 2. Configure Environment

```bash
cp .env.example .env
```

*(Mock/sandbox defaults work out of the box—local email OTPs appear in Mailpit at `http://localhost:8025`, and dev OTPs are returned in non-production API responses. Fill keys in `.env` to enable live Razorpay, AWS S3, Cloudinary, Firebase FCM, or custom SMTP.)*

### 3. Install, Generate Prisma Client, Migrate & Seed

```bash
npm install
npx prisma generate
npx prisma migrate deploy
npm run prisma:seed
```

### 4. Start the Application

```bash
npm run start:dev
```

- **API Base URL:** `http://localhost:3000/api/v1`
- **Swagger / OpenAPI Docs:** `http://localhost:3000/api/docs`
- **Mailpit Web Inbox:** `http://localhost:8025`
- **Health Check:** `http://localhost:3000/api/v1/health`
- **Prometheus Metrics:** `http://localhost:3000/api/v1/metrics`

### Seeded Admin Credentials

- **Email:** `admin@vendora.in`
- **Password:** `Admin@Vendora123`

---

## Testing & Verification

```bash
# Typecheck & compile production bundle
npm run build

# Unit tests (financial/GST math, localized notifications & promo policy, orders/returns, payment/refund retries)
npm test

# End-to-end tests against live PostgreSQL (requires Postgres running & migrated)
npm run test:e2e
```

GitHub Actions ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) automatically runs `prisma validate`, `prisma generate`, `prisma migrate deploy`, `npm run build`, and `npm test` against fresh PostgreSQL 16 and Redis 7 service containers on every push/PR to `main` and `develop`.

---

## Additional Guides

- [Product Requirements Document (PRD)](docs/PRD.md)
- [Step-by-Step Local & Swagger Testing Guide](testing.md)
- [Environment Configuration Template](.env.example)
