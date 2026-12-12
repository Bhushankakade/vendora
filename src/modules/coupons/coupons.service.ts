import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { CouponScope, DiscountType } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';

export interface PricedCartItemForCoupon {
  productId: string;
  sellerId: string;
  commerceSpaceId: string;
  lineTotalPaise: number;
}

@Injectable()
export class CouponsService {
  constructor(private readonly prisma: PrismaService) {}

  async createPlatformCoupon(
    adminId: string,
    dto: {
      code: string;
      discountType: DiscountType;
      discountValue: number;
      maxDiscountPaise?: number;
      minOrderPaise?: number;
      usageLimitTotal?: number;
      usageLimitPerUser?: number;
      startsAt: Date;
      expiresAt: Date;
    },
  ) {
    const code = dto.code.trim().toUpperCase();
    const exists = await this.prisma.coupon.findUnique({ where: { code } });
    if (exists) throw new ConflictException('Coupon code already exists');

    return this.prisma.coupon.create({
      data: {
        code,
        scope: CouponScope.PLATFORM,
        discountType: dto.discountType,
        discountValue: dto.discountValue,
        maxDiscountPaise: dto.maxDiscountPaise,
        minOrderPaise: dto.minOrderPaise ?? 0,
        usageLimitTotal: dto.usageLimitTotal,
        usageLimitPerUser: dto.usageLimitPerUser ?? 1,
        startsAt: dto.startsAt,
        expiresAt: dto.expiresAt,
        createdById: adminId,
      },
    });
  }

  async createSellerCoupon(
    userId: string,
    dto: {
      code: string;
      scope: 'SELLER' | 'COMMERCE_SPACE' | 'PRODUCT';
      commerceSpaceId?: string;
      productId?: string;
      discountType: DiscountType;
      discountValue: number;
      maxDiscountPaise?: number;
      minOrderPaise?: number;
      usageLimitTotal?: number;
      usageLimitPerUser?: number;
      startsAt: Date;
      expiresAt: Date;
    },
  ) {
    const seller = await this.prisma.seller.findUnique({ where: { userId } });
    if (!seller) throw new NotFoundException('Seller profile not found');

    if (dto.scope === 'COMMERCE_SPACE') {
      if (!dto.commerceSpaceId) {
        throw new BadRequestException('commerceSpaceId is required');
      }
      const space = await this.prisma.commerceSpace.findUnique({
        where: { id: dto.commerceSpaceId },
      });
      if (!space || space.sellerId !== seller.id) {
        throw new ForbiddenException('Commerce space does not belong to seller');
      }
    }

    if (dto.scope === 'PRODUCT') {
      if (!dto.productId) {
        throw new BadRequestException('productId is required');
      }
      const product = await this.prisma.product.findUnique({
        where: { id: dto.productId },
        include: { commerceSpace: true },
      });
      if (!product || product.commerceSpace.sellerId !== seller.id) {
        throw new ForbiddenException('Product does not belong to seller');
      }
    }

    const code = dto.code.trim().toUpperCase();
    const exists = await this.prisma.coupon.findUnique({ where: { code } });
    if (exists) throw new ConflictException('Coupon code already exists');

    return this.prisma.coupon.create({
      data: {
        code,
        scope: dto.scope as CouponScope,
        sellerId: seller.id,
        commerceSpaceId: dto.commerceSpaceId,
        productId: dto.productId,
        discountType: dto.discountType,
        discountValue: dto.discountValue,
        maxDiscountPaise: dto.maxDiscountPaise,
        minOrderPaise: dto.minOrderPaise ?? 0,
        usageLimitTotal: dto.usageLimitTotal,
        usageLimitPerUser: dto.usageLimitPerUser ?? 1,
        startsAt: dto.startsAt,
        expiresAt: dto.expiresAt,
        createdById: userId,
      },
    });
  }

