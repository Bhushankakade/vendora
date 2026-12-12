import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Language } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';

@Injectable()
export class UsersService {
  constructor(private readonly prisma: PrismaService) {}

  async getProfile(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        phone: true,
        fullName: true,
        isActive: true,
        emailVerified: true,
        phoneVerified: true,
        preferredLanguage: true,
        createdAt: true,
        roles: { select: { role: true, createdAt: true } },
      },
    });
    if (!user) throw new NotFoundException('User not found');
    return {
      ...user,
      roles: user.roles.map((r) => r.role),
    };
  }

  async updateProfile(
    userId: string,
    dto: { fullName?: string; phone?: string; preferredLanguage?: Language },
  ) {
    return this.prisma.user.update({
      where: { id: userId },
      data: dto,
      select: {
        id: true,
        email: true,
        phone: true,
        fullName: true,
        preferredLanguage: true,
      },
    });
  }

  async listAddresses(userId: string) {
    return this.prisma.address.findMany({
      where: { userId },
      orderBy: [{ isDefault: 'desc' }, { createdAt: 'desc' }],
    });
  }

  async addAddress(
    userId: string,
    dto: {
      label?: string;
      recipientName: string;
      phone: string;
      line1: string;
      line2?: string;
      city: string;
      state: string;
      postalCode: string;
      isDefault?: boolean;
    },
  ) {
    return this.prisma.$transaction(async (tx) => {
      if (dto.isDefault) {
        await tx.address.updateMany({
          where: { userId },
          data: { isDefault: false },
        });
      }
      return tx.address.create({
        data: {
          userId,
          label: dto.label ?? 'Home',
          recipientName: dto.recipientName,
          phone: dto.phone,
          line1: dto.line1,
          line2: dto.line2,
          city: dto.city,
          state: dto.state,
          postalCode: dto.postalCode,
          country: 'IN',
          isDefault: dto.isDefault ?? false,
        },
      });
    });
  }

  async updateAddress(
    userId: string,
    addressId: string,
    dto: {
      label?: string;
      recipientName?: string;
      phone?: string;
      line1?: string;
      line2?: string;
      city?: string;
      state?: string;
      postalCode?: string;
      isDefault?: boolean;
    },
  ) {
    const existing = await this.prisma.address.findUnique({
      where: { id: addressId },
    });
    if (!existing) throw new NotFoundException('Address not found');
    if (existing.userId !== userId) {
      throw new ForbiddenException('Cannot modify another user address');
    }

    return this.prisma.$transaction(async (tx) => {
      if (dto.isDefault) {
        await tx.address.updateMany({
          where: { userId },
          data: { isDefault: false },
        });
      }
      return tx.address.update({
        where: { id: addressId },
        data: dto,
      });
    });
  }

  async deleteAddress(userId: string, addressId: string) {
    const existing = await this.prisma.address.findUnique({
      where: { id: addressId },
    });
    if (!existing) throw new NotFoundException('Address not found');
    if (existing.userId !== userId) {
      throw new ForbiddenException('Cannot delete another user address');
    }
    await this.prisma.address.delete({ where: { id: addressId } });
    return { deleted: true };
  }
}
