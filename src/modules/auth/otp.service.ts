import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { OtpPurpose, Prisma } from '@prisma/client';
import { VENDORA_CONSTANTS } from '../../common/constants/business.constants';
import {
  generateNumericOtp,
  hashOtp,
  verifyOtpHash,
} from '../../common/utils/otp.util';
import { PrismaService } from '../../prisma/prisma.service';

@Injectable()
export class OtpService {
  constructor(private readonly prisma: PrismaService) {}

  async createChallenge(
    params: {
      userId?: string;
      purpose: OtpPurpose;
      target: string;
      referenceId?: string;
      ttlMinutes: number;
    },
    tx?: Prisma.TransactionClient,
  ): Promise<{ challengeId: string; otpCode: string; expiresAt: Date }> {
    const client = tx ?? this.prisma;

    // Invalidate any prior active challenges for the same purpose + target + referenceId
    await client.otpChallenge.updateMany({
      where: {
        purpose: params.purpose,
        target: params.target,
        referenceId: params.referenceId ?? null,
        verifiedAt: null,
        invalidatedAt: null,
      },
      data: { invalidatedAt: new Date() },
    });

    const otpCode = generateNumericOtp(6);
    const expiresAt = new Date(Date.now() + params.ttlMinutes * 60 * 1000);

    const challenge = await client.otpChallenge.create({
      data: {
        userId: params.userId,
        purpose: params.purpose,
        target: params.target,
        referenceId: params.referenceId,
        codeHash: hashOtp(otpCode),
        attempts: 0,
        maxAttempts: VENDORA_CONSTANTS.OTP_MAX_ATTEMPTS,
        resendCount: 0,
        maxResends: VENDORA_CONSTANTS.OTP_MAX_RESENDS,
        expiresAt,
      },
    });

    return { challengeId: challenge.id, otpCode, expiresAt };
  }

  async resendChallenge(params: {
    purpose: OtpPurpose;
    target: string;
    referenceId?: string;
    ttlMinutes: number;
  }): Promise<{ challengeId: string; otpCode: string; expiresAt: Date; resendCount: number }> {
    const existing = await this.prisma.otpChallenge.findFirst({
      where: {
        purpose: params.purpose,
        target: params.target,
        referenceId: params.referenceId ?? null,
        verifiedAt: null,
        invalidatedAt: null,
      },
      orderBy: { createdAt: 'desc' },
    });

    if (!existing) {
      throw new NotFoundException('No active OTP challenge found to resend');
    }

    if (existing.resendCount >= existing.maxResends) {
      throw new BadRequestException(
        `Maximum OTP resend limit (${existing.maxResends}) exceeded`,
      );
    }

    const otpCode = generateNumericOtp(6);
    const expiresAt = new Date(Date.now() + params.ttlMinutes * 60 * 1000);

    const updated = await this.prisma.otpChallenge.update({
      where: { id: existing.id },
      data: {
        codeHash: hashOtp(otpCode),
        attempts: 0,
        resendCount: { increment: 1 },
        expiresAt,
      },
    });

    return {
      challengeId: updated.id,
      otpCode,
      expiresAt,
      resendCount: updated.resendCount,
    };
  }

  async verifyChallenge(
    params: {
      purpose: OtpPurpose;
      target: string;
      referenceId?: string;
      code: string;
    },
    tx?: Prisma.TransactionClient,
  ): Promise<{ challengeId: string }> {
    const client = tx ?? this.prisma;
    const challenge = await client.otpChallenge.findFirst({
      where: {
        purpose: params.purpose,
        target: params.target,
        referenceId: params.referenceId ?? null,
        verifiedAt: null,
        invalidatedAt: null,
      },
      orderBy: { createdAt: 'desc' },
    });

    if (!challenge) {
      throw new BadRequestException('No active OTP challenge found');
    }

    if (challenge.expiresAt.getTime() < Date.now()) {
      await client.otpChallenge.update({
        where: { id: challenge.id },
        data: { invalidatedAt: new Date() },
      });
      throw new BadRequestException('OTP has expired');
    }

    if (challenge.attempts >= challenge.maxAttempts) {
      await client.otpChallenge.update({
        where: { id: challenge.id },
        data: { invalidatedAt: new Date() },
      });
      throw new BadRequestException(
        `Maximum OTP verification attempts (${challenge.maxAttempts}) exceeded`,
      );
    }

    const matches = verifyOtpHash(params.code, challenge.codeHash);
    if (!matches) {
      const nextAttempts = challenge.attempts + 1;
      await client.otpChallenge.update({
        where: { id: challenge.id },
        data: {
          attempts: nextAttempts,
          invalidatedAt:
            nextAttempts >= challenge.maxAttempts ? new Date() : null,
        },
      });
      const remaining = challenge.maxAttempts - nextAttempts;
      throw new BadRequestException(
        remaining > 0
          ? `Invalid OTP. ${remaining} attempt(s) remaining`
          : 'Invalid OTP. Maximum attempts exceeded',
      );
    }

    await client.otpChallenge.update({
      where: { id: challenge.id },
      data: { verifiedAt: new Date() },
    });

    return { challengeId: challenge.id };
  }
}
