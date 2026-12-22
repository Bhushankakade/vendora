import { Injectable, NotFoundException, Optional } from '@nestjs/common';
import {
  DisputeStatus,
  ProductModerationStatus,
  RefundStatus,
  RoleName,
  SellerStatus,
  WithdrawalStatus,
} from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import {
  CACHE_KEYS,
  RedisCacheService,
} from '../../redis/redis-cache.service';
import { AuditService } from '../audit/audit.service';

@Injectable()
export class AdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
    @Optional() private readonly cache?: RedisCacheService,
  ) {}

  async getDashboardAnalytics() {
    const [
      totalUsers,
      totalSellers,
      pendingSellers,
      pendingProducts,
      totalCheckoutOrders,
      pendingWithdrawals,
      escalatedRefunds,
      openDisputes,
    ] = await Promise.all([
      this.prisma.user.count(),
      this.prisma.seller.count(),
      this.prisma.seller.count({ where: { status: 'PENDING' } }),
      this.prisma.product.count({ where: { moderationStatus: 'PENDING' } }),
      this.prisma.checkoutOrder.count(),
      this.prisma.withdrawalRequest.count({ where: { status: 'PENDING' } }),
      this.prisma.refund.count({ where: { status: 'ESCALATED_ADMIN' } }),
      this.prisma.dispute.count({ where: { status: 'OPEN' } }),
    ]);

    return {
      totalUsers,
      totalSellers,
      pendingSellers,
      pendingProducts,
      totalCheckoutOrders,
      pendingWithdrawals,
      escalatedRefunds,
      openDisputes,
    };
  }

  async updateSellerCommission(
    sellerId: string,
    commissionRateBps: number,
    adminId: string,
    adminRoles: string[],
  ) {
    const seller = await this.prisma.seller.findUnique({
      where: { id: sellerId },
    });
    if (!seller) throw new NotFoundException('Seller not found');

    const updated = await this.prisma.seller.update({
      where: { id: sellerId },
      data: { commissionRateBps },
    });

    await this.auditService.log({
      actorId: adminId,
      actorRoles: adminRoles,
      action: 'SELLER_COMMISSION_UPDATED',
      entityType: 'Seller',
      entityId: sellerId,
      beforeData: { commissionRateBps: seller.commissionRateBps },
      afterData: { commissionRateBps },
    });

    return updated;
  }

  async updateCategoryCommission(
    categoryId: string,
    commissionRateBps: number,
    adminId: string,
    adminRoles: string[],
  ) {
    const cat = await this.prisma.category.findUnique({
      where: { id: categoryId },
    });
    if (!cat) throw new NotFoundException('Category not found');

    const updated = await this.prisma.category.update({
      where: { id: categoryId },
      data: { commissionRateBps },
    });
    await this.cache?.del(CACHE_KEYS.CATEGORIES);

    await this.auditService.log({
      actorId: adminId,
      actorRoles: adminRoles,
      action: 'CATEGORY_COMMISSION_UPDATED',
      entityType: 'Category',
      entityId: categoryId,
      beforeData: { commissionRateBps: cat.commissionRateBps },
      afterData: { commissionRateBps },
    });

    return updated;
  }

  async listUsers(limit = 50) {
    return this.prisma.user.findMany({
      select: {
        id: true,
        email: true,
        phone: true,
        fullName: true,
        isActive: true,
        preferredLanguage: true,
        createdAt: true,
        roles: { select: { role: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: Math.min(limit, 200),
    });
  }

  async setUserActiveStatus(
    userId: string,
    isActive: boolean,
    adminId: string,
    adminRoles: string[],
  ) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new NotFoundException('User not found');

    const updated = await this.prisma.user.update({
      where: { id: userId },
      data: { isActive },
      select: { id: true, email: true, isActive: true },
    });

    await this.auditService.log({
      actorId: adminId,
      actorRoles: adminRoles,
      action: isActive ? 'USER_ACTIVATED' : 'USER_DEACTIVATED',
      entityType: 'User',
      entityId: userId,
      beforeData: { isActive: user.isActive },
      afterData: { isActive },
    });

    return updated;
  }

  async grantRole(
    userId: string,
    role: RoleName,
    adminId: string,
    adminRoles: string[],
  ) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new NotFoundException('User not found');

    const granted = await this.prisma.userRole.upsert({
      where: { userId_role: { userId, role } },
      update: {},
      create: { userId, role, grantedById: adminId },
    });

    await this.auditService.log({
      actorId: adminId,
      actorRoles: adminRoles,
      action: 'USER_ROLE_GRANTED',
      entityType: 'User',
      entityId: userId,
      afterData: { role },
    });

    return granted;
  }

  async listSellers(status?: SellerStatus) {
    return this.prisma.seller.findMany({
      where: status ? { status } : undefined,
      include: {
        user: { select: { id: true, email: true, fullName: true } },
        commerceSpaces: true,
      },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
  }

  async listProductsForModeration(status?: ProductModerationStatus) {
    return this.prisma.product.findMany({
      where: status ? { moderationStatus: status } : undefined,
      include: {
        commerceSpace: { select: { id: true, name: true } },
        variants: true,
        category: true,
      },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
  }

  async listFlaggedGstinLogs() {
    return this.prisma.gstinVerificationLog.findMany({
      where: { flaggedForAdmin: true },
      include: {
        seller: { select: { id: true, businessName: true, gstin: true } },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async listWithdrawals(status?: WithdrawalStatus) {
    return this.prisma.withdrawalRequest.findMany({
      where: status ? { status } : undefined,
      include: {
        seller: { select: { id: true, businessName: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
  }

  async listRefunds(status?: RefundStatus) {
    return this.prisma.refund.findMany({
      where: status ? { status } : undefined,
      include: {
        attempts: { orderBy: { attemptNumber: 'asc' } },
        sellerOrder: { select: { id: true, sellerOrderNumber: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
  }

  async listDisputes(status?: DisputeStatus) {
    return this.prisma.dispute.findMany({
      where: status ? { status } : undefined,
      include: {
        sellerOrder: { select: { id: true, sellerOrderNumber: true, status: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
  }
}
