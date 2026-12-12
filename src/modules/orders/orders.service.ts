import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import {
  CheckoutStatus,
  DeliveryAttemptStatus,
  DisputeType,
  NotificationCategory,
  NotificationChannel,
  OtpPurpose,
  PaymentMethod,
  PaymentStatus,
  Prisma,
  ProductModerationStatus,
  ReservationStatus,
  SellerOrderStatus,
  SellerStatus,
  WalletBucket,
  WalletTxDirection,
  WalletTxType,
} from '@prisma/client';
import { VENDORA_CONSTANTS } from '../../common/constants/business.constants';
import {
  computeCommissionPaise,
  extractGstFromInclusive,
  generateReferenceCode,
} from '../../common/utils/financial.util';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { OtpService } from '../auth/otp.service';
import { CouponsService } from '../coupons/coupons.service';
import { GstService } from '../gst/gst.service';
import { NotificationsService } from '../notifications/notifications.service';
import { SettingsService } from '../settings/settings.service';
import { WalletsService } from '../wallets/wallets.service';

@Injectable()
export class OrdersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settingsService: SettingsService,
    private readonly couponsService: CouponsService,
    private readonly otpService: OtpService,
    private readonly walletsService: WalletsService,
    private readonly notificationsService: NotificationsService,
    private readonly gstService: GstService,
    private readonly auditService: AuditService,
    @Optional() private readonly moduleRef?: ModuleRef,
  ) {}

  /**
   * PRD §3.1 & §3.2: Unified all-or-nothing multi-seller checkout with 15-minute inventory reservation.
   */
  async checkout(
    userId: string,
    dto: {
      addressId: string;
      paymentMethod: PaymentMethod;
      couponCode?: string;
    },
  ) {
    const address = await this.prisma.address.findUnique({
      where: { id: dto.addressId },
    });
    if (!address || address.userId !== userId) {
      throw new BadRequestException('Invalid delivery address');
    }

    const cart = await this.prisma.cart.findUnique({
      where: { userId },
      include: { items: true },
    });
    if (!cart || cart.items.length === 0) {
      throw new BadRequestException('Cart is empty');
    }

    const codConfig = await this.settingsService.getCodConfig();
    const defaultCommissionBps =
      await this.settingsService.getDefaultCommissionBps();

    const reservationExpiresAt = new Date(
      Date.now() + VENDORA_CONSTANTS.RESERVATION_TTL_MINUTES * 60 * 1000,
    );

    const result = await this.prisma.$transaction(async (tx) => {
      // Lock all variants in deterministic ID order to prevent deadlocks
      const sortedItems = [...cart.items].sort((a, b) =>
        a.variantId.localeCompare(b.variantId),
      );

      const loadedItems: Array<{
        variant: Prisma.ProductVariantGetPayload<{
          include: {
            product: {
              include: {
                category: true;
                taxCategory: true;
                commerceSpace: { include: { seller: true } };
              };
            };
          };
        }>;
        quantity: number;
      }> = [];

      for (const item of sortedItems) {
        await tx.$queryRaw`SELECT id FROM "ProductVariant" WHERE id = ${item.variantId}::uuid FOR UPDATE`;

        const variant = await tx.productVariant.findUnique({
          where: { id: item.variantId },
          include: {
            product: {
              include: {
                category: true,
                taxCategory: true,
                commerceSpace: { include: { seller: true } },
              },
            },
          },
        });

        if (!variant || !variant.isActive || !variant.product.isActive) {
          throw new BadRequestException(
            `Item ${item.variantId} is no longer available`,
          );
        }
        if (
          variant.product.moderationStatus !== ProductModerationStatus.APPROVED
        ) {
          throw new BadRequestException(
            `Product "${variant.product.name}" is not approved for purchase`,
          );
        }
        const seller = variant.product.commerceSpace.seller;
        if (
          !variant.product.commerceSpace.isActive ||
          seller.status !== SellerStatus.APPROVED
        ) {
          throw new BadRequestException(
            `Seller store "${variant.product.commerceSpace.name}" is unavailable`,
          );
        }

        const availableQty = variant.stockQty - variant.reservedQty;
        if (availableQty < item.quantity) {
          throw new ConflictException(
            `Insufficient inventory for "${variant.product.name}" (${variant.title}). Available: ${Math.max(0, availableQty)}`,
          );
        }

        loadedItems.push({ variant, quantity: item.quantity });
      }

      // Coupon validation & proportional discount calculation
      const pricedItems = loadedItems.map(({ variant, quantity }) => ({
        productId: variant.productId,
        sellerId: variant.product.commerceSpace.sellerId,
        commerceSpaceId: variant.product.commerceSpaceId,
        lineTotalPaise: variant.pricePaise * quantity,
      }));

      let couponResult: Awaited<
        ReturnType<CouponsService['validateAndCalculateDiscount']>
      > | null = null;
      if (dto.couponCode) {
        couponResult = await this.couponsService.validateAndCalculateDiscount({
          code: dto.couponCode,
          userId,
          items: pricedItems,
        });
      }

      const subtotalPaise = pricedItems.reduce(
        (s, i) => s + i.lineTotalPaise,
        0,
      );
      const totalDiscountPaise = couponResult?.discountPaise ?? 0;
      const totalPaise = Math.max(0, subtotalPaise - totalDiscountPaise);

      // COD Eligibility Check (PRD §5.2)
      if (dto.paymentMethod === PaymentMethod.COD) {
        if (!codConfig.enabled) {
          throw new BadRequestException(
            'Cash on Delivery is currently disabled on the marketplace',
          );
        }
        if (totalPaise > codConfig.maxOrderPaise) {
          throw new BadRequestException(
            `Order total exceeds maximum COD limit of ₹${(codConfig.maxOrderPaise / 100).toFixed(2)}`,
          );
        }
        for (const { variant } of loadedItems) {
          const space = variant.product.commerceSpace;
          if (!space.codEnabled || !space.seller.codEnabled) {
            throw new BadRequestException(
              `COD is not available for store "${space.name}"`,
            );
          }
        }
      }

      // Allocate discount proportionally across eligible items
      let remainingDiscount = totalDiscountPaise;
      const itemDiscounts = new Map<string, number>();
      if (couponResult && totalDiscountPaise > 0) {
        const eligibleLoaded = loadedItems.filter(({ variant }) => {
          const c = couponResult!.coupon;
          if (c.scope === 'PLATFORM') return true;
          if (c.scope === 'SELLER') {
            return variant.product.commerceSpace.sellerId === c.sellerId;
          }
          if (c.scope === 'COMMERCE_SPACE') {
            return variant.product.commerceSpaceId === c.commerceSpaceId;
          }
          return variant.productId === c.productId;
        });
        eligibleLoaded.forEach(({ variant, quantity }, idx) => {
          const lineGross = variant.pricePaise * quantity;
          const share =
            idx === eligibleLoaded.length - 1
              ? remainingDiscount
              : Math.round(
                  (lineGross / couponResult!.eligibleSubtotalPaise) *
                    totalDiscountPaise,
                );
          const clamped = Math.min(share, remainingDiscount);
          itemDiscounts.set(variant.id, clamped);
          remainingDiscount -= clamped;
        });
      }

      // Group items by CommerceSpace (each space produces one SellerOrder)
      const bySpace = new Map<string, typeof loadedItems>();
      for (const entry of loadedItems) {
        const spaceId = entry.variant.product.commerceSpaceId;
        const group = bySpace.get(spaceId) ?? [];
        group.push(entry);
        bySpace.set(spaceId, group);
      }

      let checkoutTaxTotal = 0;
      const sellerOrdersPayload: Array<{
        sellerId: string;
        commerceSpaceId: string;
        subtotalPaise: number;
        discountPaise: number;
        taxPaise: number;
        totalPaise: number;
        commissionRateBps: number;
        commissionPaise: number;
        netSellerAmountPaise: number;
        items: Prisma.OrderItemCreateWithoutSellerOrderInput[];
      }> = [];

      for (const [spaceId, entries] of bySpace.entries()) {
        const firstSpace = entries[0].variant.product.commerceSpace;
        const seller = firstSpace.seller;
        const isInterState =
          firstSpace.state.trim().toLowerCase() !==
          address.state.trim().toLowerCase();

        let spaceSubtotal = 0;
        let spaceDiscount = 0;
        let spaceTax = 0;
        let spaceCommission = 0;
        let weightedCommissionSum = 0;
        const orderItems: Prisma.OrderItemCreateWithoutSellerOrderInput[] = [];

        for (const { variant, quantity } of entries) {
          const gross = variant.pricePaise * quantity;
          const disc = itemDiscounts.get(variant.id) ?? 0;
          const netLine = Math.max(0, gross - disc);
          const gstRateBps =
            seller.gstStatus === 'VERIFIED'
              ? variant.product.taxCategory.gstRateBps
              : 0;
          const gst = extractGstFromInclusive(
            netLine,
            gstRateBps,
            isInterState,
          );

          const rateBps =
            seller.commissionRateBps ??
            variant.product.category.commissionRateBps ??
            defaultCommissionBps;
          const itemCommission = computeCommissionPaise(netLine, rateBps);

          spaceSubtotal += gross;
          spaceDiscount += disc;
          spaceTax += gst.taxPaise;
          spaceCommission += itemCommission;
          weightedCommissionSum += rateBps * netLine;

          orderItems.push({
            product: { connect: { id: variant.productId } },
            variant: { connect: { id: variant.id } },
            productName: variant.product.name,
            variantTitle: variant.title,
            sku: variant.sku,
            hsnCode:
              variant.product.hsnCode ?? variant.product.taxCategory.hsnCode,
            quantity,
            unitPricePaise: variant.pricePaise,
            taxableValuePaise: gst.taxableValuePaise,
            gstRateBps,
            cgstPaise: gst.cgstPaise,
            sgstPaise: gst.sgstPaise,
            igstPaise: gst.igstPaise,
            taxPaise: gst.taxPaise,
            discountPaise: disc,
            lineTotalPaise: netLine,
          });
        }

        const spaceTotal = Math.max(0, spaceSubtotal - spaceDiscount);
        const effectiveCommissionBps =
          spaceTotal > 0
            ? Math.round(weightedCommissionSum / spaceTotal)
            : defaultCommissionBps;

        checkoutTaxTotal += spaceTax;
        sellerOrdersPayload.push({
          sellerId: seller.id,
          commerceSpaceId: spaceId,
          subtotalPaise: spaceSubtotal,
          discountPaise: spaceDiscount,
          taxPaise: spaceTax,
          totalPaise: spaceTotal,
          commissionRateBps: effectiveCommissionBps,
          commissionPaise: spaceCommission,
          netSellerAmountPaise: Math.max(0, spaceTotal - spaceCommission),
          items: orderItems,
        });
      }

      // Reserve inventory
      for (const { variant, quantity } of loadedItems) {
        await tx.productVariant.update({
          where: { id: variant.id },
          data: { reservedQty: { increment: quantity } },
        });
      }

      const initialStatus =
        dto.paymentMethod === PaymentMethod.COD
          ? CheckoutStatus.PENDING_COD_OTP
          : CheckoutStatus.PENDING_PAYMENT;

      const checkoutOrder = await tx.checkoutOrder.create({
        data: {
          orderNumber: generateReferenceCode('VND'),
          customerId: userId,
          shippingAddressJson: address as unknown as Prisma.InputJsonValue,
          paymentMethod: dto.paymentMethod,
          currency: VENDORA_CONSTANTS.CURRENCY,
          subtotalPaise,
          discountPaise: totalDiscountPaise,
          taxPaise: checkoutTaxTotal,
          totalPaise,
          couponCode: couponResult?.coupon.code,
          status: initialStatus,
          reservationExpiresAt,
          sellerOrders: {
            create: sellerOrdersPayload.map((so, idx) => ({
              sellerOrderNumber: `${generateReferenceCode('SO')}-${idx + 1}`,
              sellerId: so.sellerId,
              commerceSpaceId: so.commerceSpaceId,
              status: SellerOrderStatus.PENDING_CONFIRMATION,
              subtotalPaise: so.subtotalPaise,
              discountPaise: so.discountPaise,
              taxPaise: so.taxPaise,
              totalPaise: so.totalPaise,
              commissionRateBps: so.commissionRateBps,
              commissionPaise: so.commissionPaise,
              netSellerAmountPaise: so.netSellerAmountPaise,
              items: { create: so.items },
            })),
          },
          reservations: {
            create: loadedItems.map(({ variant, quantity }) => ({
              variantId: variant.id,
              quantity,
              status: ReservationStatus.ACTIVE,
              expiresAt: reservationExpiresAt,
            })),
          },
        },
        include: {
          sellerOrders: { include: { items: true } },
          reservations: true,
        },
      });

      if (couponResult) {
        await tx.couponRedemption.create({
          data: {
            couponId: couponResult.coupon.id,
            userId,
            checkoutOrderId: checkoutOrder.id,
            discountPaise: totalDiscountPaise,
          },
        });
        await tx.coupon.update({
          where: { id: couponResult.coupon.id },
          data: { usedCount: { increment: 1 } },
        });
      }

      // Clear cart
      await tx.cartItem.deleteMany({ where: { cartId: cart.id } });

      // If COD, generate 10-minute OTP challenge
      let codDevOtp: string | undefined;
      if (dto.paymentMethod === PaymentMethod.COD) {
        const otp = await this.otpService.createChallenge(
          {
            userId,
            purpose: OtpPurpose.COD_ORDER_CONFIRM,
            target: address.phone,
            referenceId: checkoutOrder.id,
            ttlMinutes: VENDORA_CONSTANTS.COD_OTP_TTL_MINUTES,
          },
          tx,
        );
        codDevOtp = otp.otpCode;
      }

      return { checkoutOrder, codDevOtp, phone: address.phone };
    });

    if (result.codDevOtp) {
      await this.notificationsService.send({
        userId,
        category: NotificationCategory.TRANSACTIONAL,
        templateKey: 'COD_OTP',
        vars: {
          orderNumber: result.checkoutOrder.orderNumber,
          otp: result.codDevOtp,
        },
        channels: [NotificationChannel.IN_APP, NotificationChannel.SMS],
        mandatory: true,
      });
    }

    return {
      checkoutOrder: result.checkoutOrder,
      ...(process.env.NODE_ENV !== 'production' && result.codDevOtp
        ? { devCodOtp: result.codDevOtp }
        : {}),
    };
  }

  /**
   * PRD §3.2 & §5.2: Idempotent expiration job that releases expired 15-min inventory reservations.
   */
  async releaseExpiredReservations(now: Date = new Date()): Promise<number> {
    const expiredOrders = await this.prisma.checkoutOrder.findMany({
      where: {
        status: {
          in: [CheckoutStatus.PENDING_PAYMENT, CheckoutStatus.PENDING_COD_OTP],
        },
        reservationExpiresAt: { lt: now },
      },
      include: { reservations: { where: { status: ReservationStatus.ACTIVE } } },
      take: 100,
    });

    let releasedCount = 0;
    for (const order of expiredOrders) {
      await this.prisma.$transaction(async (tx) => {
        const fresh = await tx.checkoutOrder.findUnique({
          where: { id: order.id },
          include: {
            reservations: { where: { status: ReservationStatus.ACTIVE } },
          },
        });
        if (
          !fresh ||
          (fresh.status !== CheckoutStatus.PENDING_PAYMENT &&
            fresh.status !== CheckoutStatus.PENDING_COD_OTP)
        ) {
          return;
        }

        const sortedRes = [...fresh.reservations].sort((a, b) =>
          a.variantId.localeCompare(b.variantId),
        );

        for (const res of sortedRes) {
          await tx.$queryRaw`SELECT id FROM "ProductVariant" WHERE id = ${res.variantId}::uuid FOR UPDATE`;
          await tx.productVariant.update({
            where: { id: res.variantId },
            data: { reservedQty: { decrement: res.quantity } },
          });
          await tx.inventoryReservation.update({
            where: { id: res.id },
            data: {
              status: ReservationStatus.EXPIRED,
              releasedAt: now,
            },
          });
        }

        await tx.checkoutOrder.update({
          where: { id: fresh.id },
          data: { status: CheckoutStatus.EXPIRED },
        });
        await tx.sellerOrder.updateMany({
          where: { checkoutOrderId: fresh.id },
          data: {
            status: SellerOrderStatus.CANCELLED,
            cancelledAt: now,
            cancelReason: 'Inventory reservation expired',
          },
        });

        releasedCount++;
      });
    }

    return releasedCount;
  }

  async listCustomerOrders(userId: string) {
    return this.prisma.checkoutOrder.findMany({
      where: { customerId: userId },
      include: {
        sellerOrders: {
          include: {
            items: true,
            commerceSpace: { select: { id: true, name: true, slug: true } },
            invoice: true,
            refunds: true,
          },
        },
        payments: true,
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async getCustomerOrderDetail(userId: string, checkoutOrderId: string) {
    const order = await this.prisma.checkoutOrder.findUnique({
      where: { id: checkoutOrderId },
      include: {
        sellerOrders: {
          include: {
            items: true,
            commerceSpace: { select: { id: true, name: true, slug: true } },
            attempts: { orderBy: { attemptNumber: 'asc' } },
            invoice: true,
            refunds: { include: { attempts: true } },
          },
        },
        payments: { include: { allocations: true } },
      },
    });
    if (!order) throw new NotFoundException('Checkout order not found');
    if (order.customerId !== userId) {
      throw new ForbiddenException('Cannot view another customer order');
    }
    return order;
  }

  async getSellerOrderTracking(userId: string, sellerOrderId: string) {
    const order = await this.prisma.sellerOrder.findUnique({
      where: { id: sellerOrderId },
      include: {
        checkoutOrder: { select: { customerId: true, orderNumber: true } },
        seller: { select: { userId: true, businessName: true } },
        attempts: { orderBy: { attemptNumber: 'asc' } },
      },
    });
    if (!order) throw new NotFoundException('Seller order not found');
    if (
      order.checkoutOrder.customerId !== userId &&
      order.seller.userId !== userId
    ) {
      throw new ForbiddenException('Not authorized to track this order');
    }
    return {
      sellerOrderId: order.id,
      sellerOrderNumber: order.sellerOrderNumber,
      status: order.status,
      courierName: order.courierName,
      trackingNumber: order.trackingNumber,
      deliveryAttempts: order.deliveryAttempts,
      maxDeliveryAttempts: order.maxDeliveryAttempts,
      outForDeliveryAt: order.outForDeliveryAt,
      deliveredAt: order.deliveredAt,
      attempts: order.attempts,
    };
  }

  async resendDeliveryOtp(userId: string, sellerOrderId: string) {
    const order = await this.getAuthorizedSellerOrder(userId, sellerOrderId);
    if (order.status !== SellerOrderStatus.OUT_FOR_DELIVERY) {
      throw new BadRequestException(
        'Order must be OUT_FOR_DELIVERY to resend delivery OTP',
      );
    }

    const addr = order.checkoutOrder.shippingAddressJson as { phone?: string };
    const target =
      addr?.phone ??
      order.checkoutOrder.customer.phone ??
      order.checkoutOrder.customer.email;

    const challenge = await this.otpService.resendChallenge({
      purpose: OtpPurpose.DELIVERY_CONFIRM,
      target,
      referenceId: order.id,
      ttlMinutes: VENDORA_CONSTANTS.DELIVERY_OTP_TTL_MINUTES,
    });

    await this.notificationsService.send({
      userId: order.checkoutOrder.customerId,
      category: NotificationCategory.TRANSACTIONAL,
      templateKey: 'DELIVERY_OTP',
      vars: {
        sellerOrderNumber: order.sellerOrderNumber,
        otp: challenge.otpCode,
      },
      channels: [NotificationChannel.IN_APP, NotificationChannel.SMS],
      mandatory: true,
    });

    return {
      challengeId: challenge.challengeId,
      expiresAt: challenge.expiresAt,
      resendCount: challenge.resendCount,
      ...(process.env.NODE_ENV !== 'production'
        ? { devDeliveryOtp: challenge.otpCode }
        : {}),
    };
  }

  async listSellerOrders(userId: string) {
    const seller = await this.prisma.seller.findUnique({ where: { userId } });
    if (!seller) throw new NotFoundException('Seller profile not found');

    return this.prisma.sellerOrder.findMany({
      where: { sellerId: seller.id },
      include: {
        items: true,
        checkoutOrder: {
          select: {
            id: true,
            orderNumber: true,
            paymentMethod: true,
            shippingAddressJson: true,
            status: true,
            createdAt: true,
          },
        },
        attempts: true,
        invoice: true,
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  private async getAuthorizedSellerOrder(userId: string, sellerOrderId: string) {
    const order = await this.prisma.sellerOrder.findUnique({
      where: { id: sellerOrderId },
      include: {
        seller: true,
        commerceSpace: true,
        items: true,
        checkoutOrder: { include: { customer: true, payments: true } },
      },
    });
    if (!order) throw new NotFoundException('Seller order not found');
    if (order.seller.userId !== userId) {
      throw new ForbiddenException('Cannot access another seller order');
    }
    return order;
  }

  async sellerUpdateOrderStatus(
    userId: string,
    sellerOrderId: string,
    dto: {
      status: 'CONFIRMED' | 'PACKED' | 'SHIPPED' | 'OUT_FOR_DELIVERY' | 'CANCELLED';
      courierName?: string;
      trackingNumber?: string;
      cancelReason?: string;
    },
  ) {
    const order = await this.getAuthorizedSellerOrder(userId, sellerOrderId);
    if (
      order.checkoutOrder.status !== CheckoutStatus.CONFIRMED &&
      order.checkoutOrder.status !== CheckoutStatus.PARTIALLY_COMPLETED
    ) {
      throw new BadRequestException(
        'Order payment/COD verification is not yet confirmed',
      );
    }

    if (dto.status === 'SHIPPED') {
      if (!dto.courierName?.trim() || !dto.trackingNumber?.trim()) {
        throw new BadRequestException(
          'Courier name and tracking number are required when marking order SHIPPED',
        );
      }
    }

    if (dto.status === 'CANCELLED') {
      return this.cancelSellerOrderInternal(
        order.id,
        userId,
        dto.cancelReason ?? 'Rejected by seller',
      );
    }

    let deliveryDevOtp: string | undefined;

    const updated = await this.prisma.$transaction(async (tx) => {
      const next = await tx.sellerOrder.update({
        where: { id: order.id },
        data: {
          status: dto.status as SellerOrderStatus,
          ...(dto.courierName ? { courierName: dto.courierName.trim() } : {}),
          ...(dto.trackingNumber
            ? { trackingNumber: dto.trackingNumber.trim() }
            : {}),
          ...(dto.status === 'OUT_FOR_DELIVERY'
            ? { outForDeliveryAt: new Date() }
            : {}),
        },
      });

      if (dto.status === 'OUT_FOR_DELIVERY') {
        const addr = order.checkoutOrder.shippingAddressJson as {
          phone?: string;
        };
        const targetPhone =
          addr?.phone ?? order.checkoutOrder.customer.phone ?? order.checkoutOrder.customer.email;
        const otp = await this.otpService.createChallenge(
          {
            userId: order.checkoutOrder.customerId,
            purpose: OtpPurpose.DELIVERY_CONFIRM,
            target: targetPhone,
            referenceId: order.id,
            ttlMinutes: VENDORA_CONSTANTS.DELIVERY_OTP_TTL_MINUTES,
          },
          tx,
        );
        deliveryDevOtp = otp.otpCode;
      }

      return next;
    });

    if (deliveryDevOtp) {
      await this.notificationsService.send({
        userId: order.checkoutOrder.customerId,
        category: NotificationCategory.TRANSACTIONAL,
        templateKey: 'DELIVERY_OTP',
        vars: {
          sellerOrderNumber: order.sellerOrderNumber,
          otp: deliveryDevOtp,
        },
        channels: [NotificationChannel.IN_APP, NotificationChannel.SMS],
        mandatory: true,
      });
    }

    return {
      sellerOrder: updated,
      ...(process.env.NODE_ENV !== 'production' && deliveryDevOtp
        ? { devDeliveryOtp: deliveryDevOtp }
        : {}),
    };
  }

  /**
   * PRD §5.3: Delivery OTP verification confirms delivery & COD cash collection, and releases seller earnings.
   */
  async verifyDeliveryOtp(userId: string, sellerOrderId: string, code: string) {
    const order = await this.getAuthorizedSellerOrder(userId, sellerOrderId);
    if (order.status !== SellerOrderStatus.OUT_FOR_DELIVERY) {
      throw new BadRequestException(
        'Order must be OUT_FOR_DELIVERY to verify delivery OTP',
      );
    }

    const addr = order.checkoutOrder.shippingAddressJson as { phone?: string };
    const target =
      addr?.phone ??
      order.checkoutOrder.customer.phone ??
      order.checkoutOrder.customer.email;

    const updated = await this.prisma.$transaction(async (tx) => {
      await this.otpService.verifyChallenge(
        {
          purpose: OtpPurpose.DELIVERY_CONFIRM,
          target,
          referenceId: order.id,
          code,
        },
        tx,
      );

      const attemptNum = order.deliveryAttempts + 1;
      await tx.deliveryAttempt.create({
        data: {
          sellerOrderId: order.id,
          attemptNumber: attemptNum,
          status: DeliveryAttemptStatus.DELIVERED,
          notes: 'Delivery OTP verified',
        },
      });

      const deliveredOrder = await tx.sellerOrder.update({
        where: { id: order.id },
        data: {
          status: SellerOrderStatus.DELIVERED,
          deliveryAttempts: attemptNum,
          deliveredAt: new Date(),
          settlementReleasedAt: new Date(),
        },
      });

      const sellerWallet = await this.walletsService.getOrCreateSellerWallet(
        order.sellerId,
        tx,
      );

      // For COD orders, delivery verification confirms cash collection and credits available balance directly
      if (order.checkoutOrder.paymentMethod === PaymentMethod.COD) {
        await tx.payment.updateMany({
          where: { checkoutOrderId: order.checkoutOrderId },
          data: { status: PaymentStatus.CAPTURED, capturedAt: new Date() },
        });
        await this.walletsService.recordTransaction(
          {
            walletId: sellerWallet.id,
            type: WalletTxType.ORDER_EARNING_RELEASE,
            direction: WalletTxDirection.CREDIT,
            bucket: WalletBucket.AVAILABLE,
            amountPaise: order.netSellerAmountPaise,
            referenceType: 'SellerOrder',
            referenceId: order.id,
            idempotencyKey: `cod-earning-release:${order.id}`,
            description: `COD delivery settled for ${order.sellerOrderNumber}`,
          },
          tx,
        );
      } else {
        // Prepaid: move netSellerAmountPaise from PENDING to AVAILABLE
        await this.walletsService.recordTransaction(
          {
            walletId: sellerWallet.id,
            type: WalletTxType.ORDER_EARNING_RELEASE,
            direction: WalletTxDirection.DEBIT,
            bucket: WalletBucket.PENDING,
            amountPaise: order.netSellerAmountPaise,
            referenceType: 'SellerOrder',
            referenceId: order.id,
            idempotencyKey: `prepaid-pending-debit:${order.id}`,
            description: `Release pending balance for ${order.sellerOrderNumber}`,
          },
          tx,
        );
        await this.walletsService.recordTransaction(
          {
            walletId: sellerWallet.id,
            type: WalletTxType.ORDER_EARNING_RELEASE,
            direction: WalletTxDirection.CREDIT,
            bucket: WalletBucket.AVAILABLE,
            amountPaise: order.netSellerAmountPaise,
            referenceType: 'SellerOrder',
            referenceId: order.id,
            idempotencyKey: `prepaid-available-credit:${order.id}`,
            description: `Available earnings for delivered ${order.sellerOrderNumber}`,
          },
          tx,
        );
      }

      await this.recomputeParentCheckoutStatus(order.checkoutOrderId, tx);

      return deliveredOrder;
    });

    return updated;
  }

  /**
   * PRD §5.4: Up to 3 delivery attempts; after 3rd failure auto-cancels and sets 48h return confirmation deadline.
   */
  async recordFailedDeliveryAttempt(
    userId: string,
    sellerOrderId: string,
    reason: string,
  ) {
    const order = await this.getAuthorizedSellerOrder(userId, sellerOrderId);
    if (
      order.status !== SellerOrderStatus.OUT_FOR_DELIVERY &&
      order.status !== SellerOrderStatus.SHIPPED &&
      order.status !== SellerOrderStatus.DELIVERY_FAILED
    ) {
      throw new BadRequestException(
        'Delivery attempt can only be recorded for SHIPPED, OUT_FOR_DELIVERY, or DELIVERY_FAILED orders',
      );
    }

    const nextAttempt = order.deliveryAttempts + 1;
    const policy = await this.settingsService.getFailedDeliveryPolicy();
    const chargePaise =
      order.commerceSpace.failedDeliveryChargePaise ??
      order.seller.failedDeliveryChargePaise ??
      policy.defaultChargePaise;

    return this.prisma.$transaction(async (tx) => {
      await tx.deliveryAttempt.create({
        data: {
          sellerOrderId: order.id,
          attemptNumber: nextAttempt,
          status: DeliveryAttemptStatus.ATTEMPTED_FAILED,
          failureReason: reason,
        },
      });

      const exhausted = nextAttempt >= order.maxDeliveryAttempts;
      const returnDeadlineAt = exhausted
        ? new Date(
            Date.now() +
              VENDORA_CONSTANTS.RETURN_CONFIRMATION_DEADLINE_HOURS *
                60 *
                60 *
                1000,
          )
        : null;

      const updated = await tx.sellerOrder.update({
        where: { id: order.id },
        data: {
          deliveryAttempts: nextAttempt,
          status: exhausted
            ? SellerOrderStatus.RETURN_PENDING
            : SellerOrderStatus.DELIVERY_FAILED,
          ...(exhausted
            ? {
                cancelledAt: new Date(),
                cancelReason: `Auto-cancelled after ${nextAttempt} failed delivery attempts`,
                returnDeadlineAt,
                failedDeliveryChargePaise:
                  policy.borneBy === 'SELLER' ? chargePaise : 0,
              }
            : {}),
        },
      });

      if (exhausted && policy.borneBy === 'SELLER' && chargePaise > 0) {
        const wallet = await this.walletsService.getOrCreateSellerWallet(
          order.sellerId,
          tx,
        );
        await this.walletsService.recordTransaction(
          {
            walletId: wallet.id,
            type: WalletTxType.FAILED_DELIVERY_CHARGE,
            direction: WalletTxDirection.DEBIT,
            bucket: WalletBucket.AVAILABLE,
            amountPaise: chargePaise,
            referenceType: 'SellerOrder',
            referenceId: order.id,
            idempotencyKey: `failed-delivery-charge:${order.id}`,
            description: `Failed delivery charge for ${order.sellerOrderNumber}`,
          },
          tx,
        );
      }

      return updated;
    });
  }

  /**
   * PRD §5.4: Seller confirms returned package within 48 hours; restores inventory only if sellable.
   */
  async confirmReturnReceived(
    userId: string,
    sellerOrderId: string,
    isSellable: boolean,
    notes?: string,
  ) {
    const order = await this.getAuthorizedSellerOrder(userId, sellerOrderId);
    if (order.status !== SellerOrderStatus.RETURN_PENDING) {
      throw new BadRequestException('Order is not awaiting return confirmation');
    }

    const res = await this.prisma.$transaction(async (tx) => {
      if (isSellable) {
        const sorted = [...order.items].sort((a, b) =>
          a.variantId.localeCompare(b.variantId),
        );
        for (const item of sorted) {
          await tx.$queryRaw`SELECT id FROM "ProductVariant" WHERE id = ${item.variantId}::uuid FOR UPDATE`;
          await tx.productVariant.update({
            where: { id: item.variantId },
            data: { stockQty: { increment: item.quantity } },
          });
        }
      }

      const updated = await tx.sellerOrder.update({
        where: { id: order.id },
        data: {
          status: SellerOrderStatus.RETURN_CONFIRMED,
          returnConfirmedAt: new Date(),
          returnNotes: notes ?? (isSellable ? 'Returned sellable' : 'Damaged'),
        },
      });

      let createdRefundId: string | null = null;
      // For prepaid orders, create an approved refund automatically after return confirmation
      if (order.checkoutOrder.paymentMethod === PaymentMethod.ONLINE) {
        const payment = order.checkoutOrder.payments.find(
          (p) => p.status === PaymentStatus.CAPTURED,
        );
        if (payment) {
          const refund = await tx.refund.create({
            data: {
              refundNumber: generateReferenceCode('RFD'),
              sellerOrderId: order.id,
              paymentId: payment.id,
              customerId: order.checkoutOrder.customerId,
              amountPaise: order.totalPaise,
              reason: 'Failed delivery return confirmed',
              status: 'APPROVED',
              requestedById: order.checkoutOrder.customerId,
              approvedAt: new Date(),
            },
          });
          createdRefundId = refund.id;
          await this.gstService.createDraftCreditNoteForRefund(refund.id, tx);
        }
      }

      return { updated, createdRefundId };
    });

    if (res.createdRefundId && this.moduleRef) {
      const { PaymentsService } = await import('../payments/payments.service');
      const paymentsService = this.moduleRef.get(PaymentsService, {
        strict: false,
      });
      if (paymentsService) {
        await paymentsService.executeRefundAttempt(res.createdRefundId);
      }
    }

    return res.updated;
  }

  async adminResolveOverdueReturn(
    sellerOrderId: string,
    adminId: string,
    adminRoles: string[],
    approveRefund: boolean,
    notes: string,
  ) {
    const order = await this.prisma.sellerOrder.findUnique({
      where: { id: sellerOrderId },
      include: { checkoutOrder: { include: { payments: true } } },
    });
    if (!order) throw new NotFoundException('Seller order not found');
    if (order.status !== SellerOrderStatus.RETURN_ESCALATED) {
      throw new ConflictException(
        `Order is not in RETURN_ESCALATED status (${order.status})`,
      );
    }

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.sellerOrder.update({
        where: { id: order.id },
        data: {
          status: approveRefund
            ? SellerOrderStatus.REFUNDED
            : SellerOrderStatus.CANCELLED,
          adminResolutionNotes: notes,
        },
      });

      let refund = null;
      if (approveRefund) {
        const payment = order.checkoutOrder.payments.find(
          (p) => p.status === PaymentStatus.CAPTURED,
        );
        refund = await tx.refund.create({
          data: {
            refundNumber: generateReferenceCode('RFD'),
            sellerOrderId: order.id,
            paymentId: payment?.id ?? null,
            customerId: order.checkoutOrder.customerId,
            amountPaise: order.totalPaise,
            reason: `Admin resolved overdue return: ${notes}`,
            status: 'APPROVED',
            requestedById: adminId,
            approvedById: adminId,
            approvedAt: new Date(),
          },
        });
        await this.gstService.createDraftCreditNoteForRefund(refund.id, tx);
      }

      await this.auditService.log(
        {
          actorId: adminId,
          actorRoles: adminRoles,
          action: 'OVERDUE_RETURN_RESOLVED_BY_ADMIN',
          entityType: 'SellerOrder',
          entityId: order.id,
          afterData: { approveRefund, notes, refundId: refund?.id ?? null },
        },
        tx,
      );

      return { sellerOrder: updated, refund };
    });
  }

  /**
   * PRD §5.4: Escalates overdue seller return confirmations (> 48h) to admin.
   */
  async escalateOverdueReturns(now: Date = new Date()): Promise<number> {
    const overdue = await this.prisma.sellerOrder.findMany({
      where: {
        status: SellerOrderStatus.RETURN_PENDING,
        returnDeadlineAt: { lt: now },
      },
      take: 100,
    });

    for (const order of overdue) {
      await this.prisma.$transaction(async (tx) => {
        await tx.sellerOrder.update({
          where: { id: order.id },
          data: {
            status: SellerOrderStatus.RETURN_ESCALATED,
            escalatedAt: now,
          },
        });
        await tx.dispute.create({
          data: {
            sellerOrderId: order.id,
            raisedById: (
              await tx.checkoutOrder.findUniqueOrThrow({
                where: { id: order.checkoutOrderId },
              })
            ).customerId,
            type: DisputeType.DELIVERY_RETURN,
            subject: `Overdue return confirmation for ${order.sellerOrderNumber}`,
            description:
              'Seller did not confirm package return within the 48-hour SLA.',
          },
        });
      });
    }
    return overdue.length;
  }

  /**
   * PRD §4.4 & §5.5: Customers can cancel only before shipment.
   */
  async cancelByCustomer(
    userId: string,
    sellerOrderId: string,
    reason?: string,
  ) {
    const order = await this.prisma.sellerOrder.findUnique({
      where: { id: sellerOrderId },
      include: { checkoutOrder: true },
    });
    if (!order) throw new NotFoundException('Seller order not found');
    if (order.checkoutOrder.customerId !== userId) {
      throw new ForbiddenException('Cannot cancel another customer order');
    }

    const cancellableStatuses: SellerOrderStatus[] = [
      SellerOrderStatus.PENDING_CONFIRMATION,
      SellerOrderStatus.CONFIRMED,
      SellerOrderStatus.PACKED,
    ];
    if (!cancellableStatuses.includes(order.status)) {
      throw new BadRequestException(
        'Direct customer cancellation is not allowed after shipment; please submit a refund request instead',
      );
    }

    return this.cancelSellerOrderInternal(
      order.id,
      userId,
      reason ?? 'Cancelled by customer before shipment',
    );
  }

  private async cancelSellerOrderInternal(
    sellerOrderId: string,
    actorId: string,
    reason: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const order = await tx.sellerOrder.findUniqueOrThrow({
        where: { id: sellerOrderId },
        include: {
          items: true,
          checkoutOrder: { include: { payments: true } },
        },
      });

      // Restore physical stock (since confirmed orders already deducted stockQty)
      if (
        order.checkoutOrder.status === CheckoutStatus.CONFIRMED ||
        order.checkoutOrder.status === CheckoutStatus.PARTIALLY_COMPLETED
      ) {
        const sorted = [...order.items].sort((a, b) =>
          a.variantId.localeCompare(b.variantId),
        );
        for (const item of sorted) {
          await tx.$queryRaw`SELECT id FROM "ProductVariant" WHERE id = ${item.variantId}::uuid FOR UPDATE`;
          await tx.productVariant.update({
            where: { id: item.variantId },
            data: { stockQty: { increment: item.quantity } },
          });
        }
      }

      const cancelled = await tx.sellerOrder.update({
        where: { id: order.id },
        data: {
          status: SellerOrderStatus.CANCELLED,
          cancelledAt: new Date(),
          cancelReason: reason,
          cancelledById: actorId,
        },
      });

      // Reverse pending wallet earnings if prepaid
      const capturedPayment = order.checkoutOrder.payments.find(
        (p) => p.status === PaymentStatus.CAPTURED,
      );
      if (capturedPayment) {
        const sellerWallet = await this.walletsService.getOrCreateSellerWallet(
          order.sellerId,
          tx,
        );
        await this.walletsService.recordTransaction(
          {
            walletId: sellerWallet.id,
            type: WalletTxType.REFUND_DEBIT,
            direction: WalletTxDirection.DEBIT,
            bucket: WalletBucket.PENDING,
            amountPaise: order.netSellerAmountPaise,
            referenceType: 'SellerOrder',
            referenceId: order.id,
            idempotencyKey: `cancel-pending-debit:${order.id}`,
            description: `Order cancelled: ${order.sellerOrderNumber}`,
            createdById: actorId,
          },
          tx,
        );

        const refund = await tx.refund.create({
          data: {
            refundNumber: generateReferenceCode('RFD'),
            sellerOrderId: order.id,
            paymentId: capturedPayment.id,
            customerId: order.checkoutOrder.customerId,
            amountPaise: order.totalPaise,
            reason,
            status: 'APPROVED',
            requestedById: actorId,
            approvedById: actorId,
            approvedAt: new Date(),
          },
        });

        await this.gstService.createDraftCreditNoteForRefund(refund.id, tx);
      }

      await this.recomputeParentCheckoutStatus(order.checkoutOrderId, tx);
      return cancelled;
    });
  }

  async recomputeParentCheckoutStatus(
    checkoutOrderId: string,
    tx?: Prisma.TransactionClient,
  ) {
    const client = tx ?? this.prisma;
    const childOrders = await client.sellerOrder.findMany({
      where: { checkoutOrderId },
    });
    if (childOrders.length === 0) return;

    const allTerminalSuccess = childOrders.every(
      (o) => o.status === SellerOrderStatus.DELIVERED,
    );
    const allCancelledOrRefunded = childOrders.every(
      (o) =>
        o.status === SellerOrderStatus.CANCELLED ||
        o.status === SellerOrderStatus.REFUNDED,
    );
    const anyCompleted = childOrders.some(
      (o) => o.status === SellerOrderStatus.DELIVERED,
    );

    let next: CheckoutStatus | null = null;
    if (allTerminalSuccess) next = CheckoutStatus.COMPLETED;
    else if (allCancelledOrRefunded) next = CheckoutStatus.CANCELLED;
    else if (anyCompleted) next = CheckoutStatus.PARTIALLY_COMPLETED;

    if (next) {
      await client.checkoutOrder.update({
        where: { id: checkoutOrderId },
        data: { status: next },
      });
    }
  }
}
