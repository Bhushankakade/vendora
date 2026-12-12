import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  DisputeStatus,
  DisputeType,
  Prisma,
  SellerOrderStatus,
} from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';

@Injectable()
export class ReviewsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
  ) {}

  /**
   * PRD §7.1: Only customers with a verified delivered purchase may write a product review.
   */
  async createVerifiedReview(
    userId: string,
    dto: {
      productId: string;
      sellerOrderId: string;
      rating: number;
      title?: string;
      comment?: string;
    },
  ) {
    if (dto.rating < 1 || dto.rating > 5) {
      throw new BadRequestException('Rating must be between 1 and 5');
    }

    const order = await this.prisma.sellerOrder.findUnique({
      where: { id: dto.sellerOrderId },
      include: { checkoutOrder: true, items: true },
    });
    if (!order) throw new NotFoundException('Seller order not found');
    if (order.checkoutOrder.customerId !== userId) {
      throw new ForbiddenException('Order does not belong to customer');
    }
    if (order.status !== SellerOrderStatus.DELIVERED) {
      throw new ForbiddenException(
        'Verified purchase review requires order status DELIVERED',
      );
    }

    const containsProduct = order.items.some(
      (i) => i.productId === dto.productId,
    );
    if (!containsProduct) {
      throw new BadRequestException(
        'Product was not part of the specified order',
      );
    }

    const existing = await this.prisma.review.findUnique({
      where: {
        productId_customerId_sellerOrderId: {
          productId: dto.productId,
          customerId: userId,
          sellerOrderId: dto.sellerOrderId,
        },
      },
    });
    if (existing) {
      throw new ConflictException(
        'You have already reviewed this product for this order',
      );
    }

    return this.prisma.review.create({
      data: {
        productId: dto.productId,
        customerId: userId,
        sellerOrderId: dto.sellerOrderId,
        rating: dto.rating,
        title: dto.title,
        comment: dto.comment,
      },
    });
  }

  async moderateReview(
    reviewId: string,
    isHidden: boolean,
    reason: string | undefined,
    adminId: string,
    adminRoles: string[],
  ) {
    const review = await this.prisma.review.findUnique({
      where: { id: reviewId },
    });
    if (!review) throw new NotFoundException('Review not found');

    const updated = await this.prisma.review.update({
      where: { id: reviewId },
      data: {
        isHidden,
        hiddenReason: isHidden ? (reason ?? 'Moderated by admin') : null,
        moderatedById: adminId,
        moderatedAt: new Date(),
      },
    });

    await this.auditService.log({
      actorId: adminId,
      actorRoles: adminRoles,
      action: isHidden ? 'REVIEW_HIDDEN' : 'REVIEW_RESTORED',
      entityType: 'Review',
      entityId: review.id,
      afterData: { isHidden, reason },
    });

    return updated;
  }

  async raiseDispute(
    userId: string,
    dto: {
      sellerOrderId: string;
      type?: DisputeType;
      subject: string;
      description: string;
      evidenceUrls?: string[];
    },
  ) {
    const order = await this.prisma.sellerOrder.findUnique({
      where: { id: dto.sellerOrderId },
      include: { checkoutOrder: true, seller: true },
    });
    if (!order) throw new NotFoundException('Seller order not found');
    if (
      order.checkoutOrder.customerId !== userId &&
      order.seller.userId !== userId
    ) {
      throw new ForbiddenException('Not authorized to raise dispute on order');
    }

    return this.prisma.dispute.create({
      data: {
        sellerOrderId: order.id,
        raisedById: userId,
        type: dto.type ?? DisputeType.ORDER_ISSUE,
        subject: dto.subject,
        description: dto.description,
        evidenceUrls: (dto.evidenceUrls ?? []) as Prisma.InputJsonValue,
      },
    });
  }

  async resolveDispute(
    disputeId: string,
    status: DisputeStatus,
    resolutionNotes: string,
    adminId: string,
    adminRoles: string[],
  ) {
    const dispute = await this.prisma.dispute.findUnique({
      where: { id: disputeId },
    });
    if (!dispute) throw new NotFoundException('Dispute not found');

    const updated = await this.prisma.dispute.update({
      where: { id: disputeId },
      data: {
        status,
        assignedAdminId: adminId,
        resolutionNotes,
        resolvedAt:
          status === DisputeStatus.RESOLVED || status === DisputeStatus.CLOSED
            ? new Date()
            : null,
      },
    });

    await this.auditService.log({
      actorId: adminId,
      actorRoles: adminRoles,
      action: 'DISPUTE_UPDATED',
      entityType: 'Dispute',
      entityId: dispute.id,
      beforeData: { status: dispute.status },
      afterData: { status, resolutionNotes },
    });

    return updated;
  }

  async listUserDisputes(userId: string) {
    return this.prisma.dispute.findMany({
      where: {
        OR: [
          { raisedById: userId },
          { sellerOrder: { checkoutOrder: { customerId: userId } } },
          { sellerOrder: { seller: { userId } } },
        ],
      },
      orderBy: { createdAt: 'desc' },
    });
  }
}
