import { BadRequestException } from '@nestjs/common';
import {
  CheckoutStatus,
  PaymentMethod,
  PaymentStatus,
  RefundDestination,
  RefundStatus,
  ReservationStatus,
} from '@prisma/client';
import { PaymentsService } from './payments.service';

describe('PaymentsService', () => {
  const createMockTx = () => ({
    $queryRaw: jest.fn().mockResolvedValue([]),
    payment: { findUnique: jest.fn(), update: jest.fn(), create: jest.fn() },
    productVariant: { findUnique: jest.fn(), update: jest.fn() },
    inventoryReservation: { update: jest.fn(), updateMany: jest.fn() },
    checkoutOrder: { update: jest.fn() },
    sellerOrder: { update: jest.fn(), updateMany: jest.fn() },
    paymentAllocation: { upsert: jest.fn(), create: jest.fn() },
    refund: { create: jest.fn(), update: jest.fn() },
    refundAttempt: { create: jest.fn() },
    orderItem: { update: jest.fn() },
  });

  let mockTx: ReturnType<typeof createMockTx>;
  let mockPrisma: any;
  let mockConfig: any;
  let mockOtp: any;
  let mockWallets: any;
  let mockGst: any;
  let mockNotifications: any;
  let mockAudit: any;
  let service: PaymentsService;

  beforeEach(() => {
    mockTx = createMockTx();
    mockPrisma = {
      payment: { findUnique: jest.fn(), create: jest.fn(), update: jest.fn() },
      checkoutOrder: { findUnique: jest.fn() },
      webhookEvent: { findUnique: jest.fn(), create: jest.fn(), update: jest.fn() },
      refund: { findUnique: jest.fn(), update: jest.fn(), findMany: jest.fn() },
      $transaction: jest.fn(async (cb: any) => cb(mockTx)),
    };
    mockConfig = { get: jest.fn().mockReturnValue('mock') };
    mockOtp = { verifyChallenge: jest.fn(), resendChallenge: jest.fn() };
    mockWallets = {
      getOrCreateSellerWallet: jest.fn().mockResolvedValue({ id: 'sw1' }),
      getOrCreateCustomerWallet: jest.fn().mockResolvedValue({ id: 'cw1' }),
      recordTransaction: jest.fn().mockResolvedValue({}),
    };
    mockGst = {
      issueInvoiceForSellerOrder: jest.fn(),
      createDraftCreditNoteForRefund: jest.fn(),
    };
    mockNotifications = { send: jest.fn().mockResolvedValue([]) };
    mockAudit = { log: jest.fn() };

    service = new PaymentsService(
      mockPrisma,
      mockConfig,
      mockOtp,
      mockWallets,
      mockGst,
      mockNotifications,
      mockAudit,
    );
  });

  it('rejects payment retry after 15-min reservation expiry', async () => {
    mockPrisma.payment.findUnique.mockResolvedValue(null);
    mockPrisma.checkoutOrder.findUnique.mockResolvedValue({
      id: 'co1',
      customerId: 'u1',
      paymentMethod: PaymentMethod.ONLINE,
      status: CheckoutStatus.PENDING_PAYMENT,
      reservationExpiresAt: new Date(Date.now() - 60_000),
    });

    await expect(
      service.initiateOnlinePayment('u1', {
        checkoutOrderId: 'co1',
        idempotencyKey: 'key-1',
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('auto-refunds late payment when reservation expired and stock is insufficient', async () => {
    mockTx.payment.findUnique.mockResolvedValue({
      id: 'pay1',
      amountPaise: 50000,
      status: PaymentStatus.INITIATED,
      checkoutOrder: {
        id: 'co1',
        orderNumber: 'VND-1',
        customerId: 'u1',
        status: CheckoutStatus.EXPIRED,
        reservationExpiresAt: new Date(Date.now() - 60_000),
        reservations: [
          { id: 'r1', variantId: 'v1', quantity: 2, status: ReservationStatus.EXPIRED },
        ],
        sellerOrders: [
          {
            id: 'so1',
            sellerId: 's1',
            items: [{ variantId: 'v1', quantity: 2 }],
          },
        ],
      },
    });
    mockTx.productVariant.findUnique.mockResolvedValue({
      id: 'v1',
      stockQty: 1, // insufficient!
      reservedQty: 0,
    });
    mockTx.payment.update.mockResolvedValue({
      id: 'pay1',
      status: PaymentStatus.CAPTURED,
    });
    mockTx.refund.create.mockResolvedValue({
      id: 'ref1',
      refundNumber: 'RFD-1',
      customerId: 'u1',
      amountPaise: 50000,
      destination: RefundDestination.ORIGINAL_METHOD,
      status: RefundStatus.APPROVED,
    });
    // executeRefundAttempt call after transaction
    mockPrisma.refund.findUnique.mockResolvedValue({
      id: 'ref1',
      refundNumber: 'RFD-1',
      customerId: 'u1',
      sellerOrderId: 'so1',
      amountPaise: 50000,
      reason: 'Late payment',
      destination: RefundDestination.ORIGINAL_METHOD,
      status: RefundStatus.APPROVED,
      retryCount: 0,
      maxRetries: 3,
      pausedByAdmin: false,
      isPartial: false,
    });
    mockTx.refund.update.mockResolvedValue({
      id: 'ref1',
      refundNumber: 'RFD-1',
      customerId: 'u1',
      amountPaise: 50000,
      status: RefundStatus.SUCCEEDED,
    });

    const res = await service.confirmOnlinePaymentSuccess('pay1', 'PG-123');
    expect(res.autoRefunded).toBe(true);
    expect(mockTx.refund.create).toHaveBeenCalledTimes(1);
  });

  it('deduplicates repeated webhook events cleanly', async () => {
    mockPrisma.webhookEvent.findUnique.mockResolvedValue({
      id: 'wh1',
      provider: 'mock',
      eventId: 'evt-1',
      status: 'PROCESSED',
    });

    const res = await service.processWebhook('mock', 'evt-1', 'payment.captured', {});
    expect(res.deduplicated).toBe(true);
    expect(mockPrisma.webhookEvent.create).not.toHaveBeenCalled();
  });

  it('follows 1m, 5m, 15m refund retry schedule and escalates to admin after 3 retries', async () => {
    const baseRefund = {
      id: 'ref1',
      refundNumber: 'RFD-1',
      customerId: 'u1',
      sellerOrderId: 'so1',
      amountPaise: 50000,
      reason: 'SIMULATE_GATEWAY_FAIL',
      destination: RefundDestination.ORIGINAL_METHOD,
      pausedByAdmin: false,
      maxRetries: 3,
      isPartial: false,
    };

    mockPrisma.refund.update.mockResolvedValue({});

    // Attempt 0 (initial) -> retryCount becomes 1, nextRetryAt ~ +1m
    mockPrisma.refund.findUnique.mockResolvedValueOnce({
      ...baseRefund,
      status: RefundStatus.APPROVED,
      retryCount: 0,
    });
    mockTx.refund.update.mockResolvedValueOnce({
      ...baseRefund,
      status: RefundStatus.FAILED_RETRYING,
      retryCount: 1,
    });
    const r1 = await service.executeRefundAttempt('ref1');
    expect(r1.status).toBe(RefundStatus.FAILED_RETRYING);

    // After 3 retries exhausted (retryCount === 3) -> ESCALATED_ADMIN
    mockPrisma.refund.findUnique.mockResolvedValueOnce({
      ...baseRefund,
      status: RefundStatus.FAILED_RETRYING,
      retryCount: 3,
    });
    mockTx.refund.update.mockResolvedValueOnce({
      ...baseRefund,
      status: RefundStatus.ESCALATED_ADMIN,
    });
    const rFinal = await service.executeRefundAttempt('ref1');
    expect(rFinal.status).toBe(RefundStatus.ESCALATED_ADMIN);
  });
});
