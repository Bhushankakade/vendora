import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  Prisma,
  WalletBucket,
  WalletOwnerType,
  WalletTxDirection,
  WalletTxType,
  WithdrawalStatus,
} from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';

@Injectable()
export class WalletsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
  ) {}

  async getOrCreateSellerWallet(
    sellerId: string,
    tx?: Prisma.TransactionClient,
  ) {
    const client = tx ?? this.prisma;
    return client.wallet.upsert({
      where: { sellerId },
      update: {},
      create: {
        ownerType: WalletOwnerType.SELLER,
        sellerId,
      },
    });
  }

  async getOrCreateCustomerWallet(
    customerId: string,
    tx?: Prisma.TransactionClient,
  ) {
    const client = tx ?? this.prisma;
    return client.wallet.upsert({
      where: { customerId },
      update: {},
      create: {
        ownerType: WalletOwnerType.CUSTOMER,
        customerId,
      },
    });
  }

  /**
   * Idempotent append-only wallet ledger entry.
   */
  async recordTransaction(
    params: {
      walletId: string;
      type: WalletTxType;
      direction: WalletTxDirection;
      bucket: WalletBucket;
      amountPaise: number;
      referenceType: string;
      referenceId: string;
      idempotencyKey: string;
      description: string;
      createdById?: string;
    },
    tx?: Prisma.TransactionClient,
  ) {
    if (params.amountPaise <= 0) {
      throw new BadRequestException('Wallet transaction amount must be > 0');
    }

    const execute = async (client: Prisma.TransactionClient) => {
      const existing = await client.walletTransaction.findUnique({
        where: { idempotencyKey: params.idempotencyKey },
      });
      if (existing) {
        return existing;
      }

      // Lock wallet row for safe concurrent balance updates
      const wallets = await client.$queryRaw<
        Array<{ id: string; pendingPaise: number; availablePaise: number }>
      >`SELECT id, "pendingPaise", "availablePaise" FROM "Wallet" WHERE id = ${params.walletId}::uuid FOR UPDATE`;

      const wallet = wallets[0];
      if (!wallet) throw new NotFoundException('Wallet not found');

      const delta =
        params.direction === WalletTxDirection.CREDIT
          ? params.amountPaise
          : -params.amountPaise;

      const currentBucketBalance =
        params.bucket === WalletBucket.PENDING
          ? wallet.pendingPaise
          : wallet.availablePaise;
      const nextBucketBalance = currentBucketBalance + delta;

      if (
        nextBucketBalance < 0 &&
        params.type !== WalletTxType.FAILED_DELIVERY_CHARGE &&
        params.type !== WalletTxType.REFUND_DEBIT
      ) {
        throw new ConflictException(
          `Insufficient ${params.bucket} wallet balance`,
        );
      }

      await client.wallet.update({
        where: { id: wallet.id },
        data:
          params.bucket === WalletBucket.PENDING
            ? { pendingPaise: nextBucketBalance }
            : { availablePaise: nextBucketBalance },
      });

      return client.walletTransaction.create({
        data: {
          walletId: wallet.id,
          type: params.type,
          direction: params.direction,
          bucket: params.bucket,
          amountPaise: params.amountPaise,
          balanceAfterPaise: nextBucketBalance,
          referenceType: params.referenceType,
          referenceId: params.referenceId,
          idempotencyKey: params.idempotencyKey,
          description: params.description,
          createdById: params.createdById,
        },
      });
    };

    return tx ? execute(tx) : this.prisma.$transaction(execute);
  }

  async getSellerWalletDetails(userId: string) {
    const seller = await this.prisma.seller.findUnique({ where: { userId } });
    if (!seller) throw new NotFoundException('Seller profile not found');

    const wallet = await this.getOrCreateSellerWallet(seller.id);
    const transactions = await this.prisma.walletTransaction.findMany({
      where: { walletId: wallet.id },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
    const withdrawals = await this.prisma.withdrawalRequest.findMany({
      where: { sellerId: seller.id },
      orderBy: { createdAt: 'desc' },
      take: 25,
    });

    return { wallet, transactions, withdrawals };
  }

  async getCustomerWalletDetails(userId: string) {
    const wallet = await this.getOrCreateCustomerWallet(userId);
    const transactions = await this.prisma.walletTransaction.findMany({
      where: { walletId: wallet.id },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
    return { wallet, transactions };
  }

  async requestWithdrawal(userId: string, amountPaise: number) {
    if (amountPaise < 10000) {
      throw new BadRequestException('Minimum withdrawal is ₹100 (10000 paise)');
    }

    const seller = await this.prisma.seller.findUnique({ where: { userId } });
    if (!seller) throw new NotFoundException('Seller profile not found');
    if (!seller.bankAccountJson) {
      throw new BadRequestException(
        'Bank account details must be configured before requesting withdrawal',
      );
    }

    return this.prisma.$transaction(async (tx) => {
      const wallet = await this.getOrCreateSellerWallet(seller.id, tx);

      const withdrawal = await tx.withdrawalRequest.create({
        data: {
          sellerId: seller.id,
          walletId: wallet.id,
          amountPaise,
          status: WithdrawalStatus.PENDING,
          bankAccountSnapshot: seller.bankAccountJson as Prisma.InputJsonValue,
        },
      });

      await this.recordTransaction(
        {
          walletId: wallet.id,
          type: WalletTxType.WITHDRAWAL_HOLD,
          direction: WalletTxDirection.DEBIT,
          bucket: WalletBucket.AVAILABLE,
          amountPaise,
          referenceType: 'WithdrawalRequest',
          referenceId: withdrawal.id,
          idempotencyKey: `withdrawal-hold:${withdrawal.id}`,
          description: `Hold for withdrawal request ${withdrawal.id}`,
          createdById: userId,
        },
        tx,
      );

      return withdrawal;
    });
  }

  async reviewWithdrawal(
    withdrawalId: string,
    approve: boolean,
    adminId: string,
    adminRoles: string[],
    payoutReference?: string,
    rejectionReason?: string,
  ) {
    const req = await this.prisma.withdrawalRequest.findUnique({
      where: { id: withdrawalId },
    });
    if (!req) throw new NotFoundException('Withdrawal request not found');
    if (req.status !== WithdrawalStatus.PENDING) {
      throw new ConflictException(
        `Withdrawal request already processed (${req.status})`,
      );
    }

    return this.prisma.$transaction(async (tx) => {
      if (approve) {
        const updated = await tx.withdrawalRequest.update({
          where: { id: withdrawalId },
          data: {
            status: WithdrawalStatus.PAID,
            reviewedById: adminId,
            reviewedAt: new Date(),
            payoutReference:
              payoutReference ?? `PAYOUT-${Date.now().toString(36).toUpperCase()}`,
            paidAt: new Date(),
          },
        });

        await this.auditService.log(
          {
            actorId: adminId,
            actorRoles: adminRoles,
            action: 'WITHDRAWAL_APPROVED_AND_PAID',
            entityType: 'WithdrawalRequest',
            entityId: req.id,
            afterData: {
              amountPaise: req.amountPaise,
              payoutReference: updated.payoutReference,
            },
          },
          tx,
        );
        return updated;
      }

      if (!rejectionReason?.trim()) {
        throw new BadRequestException('Rejection reason is required');
      }

      const updated = await tx.withdrawalRequest.update({
        where: { id: withdrawalId },
        data: {
          status: WithdrawalStatus.REJECTED,
          reviewedById: adminId,
          reviewedAt: new Date(),
          rejectionReason: rejectionReason.trim(),
        },
      });

      await this.recordTransaction(
        {
          walletId: req.walletId,
          type: WalletTxType.WITHDRAWAL_REVERSAL,
          direction: WalletTxDirection.CREDIT,
          bucket: WalletBucket.AVAILABLE,
          amountPaise: req.amountPaise,
          referenceType: 'WithdrawalRequest',
          referenceId: req.id,
          idempotencyKey: `withdrawal-reversal:${req.id}`,
          description: `Withdrawal rejected: ${rejectionReason.trim()}`,
          createdById: adminId,
        },
        tx,
      );

      await this.auditService.log(
        {
          actorId: adminId,
          actorRoles: adminRoles,
          action: 'WITHDRAWAL_REJECTED',
          entityType: 'WithdrawalRequest',
          entityId: req.id,
          afterData: { rejectionReason },
        },
        tx,
      );

      return updated;
    });
  }

  async adminAdjustWallet(
    walletId: string,
    dto: {
      direction: WalletTxDirection;
      bucket: WalletBucket;
      amountPaise: number;
      reason: string;
    },
    adminId: string,
    adminRoles: string[],
  ) {
    return this.prisma.$transaction(async (tx) => {
      const entry = await this.recordTransaction(
        {
          walletId,
          type: WalletTxType.ADMIN_ADJUSTMENT,
          direction: dto.direction,
          bucket: dto.bucket,
          amountPaise: dto.amountPaise,
          referenceType: 'AdminAdjustment',
          referenceId: walletId,
          idempotencyKey: `admin-adj:${walletId}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`,
          description: dto.reason,
          createdById: adminId,
        },
        tx,
      );

      await this.auditService.log(
        {
          actorId: adminId,
          actorRoles: adminRoles,
          action: 'WALLET_ADMIN_ADJUSTMENT',
          entityType: 'Wallet',
          entityId: walletId,
          afterData: dto,
        },
        tx,
      );

      return entry;
    });
  }
}