  async listSellerCoupons(userId: string) {
    const seller = await this.prisma.seller.findUnique({ where: { userId } });
    if (!seller) throw new NotFoundException('Seller profile not found');
    return this.prisma.coupon.findMany({
      where: { sellerId: seller.id },
      orderBy: { createdAt: 'desc' },
    });
  }

  async listActivePlatformCoupons() {
    const now = new Date();
    return this.prisma.coupon.findMany({
      where: {
        scope: CouponScope.PLATFORM,
        isActive: true,
        startsAt: { lte: now },
        expiresAt: { gte: now },
      },
      orderBy: { expiresAt: 'asc' },
    });
  }

  async deactivateCoupon(userId: string, roles: string[], couponId: string) {
    const coupon = await this.prisma.coupon.findUnique({
      where: { id: couponId },
      include: { seller: true },
    });
    if (!coupon) throw new NotFoundException('Coupon not found');
    const isAdmin = roles.includes('ADMIN') || roles.includes('SUPER_ADMIN');
    if (!isAdmin && coupon.seller?.userId !== userId) {
      throw new ForbiddenException('Cannot deactivate another seller coupon');
    }
    return this.prisma.coupon.update({
      where: { id: couponId },
      data: { isActive: false },
    });
  }

  async validateAndCalculateDiscount(params: {
    code: string;
    userId: string;
    items: PricedCartItemForCoupon[];
  }) {
    const code = params.code.trim().toUpperCase();
    const coupon = await this.prisma.coupon.findUnique({ where: { code } });
    if (!coupon || !coupon.isActive) {
      throw new BadRequestException('Invalid or inactive coupon code');
    }

    const now = new Date();
    if (now < coupon.startsAt || now > coupon.expiresAt) {
      throw new BadRequestException('Coupon is not active at this time');
    }

    if (
      coupon.usageLimitTotal !== null &&
      coupon.usedCount >= coupon.usageLimitTotal
    ) {
      throw new BadRequestException('Coupon total usage limit reached');
    }

    const userUsage = await this.prisma.couponRedemption.count({
      where: { couponId: coupon.id, userId: params.userId },
    });
    if (userUsage >= coupon.usageLimitPerUser) {
      throw new BadRequestException('Coupon per-user usage limit reached');
    }

    const eligibleItems = params.items.filter((item) => {
      if (coupon.scope === CouponScope.PLATFORM) return true;
      if (coupon.scope === CouponScope.SELLER) {
        return item.sellerId === coupon.sellerId;
      }
      if (coupon.scope === CouponScope.COMMERCE_SPACE) {
        return item.commerceSpaceId === coupon.commerceSpaceId;
      }
      if (coupon.scope === CouponScope.PRODUCT) {
        return item.productId === coupon.productId;
      }
      return false;
    });

    const eligibleSubtotalPaise = eligibleItems.reduce(
      (sum, item) => sum + item.lineTotalPaise,
      0,
    );

    if (eligibleSubtotalPaise === 0) {
      throw new BadRequestException(
        'Coupon does not apply to any items in cart',
      );
    }

    if (eligibleSubtotalPaise < coupon.minOrderPaise) {
      throw new BadRequestException(
        `Minimum eligible order amount is ₹${(coupon.minOrderPaise / 100).toFixed(2)}`,
      );
    }

    let discountPaise = 0;
    if (coupon.discountType === DiscountType.FLAT_PAISE) {
      discountPaise = Math.min(coupon.discountValue, eligibleSubtotalPaise);
    } else {
      discountPaise = Math.round(
        (eligibleSubtotalPaise * coupon.discountValue) / 10000,
      );
      if (coupon.maxDiscountPaise !== null) {
        discountPaise = Math.min(discountPaise, coupon.maxDiscountPaise);
      }
      discountPaise = Math.min(discountPaise, eligibleSubtotalPaise);
    }

    return {
      coupon,
      eligibleSubtotalPaise,
      discountPaise,
      eligibleProductIds: new Set(eligibleItems.map((i) => i.productId)),
    };
  }
}
