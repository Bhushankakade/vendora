Here is the complete, step-by-step guide to testing **everything** in the updated Vendora project—from Docker, migrations, and automated unit/E2E suites to every interactive Swagger flow, Mailpit email OTPs, Shops, file uploads, and edge cases.

---

## Phase 1: Start Infrastructure, Apply Migrations & Run Automated Tests

### Step 1: Start Docker Desktop & Containers

1. Open **Docker Desktop** from the Windows Start Menu and wait until the bottom-left says **`Engine running`**.
2. In PowerShell inside your project folder, run:
   ```powershell
   docker compose up -d postgres redis
   docker compose ps
   ```
   Verify `vendora-postgres` (`5433->5432`) and `vendora-redis` (`6379->6379`) both show **`Up (healthy)`**.

### Step 2: Apply All Migrations (Including `fcmToken`) & Seed

```powershell
npx prisma migrate deploy
npm run prisma:seed
```

- Confirms both `20261126000000_init` and `20261127000001_add_fcm_token` are applied.
- Seeds admin (`admin@vendora.in` / `Admin@Vendora123`), GST tax slabs, categories/subcategories, and default platform settings.

### Step 3: Run Build, Unit Tests & Live-DB E2E Tests

```powershell
npm run build
npm test
npm run test:e2e
```

