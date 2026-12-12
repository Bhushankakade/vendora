import {
  BadRequestException,
  ConflictException,
  Injectable,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Language, OtpPurpose, RoleName } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import * as crypto from 'crypto';
import { VENDORA_CONSTANTS } from '../../common/constants/business.constants';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { MailService } from '../mail/mail.service';
import { SmsService } from '../notifications/sms.service';
import { OtpService } from './otp.service';

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    private readonly otpService: OtpService,
    private readonly auditService: AuditService,
    @Optional() private readonly mailService?: MailService,
    @Optional() private readonly smsService?: SmsService,
  ) {}

  private hashRefreshToken(token: string): string {
    return crypto.createHash('sha256').update(token).digest('hex');
  }

  private async issueTokens(userId: string, email: string, roles: RoleName[]) {
    const payload = { sub: userId, email, roles };
    const accessToken = await this.jwtService.signAsync(payload, {
      secret: this.configService.getOrThrow<string>('JWT_ACCESS_SECRET'),
      expiresIn: this.configService.get<string>('JWT_ACCESS_EXPIRES_IN') ?? '15m',
    } as any);

    const refreshToken = crypto.randomBytes(48).toString('hex');
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

    await this.prisma.refreshToken.create({
      data: {
        userId,
        tokenHash: this.hashRefreshToken(refreshToken),
        expiresAt,
      },
    });

    return { accessToken, refreshToken };
  }

  async register(dto: {
    email: string;
    password: string;
    fullName: string;
    phone?: string;
    preferredLanguage?: Language;
  }) {
    const emailNormalized = dto.email.trim().toLowerCase();
    const existing = await this.prisma.user.findFirst({
      where: {
        OR: [
          { email: emailNormalized },
          ...(dto.phone ? [{ phone: dto.phone }] : []),
        ],
      },
    });
    if (existing) {
      throw new ConflictException('Email or phone already registered');
    }

    const saltRounds = Number(
      this.configService.get<string>('BCRYPT_SALT_ROUNDS') ?? 10,
    );
    const passwordHash = await bcrypt.hash(dto.password, saltRounds);

    const user = await this.prisma.$transaction(async (tx) => {
      const created = await tx.user.create({
        data: {
          email: emailNormalized,
          phone: dto.phone,
          passwordHash,
          fullName: dto.fullName.trim(),
          preferredLanguage: dto.preferredLanguage ?? Language.EN,
          roles: {
            create: { role: RoleName.CUSTOMER }, // PRD §2.1: CUSTOMER by default
          },
          notificationPreference: {
            create: {},
          },
        },
        include: { roles: true },
      });

      await this.auditService.log(
        {
          actorId: created.id,
          actorRoles: [RoleName.CUSTOMER],
          action: 'USER_REGISTERED',
          entityType: 'User',
          entityId: created.id,
          afterData: { email: created.email, roles: [RoleName.CUSTOMER] },
        },
        tx,
      );

      return created;
    });

    const roles = user.roles.map((r) => r.role);
    const tokens = await this.issueTokens(user.id, user.email, roles);

    // Issue email verification OTP and dispatch via Mailpit/SMTP
    const otpChallenge = await this.otpService.createChallenge({
      userId: user.id,
      purpose: OtpPurpose.AUTH_VERIFY,
      target: user.email,
      ttlMinutes: VENDORA_CONSTANTS.AUTH_OTP_TTL_MINUTES,
    });
    if (this.mailService) {
      await this.mailService.sendOtpEmail({
        to: user.email,
        fullName: user.fullName,
        otp: otpChallenge.otpCode,
        purposeLabel: 'Email Verification',
        ttlMinutes: VENDORA_CONSTANTS.AUTH_OTP_TTL_MINUTES,
      });
    }
    const isProd = this.configService.get('NODE_ENV') === 'production';

    return {
      user: {
        id: user.id,
        email: user.email,
        phone: user.phone,
        fullName: user.fullName,
        preferredLanguage: user.preferredLanguage,
        roles,
      },
      ...tokens,
      verificationOtp: {
        challengeId: otpChallenge.challengeId,
        expiresAt: otpChallenge.expiresAt,
        ...(isProd ? {} : { devOtp: otpChallenge.otpCode }),
      },
    };
  }

  async login(dto: { email: string; password: string }) {
    const emailNormalized = dto.email.trim().toLowerCase();
    const user = await this.prisma.user.findUnique({
      where: { email: emailNormalized },
      include: { roles: true },
    });

    if (!user || !(await bcrypt.compare(dto.password, user.passwordHash))) {
      throw new UnauthorizedException('Invalid email or password');
    }
    if (!user.isActive) {
      throw new UnauthorizedException('Account is suspended or deactivated');
    }

    const roles = user.roles.map((r) => r.role);
    const tokens = await this.issueTokens(user.id, user.email, roles);

    return {
      user: {
        id: user.id,
        email: user.email,
        phone: user.phone,
        fullName: user.fullName,
        preferredLanguage: user.preferredLanguage,
        roles,
      },
      ...tokens,
    };
  }

  async refresh(refreshToken: string) {
    const tokenHash = this.hashRefreshToken(refreshToken);
    const existing = await this.prisma.refreshToken.findUnique({
      where: { tokenHash },
      include: { user: { include: { roles: true } } },
    });

    if (
      !existing ||
      existing.revokedAt ||
      existing.expiresAt.getTime() < Date.now()
    ) {
      throw new UnauthorizedException('Invalid or expired refresh token');
    }

    if (!existing.user.isActive) {
      throw new UnauthorizedException('Account is inactive');
    }

    await this.prisma.refreshToken.update({
      where: { id: existing.id },
      data: { revokedAt: new Date() },
    });

    const roles = existing.user.roles.map((r) => r.role);
    return this.issueTokens(existing.user.id, existing.user.email, roles);
  }

  async logout(refreshToken: string) {
    const tokenHash = this.hashRefreshToken(refreshToken);
    await this.prisma.refreshToken.updateMany({
      where: { tokenHash, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    return { loggedOut: true };
  }

  async requestVerificationOtp(userId: string, target: string) {
    const normalizedTarget = target.includes('@')
      ? target.trim().toLowerCase()
      : target.trim();
    const challenge = await this.otpService.createChallenge({
      userId,
      purpose: OtpPurpose.AUTH_VERIFY,
      target: normalizedTarget,
      ttlMinutes: VENDORA_CONSTANTS.AUTH_OTP_TTL_MINUTES,
    });
    if (normalizedTarget.includes('@') && this.mailService) {
      await this.mailService.sendOtpEmail({
        to: normalizedTarget,
        otp: challenge.otpCode,
        purposeLabel: 'Contact Verification',
        ttlMinutes: VENDORA_CONSTANTS.AUTH_OTP_TTL_MINUTES,
      });
    } else if (!normalizedTarget.includes('@') && this.smsService) {
      await this.smsService.sendSms(
        normalizedTarget,
        `Your Vendora verification OTP is ${challenge.otpCode}. Valid for ${VENDORA_CONSTANTS.AUTH_OTP_TTL_MINUTES} minutes.`,
      );
    }
    const isProd = this.configService.get('NODE_ENV') === 'production';
    return {
      challengeId: challenge.challengeId,
      expiresAt: challenge.expiresAt,
      ...(isProd ? {} : { devOtp: challenge.otpCode }),
    };
  }

  async verifyContactOtp(userId: string, target: string, code: string) {
    await this.otpService.verifyChallenge({
      purpose: OtpPurpose.AUTH_VERIFY,
      target,
      code,
    });

    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new BadRequestException('User not found');

    if (user.email === target.toLowerCase()) {
      await this.prisma.user.update({
        where: { id: userId },
        data: { emailVerified: true },
      });
    } else if (user.phone === target) {
      await this.prisma.user.update({
        where: { id: userId },
        data: { phoneVerified: true },
      });
    }

    return { verified: true, target };
  }

  async requestPasswordReset(email: string) {
    const emailNormalized = email.trim().toLowerCase();
    const user = await this.prisma.user.findUnique({
      where: { email: emailNormalized },
    });
    if (!user) {
      // Return generic success to avoid email enumeration
      return { requested: true };
    }
    const challenge = await this.otpService.createChallenge({
      userId: user.id,
      purpose: OtpPurpose.AUTH_VERIFY,
      target: emailNormalized,
      referenceId: 'PASSWORD_RESET',
      ttlMinutes: VENDORA_CONSTANTS.AUTH_OTP_TTL_MINUTES,
    });
    if (this.mailService) {
      await this.mailService.sendOtpEmail({
        to: emailNormalized,
        fullName: user.fullName,
        otp: challenge.otpCode,
        purposeLabel: 'Password Reset',
        ttlMinutes: VENDORA_CONSTANTS.AUTH_OTP_TTL_MINUTES,
      });
    }
    const isProd = this.configService.get('NODE_ENV') === 'production';
    return {
      requested: true,
      challengeId: challenge.challengeId,
      expiresAt: challenge.expiresAt,
      ...(isProd ? {} : { devOtp: challenge.otpCode }),
    };
  }

  async resetPassword(email: string, code: string, newPassword: string) {
    const emailNormalized = email.trim().toLowerCase();
    const user = await this.prisma.user.findUnique({
      where: { email: emailNormalized },
    });
    if (!user) {
      throw new BadRequestException('Invalid password reset request');
    }

    await this.otpService.verifyChallenge({
      purpose: OtpPurpose.AUTH_VERIFY,
      target: emailNormalized,
      referenceId: 'PASSWORD_RESET',
      code,
    });

    const saltRounds = Number(
      this.configService.get<string>('BCRYPT_SALT_ROUNDS') ?? 10,
    );
    const passwordHash = await bcrypt.hash(newPassword, saltRounds);

    await this.prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: user.id },
        data: { passwordHash },
      });
      await tx.refreshToken.updateMany({
        where: { userId: user.id, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      await this.auditService.log(
        {
          actorId: user.id,
          actorRoles: [],
          action: 'PASSWORD_RESET',
          entityType: 'User',
          entityId: user.id,
        },
        tx,
      );
    });

    return { reset: true };
  }
}
