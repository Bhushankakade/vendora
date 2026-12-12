import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';

describe('Vendora Marketplace E2E', () => {
  let app: INestApplication;

  beforeAll(async () => {
    process.env.REDIS_ENABLED = 'false'; // Keep BullMQ timer off during deterministic E2E run
    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await app.init();
  });

  afterAll(async () => {
    if (app) {
      await app.close();
    }
  });

  it('/api/v1/health (GET) reports database UP', async () => {
    const res = await request(app.getHttpServer()).get('/api/v1/health');
    expect(res.status).toBe(200);
    expect(res.body.details.database.status).toBe('up');
  });

  it('/api/v1/metrics (GET) exposes Prometheus metrics', async () => {
    const res = await request(app.getHttpServer()).get('/api/v1/metrics');
    expect(res.status).toBe(200);
    expect(res.text).toContain('process_cpu');
  });

  it('covers multi-seller checkout, GST PDF/XLSX exports, refunds, credit-note revision, COD OTP, storage upload, password reset & RBAC', async () => {
    const server = app.getHttpServer();
    const suffix = Date.now().toString(36);

    // 1. Admin login
    const adminLogin = await request(server)
      .post('/api/v1/auth/login')
      .send({ email: 'admin@vendora.in', password: 'Admin@Vendora123' })
      .expect(201);
    const adminToken = adminLogin.body.accessToken as string;

    // 2. Register Seller A (Maharashtra), Seller B (Karnataka), and Customer
    const registerUser = async (name: string, email: string) => {
      const r = await request(server)
        .post('/api/v1/auth/register')
        .send({
          email,
          password: 'Password@123',
          fullName: name,
          phone: `+9198${Math.floor(10000000 + Math.random() * 89999999)}`,
        })
        .expect(201);
      return r.body;
    };

    const sellerAReg = await registerUser(
      'Seller A',
      `seller-a-${suffix}@vendora.in`,
    );
    const sellerBReg = await registerUser(
      'Seller B',
      `seller-b-${suffix}@vendora.in`,
    );
    const custReg = await registerUser('Customer', `cust-${suffix}@vendora.in`);
    const custToken = custReg.accessToken as string;
    expect(custReg.verificationOtp?.devOtp).toBeDefined();

    // Verify customer email with OTP issued on registration
    await request(server)
      .post('/api/v1/auth/otp/verify')
      .set('Authorization', `Bearer ${custToken}`)
      .send({
        target: `cust-${suffix}@vendora.in`,
        code: custReg.verificationOtp.devOtp,
      })
      .expect(201);

    // RBAC check: customer cannot hit admin endpoints
    await request(server)
      .get('/api/v1/admin/analytics')
      .set('Authorization', `Bearer ${custToken}`)
      .expect(403);

    // 3. File storage upload & retrieval check
    const uploadRes = await request(server)
      .post('/api/v1/storage/upload?folder=products')
      .set('Authorization', `Bearer ${sellerAReg.accessToken}`)
      .attach('file', Buffer.from('fake-png-bytes'), {
        filename: 'earbuds.png',
        contentType: 'image/png',
      })
      .expect(201);
    expect(uploadRes.body.fileUrl).toContain('/api/v1/storage/files/products/');
    await request(server).get(uploadRes.body.fileUrl).expect(200);

    // 4. Onboard & approve Seller A & Seller B
    const onboardSeller = async (token: string, email: string, name: string) => {
      const apply = await request(server)
        .post('/api/v1/sellers/apply')
        .set('Authorization', `Bearer ${token}`)
        .send({
          sellerType: 'BUSINESS',
          businessName: name,
          legalName: `${name} Pvt Ltd`,
          panNumber: 'ABCDE1234F',
          gstin: '27ABCDE1234F1Z5',
          bankAccountJson: { accountNo: '1234567890', ifsc: 'HDFC0001234' },
        })
        .expect(201);

      const approve = await request(server)
        .post(`/api/v1/admin/sellers/${apply.body.id}/approve`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({})
        .expect(201);

      const login = await request(server)
        .post('/api/v1/auth/login')
        .send({ email, password: 'Password@123' })
        .expect(201);

      return {
        sellerId: apply.body.id as string,
        spaceId: approve.body.commerceSpaces[0].id as string,
        token: login.body.accessToken as string,
      };
    };

    const sellerA = await onboardSeller(
      sellerAReg.accessToken,
      `seller-a-${suffix}@vendora.in`,
      `Store A ${suffix}`,
    );
    const sellerB = await onboardSeller(
      sellerBReg.accessToken,
      `seller-b-${suffix}@vendora.in`,
      `Store B ${suffix}`,
    );

    // Set Seller B space state to Karnataka to test IGST vs CGST/SGST
    await request(server)
      .patch(`/api/v1/sellers/me/spaces/${sellerB.spaceId}`)
      .set('Authorization', `Bearer ${sellerB.token}`)
      .send({ state: 'Karnataka' })
      .expect(200);

    // 5. Fetch category & tax category
    const catsRes = await request(server).get('/api/v1/catalog/categories').expect(200);
    const subCatId = catsRes.body[0].children[0].id as string;
    const taxRes = await request(server).get('/api/v1/catalog/tax-categories').expect(200);
    const taxCatId = taxRes.body.find((t: any) => t.gstRateBps === 1800).id as string;

    // 6. Create & approve products for Seller A & Seller B
    const createApprovedProduct = async (
      token: string,
      spaceId: string,
      sku: string,
      name: string,
      pricePaise: number,
      stockQty: number,
    ) => {
      const prod = await request(server)
        .post('/api/v1/catalog/products')
        .set('Authorization', `Bearer ${token}`)
        .send({
          commerceSpaceId: spaceId,
          categoryId: subCatId,
          taxCategoryId: taxCatId,
          name,
          description: 'Test product description',
          images: [{ url: uploadRes.body.fileUrl, isPrimary: true }],
          variants: [{ sku, title: 'Default', pricePaise, stockQty }],
        })
        .expect(201);

      await request(server)
        .patch(`/api/v1/admin/products/${prod.body.id}/moderate`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ status: 'APPROVED' })
        .expect(200);

      return {
        productId: prod.body.id as string,
        variantId: prod.body.variants[0].id as string,
      };
    };

    const prodA = await createApprovedProduct(
      sellerA.token,
      sellerA.spaceId,
      `SKUA-${suffix}`,
      `Earbuds A ${suffix}`,
      118000,
      10,
    );

    // Public Customer Shops storefront check
    const shopsRes = await request(server)
      .get(`/api/v1/shops?q=Store A ${suffix}`)
      .expect(200);
    expect(shopsRes.body.items.length).toBeGreaterThanOrEqual(1);

    const shopDetail = await request(server)
      .get(`/api/v1/shops/${sellerA.spaceId}`)
      .expect(200);
    expect(shopDetail.body.products.some((p: any) => p.id === prodA.productId)).toBe(
      true,
    );
    const prodB = await createApprovedProduct(
      sellerB.token,
      sellerB.spaceId,
      `SKUB-${suffix}`,
      `Case B ${suffix}`,
      59000,
      2,
    );

    // Cross-tenant isolation: Seller A cannot update Seller B's product
    await request(server)
      .patch(`/api/v1/catalog/products/${prodB.productId}`)
      .set('Authorization', `Bearer ${sellerA.token}`)
      .send({ name: 'Hijacked' })
      .expect(403);

    // 7. Customer address in Maharashtra
    const addrRes = await request(server)
      .post('/api/v1/users/me/addresses')
      .set('Authorization', `Bearer ${custToken}`)
      .send({
        recipientName: 'Customer One',
        phone: '+919876543210',
        line1: '101 MG Road',
        city: 'Pune',
        state: 'Maharashtra',
        postalCode: '411001',
        isDefault: true,
      })
      .expect(201);
    const addressId = addrRes.body.id as string;

    // 8. Unified multi-seller cart + checkout (Seller A intra-state + Seller B inter-state)
    await request(server)
      .post('/api/v1/cart/items')
      .set('Authorization', `Bearer ${custToken}`)
      .send({ variantId: prodA.variantId, quantity: 2 })
      .expect(201);

    await request(server)
      .post('/api/v1/cart/items')
      .set('Authorization', `Bearer ${custToken}`)
      .send({ variantId: prodB.variantId, quantity: 1 })
      .expect(201);

    const checkoutRes = await request(server)
      .post('/api/v1/orders/checkout')
      .set('Authorization', `Bearer ${custToken}`)
      .send({ addressId, paymentMethod: 'ONLINE' })
      .expect(201);

    const checkoutOrder = checkoutRes.body.checkoutOrder;
    expect(checkoutOrder.sellerOrders).toHaveLength(2);
    const soA = checkoutOrder.sellerOrders.find(
      (s: any) => s.sellerId === sellerA.sellerId,
    );
    const soB = checkoutOrder.sellerOrders.find(
      (s: any) => s.sellerId === sellerB.sellerId,
    );
    // Intra-state CGST+SGST vs Inter-state IGST check
    expect(soA.items[0].cgstPaise).toBeGreaterThan(0);
    expect(soA.items[0].igstPaise).toBe(0);
    expect(soB.items[0].igstPaise).toBeGreaterThan(0);
    expect(soB.items[0].cgstPaise).toBe(0);

    // 9. Initiate & capture payment (idempotent)
    const payInit = await request(server)
      .post('/api/v1/payments/initiate')
      .set('Authorization', `Bearer ${custToken}`)
      .send({ checkoutOrderId: checkoutOrder.id, idempotencyKey: `idem-${suffix}` })
      .expect(201);

    await request(server)
      .post(`/api/v1/payments/${payInit.body.id}/mock-capture`)
      .set('Authorization', `Bearer ${custToken}`)
      .send({})
      .expect(201);

    // 10. Seller A delivers with Delivery OTP resend + verify; post-shipment cancel blocked
    await request(server)
      .patch(`/api/v1/orders/seller-orders/${soA.id}/status`)
      .set('Authorization', `Bearer ${sellerA.token}`)
      .send({ status: 'CONFIRMED' })
      .expect(200);

    await request(server)
      .patch(`/api/v1/orders/seller-orders/${soA.id}/status`)
      .set('Authorization', `Bearer ${sellerA.token}`)
      .send({
        status: 'SHIPPED',
        courierName: 'Delhivery',
        trackingNumber: `DLV-${suffix}`,
      })
      .expect(200);

    // Customer direct cancellation must fail after shipment (PRD §4.4 / §5.5)
    await request(server)
      .post(`/api/v1/orders/seller-orders/${soA.id}/cancel`)
      .set('Authorization', `Bearer ${custToken}`)
      .send({ reason: 'Changed mind' })
      .expect(400);

    await request(server)
      .patch(`/api/v1/orders/seller-orders/${soA.id}/status`)
      .set('Authorization', `Bearer ${sellerA.token}`)
      .send({ status: 'OUT_FOR_DELIVERY' })
      .expect(200);

    const resendDelivery = await request(server)
      .post(`/api/v1/orders/seller-orders/${soA.id}/resend-delivery-otp`)
      .set('Authorization', `Bearer ${sellerA.token}`)
      .expect(201);

    await request(server)
      .post(`/api/v1/orders/seller-orders/${soA.id}/verify-delivery-otp`)
      .set('Authorization', `Bearer ${sellerA.token}`)
      .send({ code: resendDelivery.body.devDeliveryOtp })
      .expect(201);

    // 11. Partial refund on Seller A -> draft credit note -> seller rejects -> admin revises -> seller approves
    const refundReq = await request(server)
      .post('/api/v1/payments/refunds')
      .set('Authorization', `Bearer ${custToken}`)
      .send({
        sellerOrderId: soA.id,
        reason: 'One unit defective',
        destination: 'VENDORA_WALLET',
        items: [{ orderItemId: soA.items[0].id, quantity: 1 }],
      })
      .expect(201);

    const refundDone = await request(server)
      .post(`/api/v1/admin/refunds/${refundReq.body.id}/review`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ approve: true })
      .expect(201);
    expect(refundDone.body.status).toBe('SUCCEEDED');

    const custWallet = await request(server)
      .get('/api/v1/wallets/customer/me')
      .set('Authorization', `Bearer ${custToken}`)
      .expect(200);
    expect(custWallet.body.wallet.availablePaise).toBe(soA.items[0].unitPricePaise);

    const cnsRes = await request(server)
      .get('/api/v1/gst/credit-notes')
      .set('Authorization', `Bearer ${sellerA.token}`)
      .expect(200);
    const cnId = cnsRes.body[0].id as string;

    await request(server)
      .post(`/api/v1/gst/credit-notes/${cnId}/review`)
      .set('Authorization', `Bearer ${sellerA.token}`)
      .send({ approve: false, rejectionReason: 'Tax split check needed' })
      .expect(201);

    await request(server)
      .post(`/api/v1/admin/credit-notes/${cnId}/revise`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ notes: 'Verified tax split' })
      .expect(201);

    const cnApproved = await request(server)
      .post(`/api/v1/gst/credit-notes/${cnId}/review`)
      .set('Authorization', `Bearer ${sellerA.token}`)
      .send({ approve: true })
      .expect(201);
    expect(cnApproved.body.status).toBe('APPROVED_ISSUED');
    expect(cnApproved.body.creditNoteNumber).toContain('CN-');

    // 12. Verify PDF & Excel GST report downloads
    const pdfRes = await request(server)
      .get('/api/v1/gst/reports/seller?format=pdf')
      .set('Authorization', `Bearer ${sellerA.token}`)
      .expect(200);
    expect(pdfRes.headers['content-type']).toContain('application/pdf');

    const xlsxRes = await request(server)
      .get('/api/v1/gst/reports/seller?format=xlsx')
      .set('Authorization', `Bearer ${sellerA.token}`)
      .expect(200);
    expect(xlsxRes.headers['content-type']).toContain(
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );

    // 13. COD flow with OTP verification + Seller B 3 failed delivery attempts -> return confirmed
    await request(server)
      .post('/api/v1/cart/items')
      .set('Authorization', `Bearer ${custToken}`)
      .send({ variantId: prodB.variantId, quantity: 1 })
      .expect(201);

    const codCheckout = await request(server)
      .post('/api/v1/orders/checkout')
      .set('Authorization', `Bearer ${custToken}`)
      .send({ addressId, paymentMethod: 'COD' })
      .expect(201);

    await request(server)
      .post(`/api/v1/payments/cod/${codCheckout.body.checkoutOrder.id}/verify-otp`)
      .set('Authorization', `Bearer ${custToken}`)
      .send({ code: codCheckout.body.devCodOtp })
      .expect(201);

    const codSoId = codCheckout.body.checkoutOrder.sellerOrders[0].id as string;
    await request(server)
      .patch(`/api/v1/orders/seller-orders/${codSoId}/status`)
      .set('Authorization', `Bearer ${sellerB.token}`)
      .send({ status: 'CONFIRMED' })
      .expect(200);
    await request(server)
      .patch(`/api/v1/orders/seller-orders/${codSoId}/status`)
      .set('Authorization', `Bearer ${sellerB.token}`)
      .send({ status: 'SHIPPED', courierName: 'BlueDart', trackingNumber: `BD-${suffix}` })
      .expect(200);

    for (let attempt = 1; attempt <= 3; attempt++) {
      await request(server)
        .post(`/api/v1/orders/seller-orders/${codSoId}/delivery-failed`)
        .set('Authorization', `Bearer ${sellerB.token}`)
        .send({ reason: `Attempt ${attempt} unreachable` })
        .expect(201);
    }

    const retRes = await request(server)
      .post(`/api/v1/orders/seller-orders/${codSoId}/confirm-return`)
      .set('Authorization', `Bearer ${sellerB.token}`)
      .send({ isSellable: true })
      .expect(201);
    expect(retRes.body.status).toBe('RETURN_CONFIRMED');

    // 14. Password reset flow
    const resetReq = await request(server)
      .post('/api/v1/auth/password-reset/request')
      .send({ email: `cust-${suffix}@vendora.in` })
      .expect(201);

    await request(server)
      .post('/api/v1/auth/password-reset/confirm')
      .send({
        email: `cust-${suffix}@vendora.in`,
        code: resetReq.body.devOtp,
        newPassword: 'NewPassword@123',
      })
      .expect(201);

    await request(server)
      .post('/api/v1/auth/login')
      .send({ email: `cust-${suffix}@vendora.in`, password: 'NewPassword@123' })
      .expect(201);
  }, 30000);
});