- `npm test` verifies all 4 unit suites (`15/15` tests).
- `npm run test:e2e` runs [app.e2e-spec.ts](file:///c:/Users/kakad/OneDrive/Desktop/New%20folder/test/app.e2e-spec.ts) against live PostgreSQL, testing health, metrics, registration OTP, file upload, `/shops`, multi-seller intra/inter-state checkout, delivery OTP resend/verify, partial refund, credit-note rejection/revision, PDF/XLSX exports, COD OTP, 3 failed delivery attempts, password reset, and RBAC.

---

## Phase 2: Optional Real Provider Setup (Mailpit / Razorpay / S3 / Cloudinary / FCM)

For local testing, **Mailpit works out of the box** via Docker (`docker compose up -d postgres redis mailpit`), with web inbox at `http://localhost:8025` (and `devOtp` / `devCodOtp` / `devDeliveryOtp` appear in non-production JSON responses):

1. In [.env](file:///c:/Users/kakad/OneDrive/Desktop/New%20folder/.env) (already configured for Mailpit by default):
   ```env
   EMAIL_PROVIDER=mailpit
   SMTP_HOST=localhost
   SMTP_PORT=1025
   ```
   For production custom SMTP, set `EMAIL_PROVIDER=smtp` with `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, and `SMTP_PASS`.
2. _(Optional)_ Fill `CLOUDINARY_*` (`IMAGE_STORAGE_PROVIDER=cloudinary`), `AWS_*` (`STORAGE_PROVIDER=s3`), `RAZORPAY_*` (`PAYMENT_PROVIDER=razorpay`), or `FCM_*` (`FCM_PROVIDER=fcm`) if you want to test those live providers too.

---

## Phase 3: Full Interactive Walkthrough in Swagger UI

Start the server:

```powershell
npm run start:dev
```

Check:

- Health: `http://localhost:3000/api/v1/health` (`"database": { "status": "up" }`)
- Metrics: `http://localhost:3000/api/v1/metrics`
- Swagger UI: `http://localhost:3000/api/docs`

> **Swagger Auth Tip:** After calling `/auth/login` or `/auth/register`, copy `accessToken`, click **`Authorize`**, paste only the token, and click **Authorize**. Swap tokens whenever switching between **Admin**, **Seller**, and **Customer**.

### Step 1: Admin Login

- **`POST /api/v1/auth/login`**:
  ```json
  { "email": "admin@vendora.in", "password": "Admin@Vendora123" }
  ```
- Save `accessToken` as **Admin Token**.

### Step 2: Register Seller Account & Verify Email OTP (Mailpit)

1. **`POST /api/v1/auth/register`**:
   ```json
   {
     "email": "seller1@vendora.in",
     "password": "Password@123",
     "fullName": "Rahul Seller",
     "phone": "+919811111111"
   }
   ```
   - Check your **Mailpit inbox** (`http://localhost:8025`) for the verification OTP email (or grab `verificationOtp.devOtp` from the response).
2. Authorize with the Seller's `accessToken` and verify email:
   - **`POST /api/v1/auth/otp/verify`**:
     ```json
     { "target": "seller1@vendora.in", "code": "<6-digit-otp>" }
     ```

### Step 3: Upload Seller KYC File & Onboard Seller

1. **`POST /api/v1/storage/upload?folder=kyc`** → attach a `.pdf`, `.png`, or `.jpg` file → copy returned `fileUrl`.
2. **`POST /api/v1/sellers/apply`**:
   ```json
   {
     "sellerType": "BUSINESS",
     "businessName": "Rahul Electronics",
     "legalName": "Rahul Electronics Pvt Ltd",
     "panNumber": "ABCDE1234F",
     "gstin": "27ABCDE1234F1Z5",
     "bankAccountJson": { "accountNo": "123456789012", "ifsc": "HDFC0001234" },
     "documents": [{ "docType": "PAN_CARD", "fileUrl": "<fileUrl>" }]
   }
   ```
   - Copy `id` (`sellerId`). Notice `gstStatus` is `"VERIFIED"`.

### Step 4: Admin Approves Seller & Seller Logs In Again

1. Authorize with **Admin Token** → **`POST /api/v1/admin/sellers/{sellerId}/approve`** with `{}`.
   - Copy `commerceSpaces[0].id` (`spaceId`).
2. Log in again as `seller1@vendora.in` via **`POST /api/v1/auth/login`** and authorize with the new **Seller Token** (now includes `SELLER` role).

### Step 5: Upload Product Image, Create Product & Admin Approve

1. **`POST /api/v1/storage/upload?folder=products`** → upload a `.png`/`.jpg` → copy `fileUrl` (verify you can open `GET http://localhost:3000<fileUrl>`).
2. **`GET /api/v1/catalog/categories`** → copy a child subcategory `id` (e.g., `Smartphones`).
3. **`GET /api/v1/catalog/tax-categories`** → copy a GST slab `id` (e.g., `GST 18% Standard`).
4. **`POST /api/v1/catalog/products`** (Seller Token):
   ```json
   {
     "commerceSpaceId": "<spaceId>",
     "categoryId": "<subCategoryId>",
     "taxCategoryId": "<taxCategoryId>",
     "name": "Vendora Wireless Earbuds",
     "description": "ANC Bluetooth earbuds",
     "images": [{ "url": "<productImageUrl>", "isPrimary": true }],
     "variants": [
       {
         "sku": "EARBUD-BLK-01",
         "title": "Matte Black",
         "pricePaise": 118000,
         "stockQty": 10
       }
     ]
   }
   ```
   - Copy `id` (`productId`) and `variants[0].id` (`variantId`).
5. **Admin Token** → **`PATCH /api/v1/admin/products/{productId}/moderate`** with `{ "status": "APPROVED" }`.

### Step 6: Test Customer Storefront & Shops (Public)

- **`GET /api/v1/shops`** → confirm `Rahul Electronics` appears with `products: 1`.
- **`GET /api/v1/shops/{spaceId}`** → confirm the storefront returns the shop details and approved `Vendora Wireless Earbuds`.
- **`GET /api/v1/catalog/products`** & **`GET /api/v1/catalog/products/{productId}`** → confirm product & `availableQty: 10`.

### Step 7: Customer Registration, Address, Cart & Multi-Seller Checkout

1. **`POST /api/v1/auth/register`** for `customer1@vendora.in` (same login endpoint `/auth/login` later!) → authorize with **Customer Token**.
2. **`POST /api/v1/users/me/addresses`**:
   ```json
   {
     "recipientName": "Priya Customer",
     "phone": "+919822222222",
     "line1": "101 MG Road",
     "city": "Pune",
     "state": "Maharashtra",
     "postalCode": "411001",
     "isDefault": true
   }
   ```
   - Copy `id` (`addressId`).
3. **`POST /api/v1/cart/items`** → `{ "variantId": "<variantId>", "quantity": 2 }`.
4. **`POST /api/v1/orders/checkout`** → `{ "addressId": "<addressId>", "paymentMethod": "ONLINE" }`.
   - Copy `checkoutOrder.id` (`checkoutOrderId`) and `checkoutOrder.sellerOrders[0].id` (`sellerOrderId`).

### Step 8: Online Payment Capture & GST Invoice Check

1. **Customer Token** → **`POST /api/v1/payments/initiate`**:
   ```json
   {
     "checkoutOrderId": "<checkoutOrderId>",
     "idempotencyKey": "pay-001",
     "channel": "UPI"
   }
   ```
   - Copy `id` (`paymentId`).
2. **`POST /api/v1/payments/{paymentId}/mock-capture`** with `{}`.
3. **`GET /api/v1/orders/my/{checkoutOrderId}`** → copy `sellerOrders[0].invoice.id` (`invoiceId`) → view **`GET /api/v1/gst/invoices/{invoiceId}`** (verify `cgstTotalPaise` + `sgstTotalPaise` for intra-state Maharashtra).

### Step 9: Order Fulfillment, Delivery OTP Resend & Wallet Release

1. **Seller Token** → **`PATCH /api/v1/orders/seller-orders/{sellerOrderId}/status`** → `{ "status": "CONFIRMED" }`
2. **`PATCH /api/v1/orders/seller-orders/{sellerOrderId}/status`** → `{ "status": "SHIPPED", "courierName": "Delhivery", "trackingNumber": "DLV-101" }`
3. **Customer Token** → **`GET /api/v1/orders/seller-orders/{sellerOrderId}/tracking`** → verify tracking info is visible.
4. **Seller Token** → **`PATCH /api/v1/orders/seller-orders/{sellerOrderId}/status`** → `{ "status": "OUT_FOR_DELIVERY" }` (issues 2-hour Delivery OTP).
5. Test resend: **`POST /api/v1/orders/seller-orders/{sellerOrderId}/resend-delivery-otp`** → copy new `devDeliveryOtp`.
6. **`POST /api/v1/orders/seller-orders/{sellerOrderId}/verify-delivery-otp`** with `{ "code": "<devDeliveryOtp>" }`.
7. Check **`GET /api/v1/wallets/seller/me`** → `pendingPaise` is `0` and `availablePaise` reflects net earnings after commission.
8. Test withdrawal: **`POST /api/v1/wallets/seller/withdrawals`** with `{ "amountPaise": 50000 }` → **Admin Token** approves via **`POST /api/v1/admin/withdrawals/{withdrawalId}/review`** (`{ "approve": true }`).

### Step 10: Verified Review, Refund, Credit Note & PDF/Excel GST Exports

1. **Customer Token** → **`POST /api/v1/reviews`** (rating `5` on `productId` + `sellerOrderId`).
2. **Customer Token** → **`POST /api/v1/payments/refunds`**:
   ```json
   {
     "sellerOrderId": "<sellerOrderId>",
     "reason": "One unit damaged",
     "destination": "VENDORA_WALLET"
   }
   ```
3. **Admin Token** → **`POST /api/v1/admin/refunds/{refundId}/review`** with `{ "approve": true }`.
   - Verify customer wallet credited (`GET /api/v1/wallets/customer/me`) and seller wallet reconciled.
4. **Seller Token** → **`GET /api/v1/gst/credit-notes`** → reject once (`{ "approve": false, "rejectionReason": "Check tax" }`) → **Admin Token** revises (`POST /api/v1/admin/credit-notes/{id}/revise`) → **Seller Token** approves (`{ "approve": true }`).
5. Download GST reports:
   - `GET /api/v1/gst/reports/seller?format=pdf`
   - `GET /api/v1/gst/reports/seller?format=xlsx`
   - `GET /api/v1/admin/gst/reports/platform?format=csv` (Admin Token)

---

## Phase 4: Negative, Edge-Case & Background Job Checks

1. **COD OTP Flow & Lockout:** Checkout with `"paymentMethod": "COD"` → enter a wrong OTP 3 times at `POST /api/v1/payments/cod/{id}/verify-otp` to confirm lockout, or verify with `devCodOtp`.
2. **Post-Shipment Cancel Guard:** Try `POST /api/v1/orders/seller-orders/{id}/cancel` after `SHIPPED` → must return `400 Bad Request`.
3. **3 Failed Delivery Attempts:** Call `POST /api/v1/orders/seller-orders/{id}/delivery-failed` 3 times → 3rd call transitions to `RETURN_PENDING` with 48h `returnDeadlineAt` and debits failed-delivery charge → call `confirm-return` (`isSellable: true`).
4. **RBAC Isolation:** Call `GET /api/v1/admin/analytics` with a Customer token → `403 Forbidden`; try updating Seller A's product with Seller B's token → `403 Forbidden`.
5. **Password Reset:** Call `POST /api/v1/auth/password-reset/request` → check Mailpit (`http://localhost:8025`) / `devOtp` → confirm via `POST /api/v1/auth/password-reset/confirm` → log in with new password.
6. **Maintenance & GSTIN Jobs (Admin Token):**
   - `POST /api/v1/admin/jobs/run-maintenance`
   - `POST /api/v1/admin/jobs/run-gstin-reverification`
   - `GET /api/v1/admin/audit-logs` (verify sensitive actions are logged).
