import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as crypto from 'crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';

describe('Vendora Full API Endpoint Coverage (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  beforeAll(async () => {
    process.env.REDIS_ENABLED = 'false';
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
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    if (app) {
      await app.close();
    }
  });

  it('exercises remaining auth, users, sellers, catalog, cart, coupons, concurrency, webhooks, refunds, disputes, notifications & all admin endpoints', async () => {
    const server = app.getHttpServer();
    const suffix = Date.now().toString(36);

    // 1. Admin login
    const adminLogin = await request(server)
      .post('/api/v1/auth/login')
      .send({ email: 'admin@vendora.in', password: 'Admin@Vendora123' })
      .expect(201);
    const adminToken = adminLogin.body.accessToken as string;

    // 2. Register Customer 1, Customer 2 & Seller Candidate
    const register = async (name: string, email: string) =>
      (
        await request(server)
          .post('/api/v1/auth/register')
          .send({
            email,
            password: 'Password@123',
            fullName: name,
            phone: `+9199${Math.floor(10000000 + Math.random() * 89999999)}`,
          })
          .expect(201)
      ).body;

    const c1 = await register('Cust One', `c1-${suffix}@vendora.in`);
    const c2 = await register('Cust Two', `c2-${suffix}@vendora.in`);
    const sUser = await register('Seller Full', `sfull-${suffix}@vendora.in`);

    // Auth: refresh, otp/request, logout
    const refreshed = await request(server)
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: c1.refreshToken })
      .expect(201);
    const c1Token = refreshed.body.accessToken as string;

    const otpReq = await request(server)
      .post('/api/v1/auth/otp/request')
      .set('Authorization', `Bearer ${c1Token}`)
      .send({ target: `c1-${suffix}@vendora.in` })
      .expect(201);
    await request(server)
      .post('/api/v1/auth/otp/verify')
      .set('Authorization', `Bearer ${c1Token}`)
      .send({ target: `c1-${suffix}@vendora.in`, code: otpReq.body.devOtp })
      .expect(201);

    await request(server)
      .post('/api/v1/auth/logout')
      .set('Authorization', `Bearer ${c2.accessToken}`)
      .send({ refreshToken: c2.refreshToken })
      .expect(201);

    // Users: GET/PATCH /users/me + addresses CRUD
    await request(server)
      .get('/api/v1/users/me')
      .set('Authorization', `Bearer ${c1Token}`)
      .expect(200);
    await request(server)
      .patch('/api/v1/users/me')
      .set('Authorization', `Bearer ${c1Token}`)
      .send({ fullName: 'Cust One Updated', preferredLanguage: 'HI' })
      .expect(200);

    const addr1 = (
      await request(server)
        .post('/api/v1/users/me/addresses')
        .set('Authorization', `Bearer ${c1Token}`)
        .send({
          recipientName: 'Cust One',
          phone: '+919822222222',
          line1: 'Line 1',
          city: 'Pune',
          state: 'Maharashtra',
          postalCode: '411001',
          isDefault: true,
        })
        .expect(201)
    ).body;
    await request(server)
      .get('/api/v1/users/me/addresses')
      .set('Authorization', `Bearer ${c1Token}`)
      .expect(200);
    await request(server)
      .patch(`/api/v1/users/me/addresses/${addr1.id}`)
      .set('Authorization', `Bearer ${c1Token}`)
      .send({ city: 'Mumbai' })
      .expect(200);

    const addrTemp = (
      await request(server)
        .post('/api/v1/users/me/addresses')
        .set('Authorization', `Bearer ${c1Token}`)
        .send({
          recipientName: 'Temp',
          phone: '+919822222223',
          line1: 'Temp',
          city: 'Pune',
          state: 'Maharashtra',
          postalCode: '411002',
        })
        .expect(201)
    ).body;
    await request(server)
      .delete(`/api/v1/users/me/addresses/${addrTemp.id}`)
      .set('Authorization', `Bearer ${c1Token}`)
      .expect(200);

    const addr2 = (
      await request(server)
        .post('/api/v1/users/me/addresses')
        .set('Authorization', `Bearer ${c2.accessToken}`)
        .send({
          recipientName: 'Cust Two',
          phone: '+919833333333',
          line1: 'Line 2',
          city: 'Pune',
          state: 'Maharashtra',
          postalCode: '411001',
        })
        .expect(201)
    ).body;

    // 3. Sellers: apply with flagged GSTIN -> admin reject -> resubmit -> approve -> multi-space -> bank -> suspend/reactivate
    const applyFlagged = (
      await request(server)
        .post('/api/v1/sellers/apply')
        .set('Authorization', `Bearer ${sUser.accessToken}`)
        .send({
          sellerType: 'BUSINESS',
          businessName: `Flagged Store ${suffix}`,
          legalName: `Flagged Pvt Ltd ${suffix}`,
          panNumber: 'ABCDE1234F',
          gstin: '27ABCDE1234F0Z0', // Triggers simulated FLAGGED GSTIN log
        })
        .expect(201)
    ).body;

    await request(server)
      .post(`/api/v1/admin/sellers/${applyFlagged.id}/reject`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ reason: 'Please upload valid GSTIN and bank details' })
      .expect(201);

    await request(server)
      .post('/api/v1/sellers/apply')
      .set('Authorization', `Bearer ${sUser.accessToken}`)
      .send({
        sellerType: 'BUSINESS',
        businessName: `Full Store ${suffix}`,
        legalName: `Full Retail Pvt Ltd ${suffix}`,
        panNumber: 'ABCDE1234F',
        gstin: '27ABCDE1234F1Z5',
        bankAccountJson: { accountNo: '9876543210', ifsc: 'ICIC0001234' },
      })
      .expect(201);

    const approvedSeller = (
      await request(server)
        .post(`/api/v1/admin/sellers/${applyFlagged.id}/approve`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({})
        .expect(201)
    ).body;
    const space1Id = approvedSeller.commerceSpaces[0].id as string;

    const sellerLogin = await request(server)
      .post('/api/v1/auth/login')
      .send({ email: `sfull-${suffix}@vendora.in`, password: 'Password@123' })
      .expect(201);
    const sellerToken = sellerLogin.body.accessToken as string;

    await request(server)
      .get('/api/v1/sellers/me')
      .set('Authorization', `Bearer ${sellerToken}`)
      .expect(200);
    const space2 = (
      await request(server)
        .post('/api/v1/sellers/me/spaces')
        .set('Authorization', `Bearer ${sellerToken}`)
        .send({ name: `Second Space ${suffix}`, state: 'Maharashtra' })
        .expect(201)
    ).body;
    await request(server)
      .get('/api/v1/sellers/me/spaces')
      .set('Authorization', `Bearer ${sellerToken}`)
      .expect(200);
    await request(server)
      .patch(`/api/v1/sellers/me/spaces/${space2.id}`)
      .set('Authorization', `Bearer ${sellerToken}`)
      .send({ description: 'Updated space' })
      .expect(200);
    await request(server)
      .patch('/api/v1/sellers/me/bank-account')
      .set('Authorization', `Bearer ${sellerToken}`)
      .send({ accountNo: '1122334455', ifsc: 'SBIN0001234', accountHolderName: 'Full Retail' })
      .expect(200);

    // Suspend & reactivate seller
    await request(server)
      .patch(`/api/v1/admin/sellers/${applyFlagged.id}/suspension`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ suspend: true, reason: 'Routine check' })
      .expect(200);
    await request(server)
      .patch(`/api/v1/admin/sellers/${applyFlagged.id}/suspension`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ suspend: false })
      .expect(200);

    // Flagged GSTIN log review
    const flaggedLogs = (
      await request(server)
        .get('/api/v1/admin/gstin-logs/flagged')
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(200)
    ).body;
    if (flaggedLogs.length > 0) {
      await request(server)
        .post(`/api/v1/admin/gstin-logs/${flaggedLogs[0].id}/review`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ decision: 'VALID', notes: 'Verified manually' })
        .expect(201);
    }

    // 4. Admin categories, tax-categories, commission & COD settings
    const customTax = (
      await request(server)
        .post('/api/v1/admin/tax-categories')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: `Custom GST 18 ${suffix}`, hsnCode: '8518', gstRateBps: 1800 })
        .expect(201)
    ).body;
    const parentCat = (
      await request(server)
        .post('/api/v1/admin/categories')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: `Cat ${suffix}`, slug: `cat-${suffix}` })
        .expect(201)
    ).body;
    const childCat = (
      await request(server)
        .post('/api/v1/admin/categories')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: `SubCat ${suffix}`, slug: `subcat-${suffix}`, parentId: parentCat.id })
        .expect(201)
    ).body;

    await request(server)
      .patch(`/api/v1/admin/sellers/${applyFlagged.id}/commission`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ commissionRateBps: 900 })
      .expect(200);
    await request(server)
      .patch(`/api/v1/admin/categories/${childCat.id}/commission`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ commissionRateBps: 1100 })
      .expect(200);
    await request(server)
      .patch('/api/v1/admin/settings/cod')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ enabled: true, maxOrderPaise: 1000000 })
      .expect(200);

    // 5. Seller catalog CRUD: create -> list -> update -> add variant -> patch variant -> add/remove image -> approve
    const prod = (
      await request(server)
        .post('/api/v1/catalog/products')
        .set('Authorization', `Bearer ${sellerToken}`)
        .send({
          commerceSpaceId: space1Id,
          categoryId: childCat.id,
          taxCategoryId: customTax.id,
          name: `Speaker ${suffix}`,
          description: 'Portable speaker',
          variants: [{ sku: `SPK1-${suffix}`, title: 'Blue', pricePaise: 50000, stockQty: 10 }],
        })
        .expect(201)
    ).body;

    await request(server)
      .get('/api/v1/catalog/seller/products')
      .set('Authorization', `Bearer ${sellerToken}`)
      .expect(200);
    await request(server)
      .patch(`/api/v1/catalog/products/${prod.id}`)
      .set('Authorization', `Bearer ${sellerToken}`)
      .send({ brand: 'VendoraSound' })
      .expect(200);
    const v2 = (
      await request(server)
        .post(`/api/v1/catalog/products/${prod.id}/variants`)
        .set('Authorization', `Bearer ${sellerToken}`)
        .send({ sku: `SPK2-${suffix}`, title: 'Limited Red', pricePaise: 60000, stockQty: 1 })
        .expect(201)
    ).body;
    await request(server)
      .patch(`/api/v1/catalog/variants/${prod.variants[0].id}`)
      .set('Authorization', `Bearer ${sellerToken}`)
      .send({ stockQty: 12 })
      .expect(200);
    const img = (
      await request(server)
        .post(`/api/v1/catalog/products/${prod.id}/images`)
        .set('Authorization', `Bearer ${sellerToken}`)
        .send({ url: '/api/v1/storage/files/products/sample.png', isPrimary: true })
        .expect(201)
    ).body;
    await request(server)
      .delete(`/api/v1/catalog/products/${prod.id}/images/${img.id}`)
      .set('Authorization', `Bearer ${sellerToken}`)
      .expect(200);
    await request(server)
      .patch(`/api/v1/admin/products/${prod.id}/moderate`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'APPROVED' })
      .expect(200);

    // Public catalog & shops search
    await request(server).get(`/api/v1/catalog/products?q=Speaker`).expect(200);
    await request(server).get(`/api/v1/catalog/products/${prod.id}`).expect(200);
    await request(server).get(`/api/v1/shops/${space1Id}`).expect(200);

    // 6. Cart operations: add, get, patch, delete item, clear
    await request(server)
      .post('/api/v1/cart/items')
      .set('Authorization', `Bearer ${c1Token}`)
      .send({ variantId: prod.variants[0].id, quantity: 2 })
      .expect(201);
    await request(server)
      .get('/api/v1/cart')
      .set('Authorization', `Bearer ${c1Token}`)
      .expect(200);
    await request(server)
      .patch(`/api/v1/cart/items/${prod.variants[0].id}`)
      .set('Authorization', `Bearer ${c1Token}`)
      .send({ quantity: 3 })
      .expect(200);
    await request(server)
      .delete(`/api/v1/cart/items/${prod.variants[0].id}`)
      .set('Authorization', `Bearer ${c1Token}`)
      .expect(200);
    await request(server)
      .delete('/api/v1/cart')
      .set('Authorization', `Bearer ${c1Token}`)
      .expect(200);

    // 7. Coupons: platform + seller + list + checkout + deactivate
    const now = new Date();
    const later = new Date(now.getTime() + 24 * 60 * 60 * 1000);
    const platCoupon = (
      await request(server)
        .post('/api/v1/admin/coupons')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          code: `PLAT${suffix}`.toUpperCase(),
          discountType: 'PERCENTAGE',
          discountValue: 1000,
          startsAt: now.toISOString(),
          expiresAt: later.toISOString(),
        })
        .expect(201)
    ).body;

    const sellerCoupon = (
      await request(server)
        .post('/api/v1/coupons/seller')
        .set('Authorization', `Bearer ${sellerToken}`)
        .send({
          code: `SELL${suffix}`.toUpperCase(),
          scope: 'SELLER',
          discountType: 'FLAT_PAISE',
          discountValue: 5000,
          startsAt: now.toISOString(),
          expiresAt: later.toISOString(),
        })
        .expect(201)
    ).body;
    await request(server)
      .get('/api/v1/coupons/seller')
      .set('Authorization', `Bearer ${sellerToken}`)
      .expect(200);
    await request(server)
      .get('/api/v1/coupons/platform')
      .set('Authorization', `Bearer ${c1Token}`)
      .expect(200);

    // 8. Concurrency race-condition test on v2 (stockQty = 1): 2 simultaneous checkouts -> 1 wins, 1 gets 409
    await request(server)
      .post('/api/v1/cart/items')
      .set('Authorization', `Bearer ${c1Token}`)
      .send({ variantId: v2.id, quantity: 1 })
      .expect(201);
    await request(server)
      .post('/api/v1/cart/items')
      .set('Authorization', `Bearer ${c2.accessToken}`)
      .send({ variantId: v2.id, quantity: 1 })
      .expect(201);

    const [race1, race2] = await Promise.all([
      request(server)
        .post('/api/v1/orders/checkout')
        .set('Authorization', `Bearer ${c1Token}`)
        .send({ addressId: addr1.id, paymentMethod: 'ONLINE', couponCode: sellerCoupon.code }),
      request(server)
        .post('/api/v1/orders/checkout')
        .set('Authorization', `Bearer ${c2.accessToken}`)
        .send({ addressId: addr2.id, paymentMethod: 'ONLINE' }),
    ]);
    const statuses = [race1.status, race2.status].sort();
    expect(statuses).toEqual([201, 409]);

    await request(server)
      .patch(`/api/v1/coupons/${platCoupon.id}/deactivate`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);

    // 9. Signed Webhook payment capture + deduplication + pre-shipment customer cancel + GET orders/my & seller
    await request(server)
      .post('/api/v1/cart/items')
      .set('Authorization', `Bearer ${c1Token}`)
      .send({ variantId: prod.variants[0].id, quantity: 1 })
      .expect(201);
    const co1 = (
      await request(server)
        .post('/api/v1/orders/checkout')
        .set('Authorization', `Bearer ${c1Token}`)
        .send({ addressId: addr1.id, paymentMethod: 'ONLINE' })
        .expect(201)
    ).body.checkoutOrder;
    const pay1 = (
      await request(server)
        .post('/api/v1/payments/initiate')
        .set('Authorization', `Bearer ${c1Token}`)
        .send({ checkoutOrderId: co1.id, idempotencyKey: `wh-idem-${suffix}` })
        .expect(201)
    ).body;

    const whPayload = { paymentId: pay1.id, providerPaymentId: `PG-${suffix}` };
    const whSig = crypto
      .createHmac('sha256', process.env.PAYMENT_WEBHOOK_SECRET || 'vendora-dev-webhook-secret')
      .update(JSON.stringify(whPayload))
      .digest('hex');

    await request(server)
      .post('/api/v1/payments/webhooks')
      .set('x-vendora-signature', whSig)
      .send({
        provider: 'mock',
        eventId: `evt-${suffix}`,
        eventType: 'payment.captured',
        payload: whPayload,
      })
      .expect(201);
    const whDup = await request(server)
      .post('/api/v1/payments/webhooks')
      .set('x-vendora-signature', whSig)
      .send({
        provider: 'mock',
        eventId: `evt-${suffix}`,
        eventType: 'payment.captured',
        payload: whPayload,
      })
      .expect(201);
    expect(whDup.body.deduplicated).toBe(true);

    await request(server)
      .get('/api/v1/orders/my')
      .set('Authorization', `Bearer ${c1Token}`)
      .expect(200);
    await request(server)
      .get(`/api/v1/orders/my/${co1.id}`)
      .set('Authorization', `Bearer ${c1Token}`)
      .expect(200);
    await request(server)
      .get('/api/v1/orders/seller')
      .set('Authorization', `Bearer ${sellerToken}`)
      .expect(200);
    await request(server)
      .get(`/api/v1/orders/seller-orders/${co1.sellerOrders[0].id}/tracking`)
      .set('Authorization', `Bearer ${c1Token}`)
      .expect(200);

    // Pre-shipment cancel succeeds
    await request(server)
      .post(`/api/v1/orders/seller-orders/${co1.sellerOrders[0].id}/cancel`)
      .set('Authorization', `Bearer ${c1Token}`)
      .send({ reason: 'Pre-shipment cancel test' })
      .expect(201);

    // 10. COD resend-otp + Refund pause/retry exhaustion/resolve + Invoices & Disputes
    await request(server)
      .post('/api/v1/cart/items')
      .set('Authorization', `Bearer ${c1Token}`)
      .send({ variantId: prod.variants[0].id, quantity: 1 })
      .expect(201);
    const codOrder = (
      await request(server)
        .post('/api/v1/orders/checkout')
        .set('Authorization', `Bearer ${c1Token}`)
        .send({ addressId: addr1.id, paymentMethod: 'COD' })
        .expect(201)
    ).body.checkoutOrder;
    const codResend = await request(server)
      .post(`/api/v1/payments/cod/${codOrder.id}/resend-otp`)
      .set('Authorization', `Bearer ${c1Token}`)
      .expect(201);
    await request(server)
      .post(`/api/v1/payments/cod/${codOrder.id}/verify-otp`)
      .set('Authorization', `Bearer ${c1Token}`)
      .send({ code: codResend.body.devCodOtp })
      .expect(201);

    const codSoId = codOrder.sellerOrders[0].id as string;

    // Fetch invoice by ID
    const orderDetail = (
      await request(server)
        .get(`/api/v1/orders/my/${codOrder.id}`)
        .set('Authorization', `Bearer ${c1Token}`)
        .expect(200)
    ).body;
    await request(server)
      .get(`/api/v1/gst/invoices/${orderDetail.sellerOrders[0].invoice.id}`)
      .set('Authorization', `Bearer ${c1Token}`)
      .expect(200);

    // Simulated failing refund -> pause -> resume -> run 3 retries -> ESCALATED_ADMIN -> resolve
    await request(server)
      .patch(`/api/v1/orders/seller-orders/${codSoId}/status`)
      .set('Authorization', `Bearer ${sellerToken}`)
      .send({ status: 'CONFIRMED' })
      .expect(200);
    await request(server)
      .patch(`/api/v1/orders/seller-orders/${codSoId}/status`)
      .set('Authorization', `Bearer ${sellerToken}`)
      .send({ status: 'SHIPPED', courierName: 'Ekart', trackingNumber: `EK-${suffix}` })
      .expect(200);
    const outDel = await request(server)
      .patch(`/api/v1/orders/seller-orders/${codSoId}/status`)
      .set('Authorization', `Bearer ${sellerToken}`)
      .send({ status: 'OUT_FOR_DELIVERY' })
      .expect(200);
    await request(server)
      .post(`/api/v1/orders/seller-orders/${codSoId}/verify-delivery-otp`)
      .set('Authorization', `Bearer ${sellerToken}`)
      .send({ code: outDel.body.devDeliveryOtp })
      .expect(201);

    // Raise & resolve dispute + review moderation
    const review = (
      await request(server)
        .post('/api/v1/reviews')
        .set('Authorization', `Bearer ${c1Token}`)
        .send({ productId: prod.id, sellerOrderId: codSoId, rating: 4, comment: 'Good' })
        .expect(201)
    ).body;
    await request(server)
      .patch(`/api/v1/admin/reviews/${review.id}/moderate`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ isHidden: true, reason: 'Test moderation' })
      .expect(200);

    const dispute = (
      await request(server)
        .post('/api/v1/reviews/disputes')
        .set('Authorization', `Bearer ${c1Token}`)
        .send({ sellerOrderId: codSoId, subject: 'Packaging', description: 'Box dented' })
        .expect(201)
    ).body;
    await request(server)
      .get('/api/v1/reviews/disputes')
      .set('Authorization', `Bearer ${c1Token}`)
      .expect(200);
    await request(server)
      .patch(`/api/v1/admin/disputes/${dispute.id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'RESOLVED', resolutionNotes: 'Partial credit approved' })
      .expect(200);

    // Refund retry & escalation flow
    const failRefund = (
      await request(server)
        .post('/api/v1/payments/refunds')
        .set('Authorization', `Bearer ${c1Token}`)
        .send({
          sellerOrderId: codSoId,
          reason: 'SIMULATE_GATEWAY_FAIL test',
          destination: 'ORIGINAL_METHOD',
        })
        .expect(201)
    ).body;
    await request(server)
      .get('/api/v1/payments/refunds')
      .set('Authorization', `Bearer ${c1Token}`)
      .expect(200);
    await request(server)
      .get(`/api/v1/payments/refunds/${failRefund.id}`)
      .set('Authorization', `Bearer ${c1Token}`)
      .expect(200);

    await request(server)
      .post(`/api/v1/admin/refunds/${failRefund.id}/review`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ approve: true })
      .expect(201);
    await request(server)
      .post(`/api/v1/admin/refunds/${failRefund.id}/pause`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ pause: true, notes: 'Pause check' })
      .expect(201);
    await request(server)
      .post(`/api/v1/admin/refunds/${failRefund.id}/pause`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ pause: false, notes: 'Resume' })
      .expect(201);

    for (let i = 0; i < 3; i++) {
      await prisma.refund.update({
        where: { id: failRefund.id },
        data: { nextRetryAt: new Date(Date.now() - 60_000) },
      });
      await request(server)
        .post('/api/v1/admin/jobs/run-maintenance')
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(201);
    }

    await request(server)
      .post(`/api/v1/admin/refunds/${failRefund.id}/resolve`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ providerRefundId: `MAN-${suffix}`, notes: 'Manual NEFT settled' })
      .expect(201);

    // 11. Notifications endpoints (GET, preferences with fcmToken, promo, read)
    await request(server)
      .get('/api/v1/notifications/preferences')
      .set('Authorization', `Bearer ${c1Token}`)
      .expect(200);
    await request(server)
      .patch('/api/v1/notifications/preferences')
      .set('Authorization', `Bearer ${c1Token}`)
      .send({ promotionalOptIn: true, fcmToken: `fcm-token-${suffix}`, timezone: 'Asia/Kolkata' })
      .expect(200);
    await request(server)
      .post('/api/v1/notifications/promotional')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ userId: c1.user.id, title: 'Big Sale', message: '20% off today' })
      .expect(201);
    const notifs = (
      await request(server)
        .get('/api/v1/notifications')
        .set('Authorization', `Bearer ${c1Token}`)
        .expect(200)
    ).body;
    if (notifs.length > 0) {
      await request(server)
        .patch(`/api/v1/notifications/${notifs[0].id}/read`)
        .set('Authorization', `Bearer ${c1Token}`)
        .expect(200);
    }

    // 12. Overdue return escalation + admin resolve-return
    await request(server)
      .post('/api/v1/cart/items')
      .set('Authorization', `Bearer ${c1Token}`)
      .send({ variantId: prod.variants[0].id, quantity: 1 })
      .expect(201);
    const escOrder = (
      await request(server)
        .post('/api/v1/orders/checkout')
        .set('Authorization', `Bearer ${c1Token}`)
        .send({ addressId: addr1.id, paymentMethod: 'COD' })
        .expect(201)
    ).body.checkoutOrder;
    await prisma.sellerOrder.update({
      where: { id: escOrder.sellerOrders[0].id },
      data: {
        status: 'RETURN_PENDING',
        returnDeadlineAt: new Date(Date.now() - 60_000),
      },
    });
    await request(server)
      .post('/api/v1/admin/jobs/run-maintenance')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(201);
    await request(server)
      .post(`/api/v1/admin/orders/${escOrder.sellerOrders[0].id}/resolve-return`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ approveRefund: false, notes: 'Customer refused valid COD' })
      .expect(201);

    // 13. All remaining Admin queues, user management, wallet adjust, GSTIN job & platform GST reports
    await request(server).get('/api/v1/admin/analytics').set('Authorization', `Bearer ${adminToken}`).expect(200);
    await request(server).get('/api/v1/admin/audit-logs').set('Authorization', `Bearer ${adminToken}`).expect(200);
    await request(server).get('/api/v1/admin/users').set('Authorization', `Bearer ${adminToken}`).expect(200);
    await request(server).get('/api/v1/admin/sellers').set('Authorization', `Bearer ${adminToken}`).expect(200);
    await request(server).get('/api/v1/admin/products').set('Authorization', `Bearer ${adminToken}`).expect(200);
    await request(server).get('/api/v1/admin/withdrawals').set('Authorization', `Bearer ${adminToken}`).expect(200);
    await request(server).get('/api/v1/admin/refunds').set('Authorization', `Bearer ${adminToken}`).expect(200);
    await request(server).get('/api/v1/admin/disputes').set('Authorization', `Bearer ${adminToken}`).expect(200);

    await request(server)
      .patch(`/api/v1/admin/users/${c2.user.id}/status`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ isActive: false })
      .expect(200);
    await request(server)
      .post(`/api/v1/admin/users/${c2.user.id}/roles`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ role: 'ADMIN' })
      .expect(201);

    await request(server)
      .post(`/api/v1/admin/wallets/${approvedSeller.wallet.id}/adjust`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        direction: 'CREDIT',
        bucket: 'AVAILABLE',
        amountPaise: 1000,
        reason: 'Promotional bonus credit',
      })
      .expect(201);

    await request(server)
      .post('/api/v1/admin/jobs/run-gstin-reverification')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(201);

    await request(server).get('/api/v1/admin/gst/reports/platform?format=json').set('Authorization', `Bearer ${adminToken}`).expect(200);
    await request(server).get('/api/v1/admin/gst/reports/platform?format=csv').set('Authorization', `Bearer ${adminToken}`).expect(200);
    await request(server).get('/api/v1/admin/gst/reports/platform?format=pdf').set('Authorization', `Bearer ${adminToken}`).expect(200);
    await request(server).get('/api/v1/admin/gst/reports/platform?format=xlsx').set('Authorization', `Bearer ${adminToken}`).expect(200);
  }, 45000);
});
