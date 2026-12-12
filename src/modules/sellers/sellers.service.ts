import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  GstStatus,
  NotificationCategory,
  NotificationChannel,
  Prisma,
  RoleName,
  SellerStatus,
  SellerType,
  WalletOwnerType,
} from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { NotificationsService } from '../notifications/notifications.service';

const GSTIN_REGEX = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;

@Injectable()
export class SellersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
    private readonly notificationsService: NotificationsService,
  ) {}

  verifyGstinWithProvider(gstin: string): {
    valid: boolean;
    status: GstStatus;
    rawPayload: Record<string, unknown>;
  } {
    const normalized = gstin.trim().toUpperCase();
    const formatValid = GSTIN_REGEX.test(normalized);
    // In mock mode, GSTINs ending in 'FAIL' or failing regex fail verification
    const simulatedSuspicious = normalized.endsWith('0Z0');
    if (!formatValid || simulatedSuspicious) {
      return {
        valid: false,
        status: simulatedSuspicious ? GstStatus.FLAGGED : GstStatus.INVALID,
        rawPayload: {
          gstin: normalized,
          provider: 'mock-gstn',
          formatValid,
          active: false,
        },
      };
    }
    return {
      valid: true,
      status: GstStatus.VERIFIED,
      rawPayload: {
        gstin: normalized,
        provider: 'mock-gstn',
        formatValid: true,
        active: true,
        verifiedAt: new Date().toISOString(),
      },
    };
  }

  async applyOrResubmit(
    userId: string,
    dto: {
      sellerType: SellerType;
      businessName: string;
      legalName: string;
      panNumber: string;
      gstin?: string;
      continueUnregisteredIfGstinFails?: boolean;
      bankAccountJson?: Record<string, unknown>;
      documents?: Array<{ docType: string; fileUrl: string }>;
    },
  ) {
    const existing = await this.prisma.seller.findUnique({
      where: { userId },
    });

    if (
      existing &&
      existing.status !== SellerStatus.REJECTED &&
      existing.status !== SellerStatus.PENDING
    ) {
      throw new ConflictException(
        `Seller application already exists with status ${existing.status}`,
      );
    }

    let gstinToStore: string | null = dto.gstin
      ? dto.gstin.trim().toUpperCase()
      : null;
    let gstStatus: GstStatus = GstStatus.UNREGISTERED;
    let gstVerifiedAt: Date | null = null;
    let verificationLogData: {
      gstin: string;
      resultStatus: GstStatus;
      rawPayload: Record<string, unknown>;
      flaggedForAdmin: boolean;
    } | null = null;

    if (gstinToStore) {
      const check = this.verifyGstinWithProvider(gstinToStore);
      verificationLogData = {
        gstin: gstinToStore,
        resultStatus: check.status,
        rawPayload: check.rawPayload,
        flaggedForAdmin: !check.valid,
      };

      if (check.valid) {
        gstStatus = GstStatus.VERIFIED;
        gstVerifiedAt = new Date();
      } else if (dto.continueUnregisteredIfGstinFails) {
        // PRD §9.1: If GSTIN verification fails, seller may continue as eligible unregistered seller
        gstStatus = GstStatus.UNREGISTERED;
        gstinToStore = null;
      } else {
        gstStatus = check.status;
      }
    }

    return this.prisma.$transaction(async (tx) => {
      const seller = existing
        ? await tx.seller.update({
            where: { id: existing.id },
            data: {
              sellerType: dto.sellerType,
              businessName: dto.businessName.trim(),
              legalName: dto.legalName.trim(),
              panNumber: dto.panNumber.trim().toUpperCase(),
              gstin: gstinToStore,
              gstStatus,
              gstVerifiedAt,
              status: SellerStatus.PENDING,
              rejectionReason: null,
              bankAccountJson:
                dto.bankAccountJson as Prisma.InputJsonValue | undefined,
            },
          })
        : await tx.seller.create({
            data: {
              userId,
              sellerType: dto.sellerType,
              businessName: dto.businessName.trim(),
              legalName: dto.legalName.trim(),
              panNumber: dto.panNumber.trim().toUpperCase(),
              gstin: gstinToStore,
              gstStatus,
              gstVerifiedAt,
              status: SellerStatus.PENDING,
              bankAccountJson:
                dto.bankAccountJson as Prisma.InputJsonValue | undefined,
            },
          });

      if (dto.documents?.length) {
        await tx.sellerDocument.createMany({
          data: dto.documents.map((doc) => ({
            sellerId: seller.id,
            docType: doc.docType,
            fileUrl: doc.fileUrl,
          })),
        });
      }

      if (verificationLogData) {
        await tx.gstinVerificationLog.create({
          data: {
            sellerId: seller.id,
            gstin: verificationLogData.gstin,
            provider: 'mock-gstn',
            resultStatus: verificationLogData.resultStatus,
            rawPayload:
              verificationLogData.rawPayload as Prisma.InputJsonValue,
            flaggedForAdmin: verificationLogData.flaggedForAdmin,
          },
        });
      }

      await this.auditService.log(
        {
          actorId: userId,
          actorRoles: [RoleName.CUSTOMER],
          action: existing
            ? 'SELLER_APPLICATION_RESUBMITTED'
            : 'SELLER_APPLICATION_SUBMITTED',
          entityType: 'Seller',
          entityId: seller.id,
          afterData: {
            status: seller.status,
            gstStatus: seller.gstStatus,
            sellerType: seller.sellerType,
          },
        },
        tx,
      );

      return tx.seller.findUnique({
        where: { id: seller.id },
        include: { documents: true, commerceSpaces: true },
      });
    });
  }

  async getMySellerProfile(userId: string) {
    const seller = await this.prisma.seller.findUnique({
      where: { userId },
      include: {
        documents: true,
        commerceSpaces: true,
        wallet: true,
        gstLogs: { orderBy: { createdAt: 'desc' }, take: 5 },
      },
    });
    if (!seller) {
      throw new NotFoundException('Seller profile not found');
    }
    return seller;
  }

  async approveSeller(
    sellerId: string,
    adminId: string,
    adminRoles: string[],
    defaultSpaceName?: string,
  ) {
    const seller = await this.prisma.seller.findUnique({
      where: { id: sellerId },
      include: { commerceSpaces: true },
    });
    if (!seller) throw new NotFoundException('Seller not found');
    if (seller.status === SellerStatus.APPROVED) {
      throw new ConflictException('Seller is already approved');
    }

    const result = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.seller.update({
        where: { id: sellerId },
        data: {
          status: SellerStatus.APPROVED,
          approvedAt: new Date(),
          approvedById: adminId,
          rejectionReason: null,
        },
      });

      // Grant SELLER role
      await tx.userRole.upsert({
        where: {
          userId_role: { userId: seller.userId, role: RoleName.SELLER },
        },
        update: {},
        create: {
          userId: seller.userId,
          role: RoleName.SELLER,
          grantedById: adminId,
        },
      });

      // Ensure seller wallet exists
      await tx.wallet.upsert({
        where: { sellerId: seller.id },
        update: {},
        create: {
          ownerType: WalletOwnerType.SELLER,
          sellerId: seller.id,
        },
      });

      // PRD §4.1: Create first commerce space automatically upon approval
      if (seller.commerceSpaces.length === 0) {
        const baseName = defaultSpaceName?.trim() || seller.businessName;
        const slug = `${baseName
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/(^-|-$)/g, '')}-${seller.id.slice(0, 6)}`;

        await tx.commerceSpace.create({
          data: {
            sellerId: seller.id,
            name: baseName,
            slug,
          },
        });
      }

      await this.auditService.log(
        {
          actorId: adminId,
          actorRoles: adminRoles,
          action: 'SELLER_APPROVED',
          entityType: 'Seller',
          entityId: seller.id,
          beforeData: { status: seller.status },
          afterData: { status: updated.status },
        },
        tx,
      );

      return tx.seller.findUnique({
        where: { id: seller.id },
        include: { commerceSpaces: true, wallet: true },
      });
    });

    return result;
  }

  async rejectSeller(
    sellerId: string,
    adminId: string,
    adminRoles: string[],
    reason: string,
  ) {
    if (!reason?.trim()) {
      throw new BadRequestException('Rejection reason is required');
    }
    const seller = await this.prisma.seller.findUnique({
      where: { id: sellerId },
    });
    if (!seller) throw new NotFoundException('Seller not found');

    const updated = await this.prisma.seller.update({
      where: { id: sellerId },
      data: {
        status: SellerStatus.REJECTED,
        rejectionReason: reason.trim(),
      },
    });

    await this.auditService.log({
      actorId: adminId,
      actorRoles: adminRoles,
      action: 'SELLER_REJECTED',
      entityType: 'Seller',
      entityId: seller.id,
      beforeData: { status: seller.status },
      afterData: { status: updated.status, rejectionReason: reason },
    });

    return updated;
  }

  async suspendOrReactivateSeller(
    sellerId: string,
    suspend: boolean,
    reason: string | undefined,
    adminId: string,
    adminRoles: string[],
  ) {
    const seller = await this.prisma.seller.findUnique({
      where: { id: sellerId },
    });
    if (!seller) throw new NotFoundException('Seller not found');

    const nextStatus = suspend
      ? SellerStatus.SUSPENDED
      : SellerStatus.APPROVED;

    const updated = await this.prisma.seller.update({
      where: { id: sellerId },
      data: {
        status: nextStatus,
        suspendedReason: suspend ? (reason ?? 'Suspended by admin') : null,
      },
    });

    await this.auditService.log({
      actorId: adminId,
      actorRoles: adminRoles,
      action: suspend ? 'SELLER_SUSPENDED' : 'SELLER_REACTIVATED',
      entityType: 'Seller',
      entityId: seller.id,
      beforeData: { status: seller.status },
      afterData: { status: nextStatus, reason },
    });

    return updated;
  }

  /**
   * PRD §4.1 & §4.2: Approved sellers can create additional commerce spaces without separate admin approval.
   */
  async createCommerceSpace(
    userId: string,
    dto: {
      name: string;
      description?: string;
      supportEmail?: string;
      supportPhone?: string;
      state?: string;
      codEnabled?: boolean;
    },
  ) {
    const seller = await this.prisma.seller.findUnique({ where: { userId } });
    if (!seller) throw new NotFoundException('Seller profile not found');
    if (seller.status !== SellerStatus.APPROVED) {
      throw new ForbiddenException(
        'Only approved sellers can create commerce spaces',
      );
    }

    const slug = `${dto.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)/g, '')}-${Math.random().toString(36).slice(2, 7)}`;

    return this.prisma.commerceSpace.create({
      data: {
        sellerId: seller.id,
        name: dto.name.trim(),
        slug,
        description: dto.description,
        supportEmail: dto.supportEmail,
        supportPhone: dto.supportPhone,
        state: dto.state ?? 'Maharashtra',
        codEnabled: dto.codEnabled ?? true,
      },
    });
  }

  async listMyCommerceSpaces(userId: string) {
    const seller = await this.prisma.seller.findUnique({ where: { userId } });
    if (!seller) throw new NotFoundException('Seller profile not found');
    return this.prisma.commerceSpace.findMany({
      where: { sellerId: seller.id },
      orderBy: { createdAt: 'asc' },
    });
  }

  async updateCommerceSpace(
    userId: string,
    spaceId: string,
    dto: {
      name?: string;
      description?: string;
      supportEmail?: string;
      supportPhone?: string;
      state?: string;
      codEnabled?: boolean;
      isActive?: boolean;
    },
  ) {
    const space = await this.prisma.commerceSpace.findUnique({
      where: { id: spaceId },
      include: { seller: true },
    });
    if (!space) throw new NotFoundException('Commerce space not found');
    if (space.seller.userId !== userId) {
      throw new ForbiddenException(
        'Cannot update another seller commerce space',
      );
    }

    return this.prisma.commerceSpace.update({
      where: { id: spaceId },
      data: dto,
    });
  }

  async updateBankAccount(
    userId: string,
    bankAccountJson: Record<string, unknown>,
  ) {
    const seller = await this.prisma.seller.findUnique({ where: { userId } });
    if (!seller) throw new NotFoundException('Seller profile not found');

    const updated = await this.prisma.seller.update({
      where: { id: seller.id },
      data: { bankAccountJson: bankAccountJson as Prisma.InputJsonValue },
    });

    await this.auditService.log({
      actorId: userId,
      actorRoles: [RoleName.SELLER],
      action: 'SELLER_BANK_ACCOUNT_UPDATED',
      entityType: 'Seller',
      entityId: seller.id,
    });

    return updated;
  }

  /**
   * PRD §9.1: Weekly GSTIN re-verification job.
   */
  async runWeeklyGstinReverification() {
    const sellers = await this.prisma.seller.findMany({
      where: {
        gstin: { not: null },
        status: SellerStatus.APPROVED,
      },
    });

    let flaggedCount = 0;
    for (const seller of sellers) {
      if (!seller.gstin) continue;
      const check = this.verifyGstinWithProvider(seller.gstin);

      await this.prisma.gstinVerificationLog.create({
        data: {
          sellerId: seller.id,
          gstin: seller.gstin,
          provider: 'mock-gstn',
          resultStatus: check.status,
          rawPayload: check.rawPayload as Prisma.InputJsonValue,
          flaggedForAdmin: !check.valid,
        },
      });

      await this.prisma.seller.update({
        where: { id: seller.id },
        data: {
          gstLastCheckedAt: new Date(),
          gstStatus: check.valid ? GstStatus.VERIFIED : GstStatus.FLAGGED,
        },
      });

      if (!check.valid) {
        flaggedCount++;
        await this.notificationsService.send({
          userId: seller.userId,
          category: NotificationCategory.TRANSACTIONAL,
          templateKey: 'GSTIN_ISSUE',
          vars: { gstin: seller.gstin, status: 'FLAGGED' },
          channels: [NotificationChannel.IN_APP, NotificationChannel.EMAIL],
          mandatory: true,
        });
      }
    }

    return { checked: sellers.length, flagged: flaggedCount };
  }

  async adminReviewGstinLog(
    logId: string,
    adminId: string,
    adminRoles: string[],
    decision: 'VALID' | 'INVALID',
    notes?: string,
  ) {
    const log = await this.prisma.gstinVerificationLog.findUnique({
      where: { id: logId },
      include: { seller: true },
    });
    if (!log) throw new NotFoundException('GSTIN verification log not found');

    const nextStatus =
      decision === 'VALID' ? GstStatus.VERIFIED : GstStatus.INVALID;

    await this.prisma.$transaction(async (tx) => {
      await tx.gstinVerificationLog.update({
        where: { id: logId },
        data: {
          flaggedForAdmin: false,
          adminReviewedById: adminId,
          adminNotes: notes,
          reviewedAt: new Date(),
        },
      });

      await tx.seller.update({
        where: { id: log.sellerId },
        data: {
          gstStatus: nextStatus,
          gstVerifiedAt: decision === 'VALID' ? new Date() : null,
        },
      });

      await this.auditService.log(
        {
          actorId: adminId,
          actorRoles: adminRoles,
          action: 'GSTIN_ADMIN_REVIEWED',
          entityType: 'Seller',
          entityId: log.sellerId,
          afterData: { decision, gstStatus: nextStatus, notes },
        },
        tx,
      );
    });

    await this.notificationsService.send({
      userId: log.seller.userId,
      category: NotificationCategory.TRANSACTIONAL,
      templateKey: 'GSTIN_ISSUE',
      vars: { gstin: log.gstin, status: nextStatus },
      channels: [NotificationChannel.IN_APP, NotificationChannel.EMAIL],
      mandatory: true,
    });

    return { sellerId: log.sellerId, gstStatus: nextStatus };
  }
}
