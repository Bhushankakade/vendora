# Vendora — Multi-Vendor E-Commerce Marketplace Backend

Modular Monolith built with **NestJS**, **TypeScript**, **PostgreSQL**, **Prisma 7**, **Redis / BullMQ**, **Swagger**, and **Prometheus**.

## Quick Start

1. **Start PostgreSQL & Redis (Docker Compose):**
   ```bash
   docker compose up -d postgres redis
   ```

2. **Install dependencies & generate Prisma client:**
   ```bash
   npm install
   npx prisma generate
   ```

3. **Apply Prisma migrations & seed initial data:**
   ```bash
   npx prisma migrate dev --name init
   npm run prisma:seed
   ```

4. **Run the API:**
   ```bash
   npm run start:dev
   ```
   - API base URL: `http://localhost:3000/api/v1`
   - Swagger UI: `http://localhost:3000/api/docs`
   - Health check: `http://localhost:3000/api/v1/health`
   - Prometheus metrics: `http://localhost:3000/api/v1/metrics`

## Seeded Admin Credentials
- Email: `admin@vendora.in`
- Password: `Admin@Vendora123`

## Architecture Modules
- `auth` & `users`: Common user account, multi-role RBAC (`CUSTOMER`, `SELLER`, `ADMIN`, `SUPER_ADMIN`), JWT refresh rotation, OTP verification (expiry, 3 attempts, 3 resends).
- `sellers`: Individual/Business onboarding, rejection & resubmission, auto-created Commerce Space, multi-space ownership, GSTIN verification & weekly re-verification.
- `catalog`: 2-level categories, GST tax categories, product moderation (`PENDING` -> `APPROVED`), variant-level inventory (`stockQty` / `reservedQty`).
- `cart` & `orders`: Unified multi-seller cart, all-or-nothing checkout, 15-minute inventory reservations, COD 10-minute OTP, seller tracking, 2-hour delivery OTP, 3-attempt delivery failure & 48-hour return SLA.
- `payments`: Online payment initiation/retry within original reservation window (Razorpay SDK + mock adapter), late-payment stock recheck & auto-refund, idempotent webhooks (`x-razorpay-signature` / `x-vendora-signature`), full/partial refunds with 1m/5m/15m retries & admin escalation.
- `wallets`: Append-only idempotent ledger, pending -> available release on delivery, withdrawal requests & admin approvals.
- `gst`: Seller-specific financial-year invoice numbering, 48h/24h credit note review workflow, GST sales/refund reports (JSON, CSV, PDF & Excel `.xlsx`).
- `storage`: Multipart file upload and retrieval via **Cloudinary** (images), **AWS S3** (documents/files), or local fallback.
- `coupons`, `reviews`, `notifications` (EN/HI/MR localization, Mailpit/SMTP email, Firebase FCM push, dev SMS OTP logger & 9AM-9PM 1/day promo policy), `audit`, `jobs` (BullMQ + Redis), `admin`, `health`, OpenTelemetry tracing (`OTEL_ENABLED=true`), and `Dockerfile`.
