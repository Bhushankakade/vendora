import { BadRequestException, ConflictException } from '@nestjs/common';
import {
  CheckoutStatus,
  PaymentMethod,
  ProductModerationStatus,
  SellerOrderStatus,
  SellerStatus,
} from '@prisma/client';
import { OrdersService } from './orders.service';

describe('OrdersService', () => {
  const createMockTx = () => ({
    $queryRaw: jest.fn().mockResolvedValue([]),
    productVariant: {
      findUnique: jest.fn(),
      update: jest.fn(),
    },
    checkoutOrder: { create: jest.fn(), update: jest.fn() },
    sellerOrder: {
      findUniqueOrThrow: jest.fn(),
      findMany: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
    },
    deliveryAttempt: { create: jest.fn() },
    walletTransaction: { create: jest.fn() },
    cartItem: { deleteMany: jest.fn() },
    couponRedemption: { create: jest.fn() },
    coupon: { update: jest.fn() },
    refund: { create: jest.fn() },
  });

  let mockTx: ReturnType<typeof createMockTx>;
  let mockPrisma: any;
  let mockSettings: any;
  let mockCoupons: any;
  let mockOtp: any;
  let mockWallets: any;
  let mockNotifications: any;
  let mockGst: any;
  let mockAudit: any;
  let service: OrdersService;

  beforeEach(() => {
    mockTx = createMockTx();
    mockPrisma = {
      address: { findUnique: jest.fn() },
      cart: { findUnique: jest.fn() },
      sellerOrder: { findUnique: jest.fn(), findMany: jest.fn() },
      checkoutOrder: { findMany: jest.fn() },
      $transaction: jest.fn(async (cb: any) => cb(mockTx)),
    };
    mockSettings = {
      getCodConfig: jest
        .fn()
        .mockResolvedValue({ enabled: true, maxOrderPaise: 1000000 }),
      getDefaultCommissionBps: jest.fn().mockResolvedValue(1000),
      getFailedDeliveryPolicy: jest
        .fn()
        .mockResolvedValue({ defaultChargePaise: 5000, borneBy: 'SELLER' }),
    };
    mockCoupons = { validateAndCalculateDiscount: jest.fn() };
    mockOtp = {
      createChallenge: jest
        .fn()
        .mockResolvedValue({ challengeId: 'c1', otpCode: '123456' }),
      verifyChallenge: jest.fn().mockResolvedValue({ challengeId: 'c1' }),
    };
    mockWallets = {
      getOrCreateSellerWallet: jest.fn().mockResolvedValue({ id: 'w1' }),
      recordTransaction: jest.fn().mockResolvedValue({}),
    };
    mockNotifications = { send: jest.fn().mockResolvedValue([]) };
    mockGst = { createDraftCreditNoteForRefund: jest.fn() };
    mockAudit = { log: jest.fn() };

    service = new OrdersService(
      mockPrisma,
      mockSettings,
      mockCoupons,
      mockOtp,
      mockWallets,
      mockNotifications,
      mockGst,
      mockAudit,
    );
  });

  it('fails entire all-or-nothing checkout if one seller variant lacks inventory', async () => {
    mockPrisma.address.findUnique.mockResolvedValue({
      id: 'addr1',
      userId: 'u1',
      state: 'Maharashtra',
      phone: '+919876543210',
    });
    mockPrisma.cart.findUnique.mockResolvedValue({
      id: 'cart1',
      userId: 'u1',
      items: [
        { variantId: 'v1', quantity: 1 },
        { variantId: 'v2', quantity: 5 },
      ],
    });

    mockTx.productVariant.findUnique
      .mockResolvedValueOnce({
        id: 'v1',
        productId: 'p1',
        sku: 'SKU1',
        title: 'M',
        pricePaise: 50000,
        stockQty: 10,
        reservedQty: 0,
        isActive: true,
        product: {
          name: 'Shirt',
          isActive: true,
          moderationStatus: ProductModerationStatus.APPROVED,
          commerceSpaceId: 'sp1',
          category: { commissionRateBps: 1000 },
          taxCategory: { hsnCode: '6109', gstRateBps: 1200 },
          commerceSpace: {
            id: 'sp1',
            name: 'Store A',
            state: 'Maharashtra',
            isActive: true,
            codEnabled: true,
            sellerId: 's1',
            seller: {
              id: 's1',
              status: SellerStatus.APPROVED,
              codEnabled: true,
              gstStatus: 'VERIFIED',
              commissionRateBps: null,
            },
          },
        },
      })
      .mockResolvedValueOnce({
        id: 'v2',
        productId: 'p2',
        sku: 'SKU2',
        title: 'L',
        pricePaise: 30000,
        stockQty: 3,
        reservedQty: 1, // available = 2 < requested 5
        isActive: true,
        product: {
          name: 'Jeans',
          isActive: true,
          moderationStatus: ProductModerationStatus.APPROVED,
          commerceSpaceId: 'sp2',
          category: { commissionRateBps: 1000 },
          taxCategory: { hsnCode: '6203', gstRateBps: 1200 },
          commerceSpace: {
            id: 'sp2',
            name: 'Store B',
            state: 'Karnataka',
            isActive: true,
            codEnabled: true,
            sellerId: 's2',
            seller: {
              id: 's2',
              status: SellerStatus.APPROVED,
              codEnabled: true,
              gstStatus: 'VERIFIED',
              commissionRateBps: null,
            },
          },
        },
      });

    await expect(
      service.checkout('u1', {
        addressId: 'addr1',
        paymentMethod: PaymentMethod.ONLINE,
      }),
    ).rejects.toThrow(ConflictException);

    expect(mockTx.checkoutOrder.create).not.toHaveBeenCalled();
  });

  it('rejects customer direct cancellation after shipment', async () => {
    mockPrisma.sellerOrder.findUnique.mockResolvedValue({
      id: 'so1',
      status: SellerOrderStatus.SHIPPED,
      checkoutOrder: { customerId: 'u1' },
    });

    await expect(service.cancelByCustomer('u1', 'so1')).rejects.toThrow(
      BadRequestException,
    );
  });

  it('auto-cancels seller order after 3rd failed delivery attempt and sets 48h return deadline', async () => {
    mockPrisma.sellerOrder.findUnique.mockResolvedValue({
      id: 'so1',
      sellerOrderNumber: 'SO-1',
      sellerId: 's1',
      status: SellerOrderStatus.OUT_FOR_DELIVERY,
      deliveryAttempts: 2,
      maxDeliveryAttempts: 3,
      seller: { id: 's1', userId: 'su1', failedDeliveryChargePaise: null },
      commerceSpace: { failedDeliveryChargePaise: null },
      items: [],
      checkoutOrder: { customer: {}, payments: [] },
    });
    mockTx.sellerOrder.update.mockImplementation(async ({ data }) => ({
      id: 'so1',
      ...data,
    }));

    const res = await service.recordFailedDeliveryAttempt(
      'su1',
      'so1',
      'Customer unreachable',
    );

    expect(res.status).toBe(SellerOrderStatus.RETURN_PENDING);
    expect(res.deliveryAttempts).toBe(3);
    expect(res.returnDeadlineAt).toBeInstanceOf(Date);
    expect(mockWallets.recordTransaction).toHaveBeenCalledTimes(1);
  });
});
