import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Razorpay from 'razorpay';
import {
  AllocationStatus,
  CheckoutStatus,
  NotificationCategory,
  NotificationChannel,
  OtpPurpose,
  PaymentMethod,
  PaymentStatus,
  Prisma,
  RefundAttemptStatus,
  RefundDestination,
  RefundStatus,
  ReservationStatus,
  SellerOrderStatus,
  WalletBucket,
  WalletTxDirection,
  WalletTxType,
} from '@prisma/client';
import * as crypto from 'crypto';
import { VENDORA_CONSTANTS } from '../../common/constants/business.constants';
import { generateReferenceCode } from '../../common/utils/financial.util';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { OtpService } from '../auth/otp.service';
import { GstService } from '../gst/gst.service';
import { NotificationsService } from '../notifications/notifications.service';
import { WalletsService } from '../wallets/wallets.service';

@Injectable()
export class PaymentsService {
  private readonly logger = new Logger(PaymentsService.name);
  private razorpayClient: InstanceType<typeof Razorpay> | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
    private readonly otpService: OtpService,
    private readonly walletsService: WalletsService,
    private readonly gstService: GstService,
    private readonly notificationsService: NotificationsService,
    private readonly auditService: AuditService,
  ) {
    const provider = (
      this.configService.get<string>('PAYMENT_PROVIDER') ?? 'mock'
    ).toLowerCase();
    const keyId = this.configService.get<string>('RAZORPAY_KEY_ID');
    const keySecret = this.configService.get<string>('RAZORPAY_KEY_SECRET');
    const isTest = this.configService.get<string>('NODE_ENV') === 'test';
    if (!isTest && provider === 'razorpay' && keyId && keySecret) {
      this.razorpayClient = new Razorpay({
        key_id: keyId,
        key_secret: keySecret,
      });
      this.logger.log('Razorpay payment gateway initialized');
    }
  }

  async initiateOnlinePayment(
    userId: string,
    dto: {
      checkoutOrderId: string;
      idempotencyKey: string;
      channel?: string;
    },
  ) {
    const existing = await this.prisma.payment.findUnique({
      where: { idempotencyKey: dto.idempotencyKey },
    });
    if (existing) {
      return existing;
    }

    const order = await this.prisma.checkoutOrder.findUnique({
      where: { id: dto.checkoutOrderId },
    });
    if (!order) throw new NotFoundException('Checkout order not found');
    if (order.customerId !== userId) {
      throw new ForbiddenException('Cannot pay for another user order');
    }
    if (order.paymentMethod !== PaymentMethod.ONLINE) {
      throw new BadRequestException('Order is configured for COD, not ONLINE');
    }
    if (order.status !== CheckoutStatus.PENDING_PAYMENT) {
      throw new ConflictException(
        `Order cannot accept payment in status ${order.status}`,
      );
    }
    if (order.reservationExpiresAt.getTime() < Date.now()) {
      throw new BadRequestException(
        'Inventory reservation window (15 min) has expired; retry is not allowed',
      );
    }

    const provider = (
      this.configService.get<string>('PAYMENT_PROVIDER') ?? 'mock'
    ).toLowerCase();
    let providerOrderId = generateReferenceCode('PGORD');
    if (provider === 'razorpay' && this.razorpayClient) {
      const rzpOrder = await this.razorpayClient.orders.create({
        amount: order.totalPaise,
        currency: order.currency,
        receipt: order.orderNumber,
        notes: { checkoutOrderId: order.id },
      });
      providerOrderId = rzpOrder.id;
    }

    return this.prisma.payment.create({
      data: {
        checkoutOrderId: order.id,
        provider,
        providerOrderId,
        idempotencyKey: dto.idempotencyKey,
        method: PaymentMethod.ONLINE,
        channel: dto.channel ?? 'UPI',
        amountPaise: order.totalPaise,
        currency: order.currency,
        status: PaymentStatus.INITIATED,
      },
    });
  }

  /**
   * PRD §3.2: Handles online payment capture, including late payment arrival after reservation expiry.
   */
  async confirmOnlinePaymentSuccess(
    paymentId: string,
    providerPaymentId: string,
  ) {
    const outcome = await this.prisma.$transaction(async (tx) => {
      const payment = await tx.payment.findUnique({
        where: { id: paymentId },
        include: {
          checkoutOrder: {
            include: {
              sellerOrders: { include: { items: true } },
              reservations: true,
            },
          },
        },
      });
      if (!payment) throw new NotFoundException('Payment not found');
      if (payment.status === PaymentStatus.CAPTURED) {
        return { alreadyCaptured: true, payment, autoRefunded: false };
      }

      const order = payment.checkoutOrder;
      const now = new Date();
      const withinReservationWindow =
        order.status === CheckoutStatus.PENDING_PAYMENT &&
        order.reservationExpiresAt.getTime() >= now.getTime();

      if (withinReservationWindow) {
        // Confirm active reservations & deduct physical stock
        const sortedRes = [...order.reservations].sort((a, b) =>
          a.variantId.localeCompare(b.variantId),
        );
        for (const res of sortedRes) {
          if (res.status !== ReservationStatus.ACTIVE) continue;
          await tx.$queryRaw`SELECT id FROM "ProductVariant" WHERE id = ${res.variantId}::uuid FOR UPDATE`;
          await tx.productVariant.update({
            where: { id: res.variantId },
            data: {
              reservedQty: { decrement: res.quantity },
              stockQty: { decrement: res.quantity },
            },
          });
          await tx.inventoryReservation.update({
            where: { id: res.id },
            data: { status: ReservationStatus.CONFIRMED, confirmedAt: now },
          });
        }
      } else {
        // Late payment success after reservation expiry: all-or-nothing stock recheck (PRD §3.2)
        const allItems = order.sellerOrders.flatMap((so) => so.items);
        const aggregatedByVariant = new Map<string, number>();
        for (const item of allItems) {
          aggregatedByVariant.set(
            item.variantId,
            (aggregatedByVariant.get(item.variantId) ?? 0) + item.quantity,
          );
        }

        const sortedVariantIds = [...aggregatedByVariant.keys()].sort();
        let allAvailable = true;

        for (const variantId of sortedVariantIds) {
          await tx.$queryRaw`SELECT id FROM "ProductVariant" WHERE id = ${variantId}::uuid FOR UPDATE`;
          const variant = await tx.productVariant.findUnique({
            where: { id: variantId },
          });
          const needed = aggregatedByVariant.get(variantId) ?? 0;
          if (!variant || variant.stockQty - variant.reservedQty < needed) {
            allAvailable = false;
            break;
          }
        }

        if (!allAvailable) {
          // Cannot fulfill -> capture payment record and initiate full refund automatically
          const captured = await tx.payment.update({
            where: { id: payment.id },
            data: {
              status: PaymentStatus.CAPTURED,
              providerPaymentId,
              capturedAt: now,
            },
          });

          const refund = await tx.refund.create({
            data: {
              refundNumber: generateReferenceCode('RFD'),
              sellerOrderId: order.sellerOrders[0].id,
              paymentId: captured.id,
              customerId: order.customerId,
              amountPaise: payment.amountPaise,
              reason:
                'Late payment received after reservation expiry with insufficient stock',
              destination: RefundDestination.ORIGINAL_METHOD,
              status: RefundStatus.APPROVED,
              requestedById: order.customerId,
              approvedAt: now,
            },
          });

          return {
            alreadyCaptured: false,
            payment: captured,
            autoRefunded: true,
            refund,
            order,
          };
        }

        // All inventory still available -> deduct stockQty and fulfill!
        for (const variantId of sortedVariantIds) {
          const needed = aggregatedByVariant.get(variantId) ?? 0;
          await tx.productVariant.update({
            where: { id: variantId },
            data: { stockQty: { decrement: needed } },
          });
        }
        await tx.inventoryReservation.updateMany({
          where: { checkoutOrderId: order.id },
          data: { status: ReservationStatus.CONFIRMED, confirmedAt: now },
        });
        await tx.sellerOrder.updateMany({
          where: { checkoutOrderId: order.id },
          data: {
            status: SellerOrderStatus.PENDING_CONFIRMATION,
            cancelledAt: null,
            cancelReason: null,
          },
        });
      }

      const captured = await tx.payment.update({
        where: { id: payment.id },
        data: {
          status: PaymentStatus.CAPTURED,
          providerPaymentId,
          capturedAt: now,
        },
      });

      await tx.checkoutOrder.update({
        where: { id: order.id },
        data: { status: CheckoutStatus.CONFIRMED },
      });

      // Create PaymentAllocations, credit Seller pending wallets, and issue Invoices
      for (const so of order.sellerOrders) {
        await tx.paymentAllocation.upsert({
          where: {
            paymentId_sellerOrderId: {
              paymentId: captured.id,
              sellerOrderId: so.id,
            },
          },
          update: {},
          create: {
            paymentId: captured.id,
            sellerOrderId: so.id,
            allocatedPaise: so.totalPaise,
            commissionPaise: so.commissionPaise,
            sellerNetPaise: so.netSellerAmountPaise,
            status: AllocationStatus.SETTLED,
          },
        });

        const sellerWallet = await this.walletsService.getOrCreateSellerWallet(
          so.sellerId,
          tx,
        );
        await this.walletsService.recordTransaction(
          {
            walletId: sellerWallet.id,
            type: WalletTxType.ORDER_EARNING_PENDING,
            direction: WalletTxDirection.CREDIT,
            bucket: WalletBucket.PENDING,
            amountPaise: so.netSellerAmountPaise,
            referenceType: 'SellerOrder',
            referenceId: so.id,
            idempotencyKey: `pending-earning:${so.id}`,
            description: `Pending earnings for ${so.sellerOrderNumber}`,
          },
          tx,
        );

        await this.gstService.issueInvoiceForSellerOrder(so.id, tx);
      }

      return {
        alreadyCaptured: false,
        payment: captured,
        autoRefunded: false,
        order,
      };
    });

    if (outcome.autoRefunded && outcome.refund) {
      await this.executeRefundAttempt(outcome.refund.id);
    } else if (!outcome.alreadyCaptured && outcome.order) {
      await this.notificationsService.send({
        userId: outcome.order.customerId,
        category: NotificationCategory.TRANSACTIONAL,
        templateKey: 'ORDER_CONFIRMED',
        vars: { orderNumber: outcome.order.orderNumber },
        channels: [NotificationChannel.IN_APP, NotificationChannel.EMAIL],
        mandatory: true,
      });
    }

    return outcome;
  }

  async markPaymentFailed(paymentId: string, reason: string) {
    return this.prisma.payment.update({
      where: { id: paymentId },
      data: {
        status: PaymentStatus.FAILED,
        failedReason: reason,
      },
    });
  }

  /**
   * PRD §5.2: Verify COD 10-minute OTP before confirming order for seller processing.
   */
  async verifyCodOtp(userId: string, checkoutOrderId: string, code: string) {
    const order = await this.prisma.checkoutOrder.findUnique({
      where: { id: checkoutOrderId },
      include: {
        sellerOrders: true,
        reservations: { where: { status: ReservationStatus.ACTIVE } },
      },
    });
    if (!order) throw new NotFoundException('Checkout order not found');
    if (order.customerId !== userId) {
      throw new ForbiddenException('Cannot verify another user order');
    }
    if (order.paymentMethod !== PaymentMethod.COD) {
      throw new BadRequestException('Order is not a COD order');
    }

    const now = new Date();
    if (
      order.status === CheckoutStatus.EXPIRED ||
      order.reservationExpiresAt.getTime() < now.getTime()
    ) {
      throw new BadRequestException(
        'Inventory reservation expired before COD verification; please place a new order',
      );
    }
    if (order.status !== CheckoutStatus.PENDING_COD_OTP) {
      throw new ConflictException(`Order status is ${order.status}`);
    }

    const addr = order.shippingAddressJson as { phone: string };

    const confirmedOrder = await this.prisma.$transaction(async (tx) => {
      await this.otpService.verifyChallenge(
        {
          purpose: OtpPurpose.COD_ORDER_CONFIRM,
          target: addr.phone,
          referenceId: order.id,
          code,
        },
        tx,
      );

      const sortedRes = [...order.reservations].sort((a, b) =>
        a.variantId.localeCompare(b.variantId),
      );
      for (const res of sortedRes) {
        await tx.$queryRaw`SELECT id FROM "ProductVariant" WHERE id = ${res.variantId}::uuid FOR UPDATE`;
        await tx.productVariant.update({
          where: { id: res.variantId },
          data: {
            reservedQty: { decrement: res.quantity },
            stockQty: { decrement: res.quantity },
          },
        });
        await tx.inventoryReservation.update({
          where: { id: res.id },
          data: { status: ReservationStatus.CONFIRMED, confirmedAt: now },
        });
      }

      const updatedOrder = await tx.checkoutOrder.update({
        where: { id: order.id },
        data: { status: CheckoutStatus.CONFIRMED, codVerifiedAt: now },
      });

      const codPayment = await tx.payment.create({
        data: {
          checkoutOrderId: order.id,
          provider: 'cod',
          idempotencyKey: `cod-payment:${order.id}`,
          method: PaymentMethod.COD,
          channel: 'COD',
          amountPaise: order.totalPaise,
          currency: order.currency,
          status: PaymentStatus.PENDING,
        },
      });

      for (const so of order.sellerOrders) {
        await tx.paymentAllocation.create({
          data: {
            paymentId: codPayment.id,
            sellerOrderId: so.id,
            allocatedPaise: so.totalPaise,
            commissionPaise: so.commissionPaise,
            sellerNetPaise: so.netSellerAmountPaise,
            status: AllocationStatus.PENDING,
          },
        });
        await this.gstService.issueInvoiceForSellerOrder(so.id, tx);
      }

      return updatedOrder;
    });

    await this.notificationsService.send({
      userId: order.customerId,
      category: NotificationCategory.TRANSACTIONAL,
      templateKey: 'ORDER_CONFIRMED',
      vars: { orderNumber: order.orderNumber },
      channels: [NotificationChannel.IN_APP, NotificationChannel.SMS],
      mandatory: true,
    });

    return confirmedOrder;
  }

  async resendCodOtp(userId: string, checkoutOrderId: string) {
    const order = await this.prisma.checkoutOrder.findUnique({
      where: { id: checkoutOrderId },
    });
    if (!order) throw new NotFoundException('Checkout order not found');
    if (order.customerId !== userId) {
      throw new ForbiddenException('Cannot access another user order');
    }
    if (order.status !== CheckoutStatus.PENDING_COD_OTP) {
      throw new BadRequestException('Order is not awaiting COD OTP');
    }
    const addr = order.shippingAddressJson as { phone: string };
    const challenge = await this.otpService.resendChallenge({
      purpose: OtpPurpose.COD_ORDER_CONFIRM,
      target: addr.phone,
      referenceId: order.id,
      ttlMinutes: VENDORA_CONSTANTS.COD_OTP_TTL_MINUTES,
    });

    return {
      challengeId: challenge.challengeId,
      expiresAt: challenge.expiresAt,
      resendCount: challenge.resendCount,
      ...(process.env.NODE_ENV !== 'production'
        ? { devCodOtp: challenge.otpCode }
        : {}),
    };
  }

  /**
   * PRD §6 & §13: Idempotent webhook processor with HMAC signature check.
   */
  async processWebhook(
    provider: string,
    eventId: string,
    eventType: string,
    payload: Record<string, unknown>,
    signature?: string,
  ) {
    const secret =
      provider === 'razorpay'
        ? this.configService.get<string>('RAZORPAY_WEBHOOK_SECRET') ||
          this.configService.get<string>('PAYMENT_WEBHOOK_SECRET')
        : this.configService.get<string>('PAYMENT_WEBHOOK_SECRET');
    if (secret && signature) {
      const expected = crypto
        .createHmac('sha256', secret)
        .update(JSON.stringify(payload))
        .digest('hex');
      if (signature !== expected) {
        throw new UnauthorizedException('Invalid webhook signature');
      }
    }

    const existing = await this.prisma.webhookEvent.findUnique({
      where: { provider_eventId: { provider, eventId } },
    });
    if (existing) {
      return { deduplicated: true, event: existing };
    }

    const event = await this.prisma.webhookEvent.create({
      data: {
        provider,
        eventId,
        eventType,
        payload: payload as Prisma.InputJsonValue,
        status: 'RECEIVED',
      },
    });

    // Support both direct Vendora payloads and standard Razorpay webhook payloads
    const rzpEntity = (payload as any)?.payload?.payment?.entity;
    let resolvedPaymentId = payload.paymentId
      ? String(payload.paymentId)
      : undefined;
    if (!resolvedPaymentId && rzpEntity?.order_id) {
      const matched = await this.prisma.payment.findFirst({
        where: { providerOrderId: String(rzpEntity.order_id) },
      });
      resolvedPaymentId = matched?.id;
    }
    const resolvedProviderPaymentId = String(
      payload.providerPaymentId ?? rzpEntity?.id ?? `PGPAY-${eventId}`,
    );

    if (eventType === 'payment.captured' && resolvedPaymentId) {
      await this.confirmOnlinePaymentSuccess(
        resolvedPaymentId,
        resolvedProviderPaymentId,
      );
    } else if (eventType === 'payment.failed' && resolvedPaymentId) {
      await this.markPaymentFailed(
        resolvedPaymentId,
        String(
          payload.reason ?? rzpEntity?.error_description ?? 'Gateway failure',
        ),
      );
    }

    const updated = await this.prisma.webhookEvent.update({
      where: { id: event.id },
      data: { status: 'PROCESSED', processedAt: new Date() },
    });

    return { deduplicated: false, event: updated };
  }

  // --- Refunds (PRD §5.5) ---
  async requestRefund(
    userId: string,
    dto: {
      sellerOrderId: string;
      reason: string;
      destination?: RefundDestination;
      items?: Array<{ orderItemId: string; quantity: number }>;
    },
  ) {
    const order = await this.prisma.sellerOrder.findUnique({
      where: { id: dto.sellerOrderId },
      include: {
        items: true,
        checkoutOrder: { include: { payments: true } },
      },
    });
    if (!order) throw new NotFoundException('Seller order not found');
    if (order.checkoutOrder.customerId !== userId) {
      throw new ForbiddenException('Cannot request refund for another user order');
    }
    if (
      order.status === SellerOrderStatus.CANCELLED ||
      order.status === SellerOrderStatus.REFUNDED
    ) {
      throw new ConflictException(
        `Order is already ${order.status}`,
      );
    }

    let amountPaise = order.totalPaise;
    let isPartial = false;
    let itemsJson: Prisma.InputJsonValue | undefined;

    if (dto.items && dto.items.length > 0) {
      isPartial = true;
      amountPaise = 0;
      const resolvedItems: Array<{
        orderItemId: string;
        quantity: number;
        amountPaise: number;
      }> = [];

      for (const reqItem of dto.items) {
        const oi = order.items.find((i) => i.id === reqItem.orderItemId);
        if (!oi) {
          throw new BadRequestException(
            `Order item ${reqItem.orderItemId} not found`,
          );
        }
        const remainingQty = oi.quantity - oi.refundedQty;
        if (reqItem.quantity <= 0 || reqItem.quantity > remainingQty) {
          throw new BadRequestException(
            `Invalid refund quantity for ${oi.productName}`,
          );
        }
        const itemAmount = Math.round(
          (oi.lineTotalPaise / oi.quantity) * reqItem.quantity,
        );
        amountPaise += itemAmount;
        resolvedItems.push({
          orderItemId: oi.id,
          quantity: reqItem.quantity,
          amountPaise: itemAmount,
        });
      }
      if (amountPaise >= order.totalPaise) isPartial = false;
      itemsJson = resolvedItems as unknown as Prisma.InputJsonValue;
    }

    const capturedPayment = order.checkoutOrder.payments.find(
      (p) => p.status === PaymentStatus.CAPTURED,
    );
    const destination =
      dto.destination ??
      (order.checkoutOrder.paymentMethod === PaymentMethod.COD
        ? RefundDestination.VENDORA_WALLET
        : RefundDestination.ORIGINAL_METHOD);

    if (
      order.checkoutOrder.paymentMethod === PaymentMethod.COD &&
      destination === RefundDestination.ORIGINAL_METHOD &&
      !capturedPayment
    ) {
      throw new BadRequestException(
        'COD refunds prior to cash collection or without gateway payment must use VENDORA_WALLET',
      );
    }

    return this.prisma.refund.create({
      data: {
        refundNumber: generateReferenceCode('RFD'),
        sellerOrderId: order.id,
        paymentId: capturedPayment?.id ?? null,
        customerId: userId,
        amountPaise,
        reason: dto.reason,
        destination,
        status: RefundStatus.REQUESTED,
        isPartial,
        itemsJson,
        requestedById: userId,
      },
    });
  }

  async adminReviewRefund(
    refundId: string,
    adminId: string,
    adminRoles: string[],
    approve: boolean,
    rejectedReason?: string,
  ) {
    const refund = await this.prisma.refund.findUnique({
      where: { id: refundId },
    });
    if (!refund) throw new NotFoundException('Refund not found');
    if (refund.status !== RefundStatus.REQUESTED) {
      throw new ConflictException(
        `Refund cannot be reviewed in status ${refund.status}`,
      );
    }

    if (!approve) {
      if (!rejectedReason?.trim()) {
        throw new BadRequestException('Rejection reason is required');
      }
      const rejected = await this.prisma.refund.update({
        where: { id: refund.id },
        data: {
          status: RefundStatus.REJECTED,
          approvedById: adminId,
          rejectedReason: rejectedReason.trim(),
        },
      });
      await this.auditService.log({
        actorId: adminId,
        actorRoles: adminRoles,
        action: 'REFUND_REJECTED',
        entityType: 'Refund',
        entityId: refund.id,
        afterData: { rejectedReason },
      });
      await this.notifyRefundStatus(rejected);
      return rejected;
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.refund.update({
        where: { id: refund.id },
        data: {
          status: RefundStatus.APPROVED,
          approvedById: adminId,
          approvedAt: new Date(),
        },
      });

      await this.gstService.createDraftCreditNoteForRefund(refund.id, tx);

      await this.auditService.log(
        {
          actorId: adminId,
          actorRoles: adminRoles,
          action: 'REFUND_APPROVED',
          entityType: 'Refund',
          entityId: refund.id,
          afterData: { amountPaise: refund.amountPaise },
        },
        tx,
      );
    });

    // Automatically initiate refund execution (PRD §5.5)
    return this.executeRefundAttempt(refund.id);
  }

  /**
   * PRD §5.5: Executes refund; on failure schedules retries at 1m, 5m, 15m, then escalates after 3 retries.
   */
  async executeRefundAttempt(refundId: string) {
    const refund = await this.prisma.refund.findUnique({
      where: { id: refundId },
      include: { sellerOrder: true, payment: true },
    });
    if (!refund) throw new NotFoundException('Refund not found');
    if (refund.pausedByAdmin || refund.status === RefundStatus.PAUSED) {
      return refund;
    }
    if (
      refund.status !== RefundStatus.APPROVED &&
      refund.status !== RefundStatus.FAILED_RETRYING
    ) {
      return refund;
    }

    const attemptNumber = refund.retryCount + 1;
    await this.prisma.refund.update({
      where: { id: refund.id },
      data: { status: RefundStatus.PROCESSING },
    });

    try {
      let providerRef = `RFND-${Date.now().toString(36).toUpperCase()}`;

      if (refund.destination === RefundDestination.VENDORA_WALLET) {
        const wallet = await this.walletsService.getOrCreateCustomerWallet(
          refund.customerId,
        );
        await this.walletsService.recordTransaction({
          walletId: wallet.id,
          type: WalletTxType.REFUND_CREDIT,
          direction: WalletTxDirection.CREDIT,
          bucket: WalletBucket.AVAILABLE,
          amountPaise: refund.amountPaise,
          referenceType: 'Refund',
          referenceId: refund.id,
          idempotencyKey: `refund-wallet-credit:${refund.id}`,
          description: `Refund ${refund.refundNumber} credited to Vendora wallet`,
        });
        providerRef = `WALLET-${refund.refundNumber}`;
      } else {
        // Gateway call (Razorpay when configured, or mock with simulated failure test hook)
        if (refund.reason.includes('SIMULATE_GATEWAY_FAIL')) {
          throw new Error('Simulated payment gateway refund timeout');
        }
        if (this.razorpayClient && refund.payment?.providerPaymentId) {
          const rzpRefund = await this.razorpayClient.payments.refund(
            refund.payment.providerPaymentId,
            {
              amount: refund.amountPaise,
              notes: { refundNumber: refund.refundNumber },
            },
          );
          providerRef = rzpRefund.id;
        }
      }

      const succeeded = await this.prisma.$transaction(async (tx) => {
        await tx.refundAttempt.create({
          data: {
            refundId: refund.id,
            attemptNumber,
            status: RefundAttemptStatus.SUCCEEDED,
            providerRef,
          },
        });

        // Update refunded quantities on OrderItems if partial
        if (Array.isArray(refund.itemsJson)) {
          for (const entry of refund.itemsJson as Array<{
            orderItemId: string;
            quantity: number;
          }>) {
            await tx.orderItem.update({
              where: { id: entry.orderItemId },
              data: { refundedQty: { increment: entry.quantity } },
            });
          }
        }

        if (!refund.isPartial) {
          await tx.sellerOrder.update({
            where: { id: refund.sellerOrderId },
            data: { status: SellerOrderStatus.REFUNDED },
          });
        }

        // Reconcile seller wallet for post-settlement / pre-settlement refunds (PRD §6)
        // Skip if order was already debited during pre-shipment cancellation or unfulfilled late-payment auto-refund
        const alreadyDebitedOnCancel = await tx.walletTransaction.findUnique({
          where: { idempotencyKey: `cancel-pending-debit:${refund.sellerOrderId}` },
        });
        const orderDelivered = refund.sellerOrder.settlementReleasedAt !== null;
        const orderHadAllocation = await tx.paymentAllocation.findFirst({
          where: {
            sellerOrderId: refund.sellerOrderId,
            status: AllocationStatus.SETTLED,
          },
        });
        if (!alreadyDebitedOnCancel && orderHadAllocation) {
          const sellerWallet = await this.walletsService.getOrCreateSellerWallet(
            refund.sellerOrder.sellerId,
            tx,
          );
          const sellerRatio =
            refund.sellerOrder.totalPaise > 0
              ? refund.amountPaise / refund.sellerOrder.totalPaise
              : 1;
          const sellerDebitPaise = Math.round(
            refund.sellerOrder.netSellerAmountPaise * sellerRatio,
          );
          if (sellerDebitPaise > 0) {
            await this.walletsService.recordTransaction(
              {
                walletId: sellerWallet.id,
                type: WalletTxType.REFUND_DEBIT,
                direction: WalletTxDirection.DEBIT,
                bucket: orderDelivered
                  ? WalletBucket.AVAILABLE
                  : WalletBucket.PENDING,
                amountPaise: sellerDebitPaise,
                referenceType: 'Refund',
                referenceId: refund.id,
                idempotencyKey: `refund-seller-debit:${refund.id}`,
                description: `Seller wallet adjustment for refund ${refund.refundNumber}`,
              },
              tx,
            );
          }
        }

        return tx.refund.update({
          where: { id: refund.id },
          data: {
            status: RefundStatus.SUCCEEDED,
            providerRefundId: providerRef,
            completedAt: new Date(),
            nextRetryAt: null,
          },
        });
      });

      await this.notifyRefundStatus(succeeded);
      return succeeded;
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : 'Refund failed';
      const retriesUsed = refund.retryCount; // 0 on initial attempt, 1..3 on retries
      const delays = VENDORA_CONSTANTS.REFUND_RETRY_DELAYS_MINUTES;

      if (retriesUsed < refund.maxRetries) {
        const delayMinutes = delays[retriesUsed] ?? 15;
        const nextRetryAt = new Date(Date.now() + delayMinutes * 60 * 1000);
        const retrying = await this.prisma.$transaction(async (tx) => {
          await tx.refundAttempt.create({
            data: {
              refundId: refund.id,
              attemptNumber,
              status: RefundAttemptStatus.FAILED,
              errorMessage: errorMsg,
            },
          });
          return tx.refund.update({
            where: { id: refund.id },
            data: {
              status: RefundStatus.FAILED_RETRYING,
              retryCount: { increment: 1 },
              nextRetryAt,
              lastError: errorMsg,
            },
          });
        });
        await this.notifyRefundStatus(retrying);
        return retrying;
      }

      // Max 3 retries exhausted -> escalate to Admin (PRD §5.5)
      const escalated = await this.prisma.$transaction(async (tx) => {
        await tx.refundAttempt.create({
          data: {
            refundId: refund.id,
            attemptNumber,
            status: RefundAttemptStatus.FAILED,
            errorMessage: errorMsg,
          },
        });
        return tx.refund.update({
          where: { id: refund.id },
          data: {
            status: RefundStatus.ESCALATED_ADMIN,
            escalatedAt: new Date(),
            nextRetryAt: null,
            lastError: errorMsg,
          },
        });
      });
      await this.notifyRefundStatus(escalated);
      return escalated;
    }
  }

  async processDueRefundRetries(now: Date = new Date()): Promise<number> {
    const due = await this.prisma.refund.findMany({
      where: {
        status: RefundStatus.FAILED_RETRYING,
        pausedByAdmin: false,
        nextRetryAt: { lte: now },
      },
      take: 50,
    });
    for (const r of due) {
      await this.executeRefundAttempt(r.id);
    }
    return due.length;
  }

  async getRefundTracking(userId: string, refundId: string) {
    const refund = await this.prisma.refund.findUnique({
      where: { id: refundId },
      include: { attempts: { orderBy: { attemptNumber: 'asc' } } },
    });
    if (!refund) throw new NotFoundException('Refund not found');
    if (refund.customerId !== userId) {
      throw new ForbiddenException('Cannot view another user refund');
    }
    return refund;
  }

  async listCustomerRefunds(userId: string) {
    return this.prisma.refund.findMany({
      where: { customerId: userId },
      include: { attempts: { orderBy: { attemptNumber: 'asc' } } },
      orderBy: { createdAt: 'desc' },
    });
  }

  async adminPauseOrResumeRefund(
    refundId: string,
    pause: boolean,
    adminId: string,
    adminRoles: string[],
    notes?: string,
  ) {
    const refund = await this.prisma.refund.findUnique({
      where: { id: refundId },
    });
    if (!refund) throw new NotFoundException('Refund not found');
    if (refund.status === RefundStatus.SUCCEEDED) {
      throw new ConflictException('Refund already succeeded');
    }

    const updated = await this.prisma.refund.update({
      where: { id: refundId },
      data: {
        pausedByAdmin: pause,
        status: pause ? RefundStatus.PAUSED : RefundStatus.FAILED_RETRYING,
        ...(pause ? {} : { nextRetryAt: new Date() }),
      },
    });

    await this.auditService.log({
      actorId: adminId,
      actorRoles: adminRoles,
      action: pause ? 'REFUND_PAUSED' : 'REFUND_RESUMED',
      entityType: 'Refund',
      entityId: refundId,
      afterData: { pause, notes },
    });

    return updated;
  }

  async adminResolveEscalatedRefund(
    refundId: string,
    adminId: string,
    adminRoles: string[],
    providerRefundId: string,
    notes: string,
  ) {
    const refund = await this.prisma.refund.findUnique({
      where: { id: refundId },
    });
    if (!refund) throw new NotFoundException('Refund not found');
    if (
      refund.status !== RefundStatus.ESCALATED_ADMIN &&
      refund.status !== RefundStatus.PAUSED
    ) {
      throw new ConflictException(
        `Refund cannot be manually resolved from status ${refund.status}`,
      );
    }

    const updated = await this.prisma.refund.update({
      where: { id: refundId },
      data: {
        status: RefundStatus.SUCCEEDED,
        providerRefundId,
        pausedByAdmin: false,
        completedAt: new Date(),
        lastError: notes,
      },
    });

    await this.auditService.log({
      actorId: adminId,
      actorRoles: adminRoles,
      action: 'REFUND_MANUALLY_RESOLVED',
      entityType: 'Refund',
      entityId: refundId,
      afterData: { providerRefundId, notes },
    });

    await this.notifyRefundStatus(updated);
    return updated;
  }

  private async notifyRefundStatus(refund: {
    customerId: string;
    refundNumber: string;
    amountPaise: number;
    status: RefundStatus;
  }) {
    await this.notificationsService.send({
      userId: refund.customerId,
      category: NotificationCategory.TRANSACTIONAL,
      templateKey: 'REFUND_STATUS',
      vars: {
        refundNumber: refund.refundNumber,
        amountInr: (refund.amountPaise / 100).toFixed(2),
        status: refund.status,
      },
      channels: [
        NotificationChannel.IN_APP,
        NotificationChannel.EMAIL,
        NotificationChannel.SMS,
      ],
      mandatory: true,
    });
  }
}
