import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ProductModerationStatus, SellerStatus } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';

@Injectable()
export class CartService {
  constructor(private readonly prisma: PrismaService) {}

  async getOrCreateCart(userId: string) {
    return this.prisma.cart.upsert({
      where: { userId },
      update: {},
      create: { userId },
      include: {
        items: {
          include: {
            variant: {
              include: {
                product: {
                  include: {
                    commerceSpace: {
                      select: {
                        id: true,
                        name: true,
                        slug: true,
                        codEnabled: true,
                        sellerId: true,
                      },
                    },
                    images: { where: { isPrimary: true }, take: 1 },
                  },
                },
              },
            },
          },
          orderBy: { createdAt: 'asc' },
        },
      },
    });
  }

  async addItem(userId: string, variantId: string, quantity: number) {
    if (quantity < 1) {
      throw new BadRequestException('Quantity must be at least 1');
    }

    const variant = await this.prisma.productVariant.findUnique({
      where: { id: variantId },
      include: {
        product: {
          include: {
            commerceSpace: { include: { seller: true } },
          },
        },
      },
    });

    if (
      !variant ||
      !variant.isActive ||
      !variant.product.isActive ||
      variant.product.moderationStatus !== ProductModerationStatus.APPROVED ||
      !variant.product.commerceSpace.isActive ||
      variant.product.commerceSpace.seller.status !== SellerStatus.APPROVED
    ) {
      throw new BadRequestException('Product variant is not available');
    }

    const cart = await this.prisma.cart.upsert({
      where: { userId },
      update: {},
      create: { userId },
    });

    const existingItem = await this.prisma.cartItem.findUnique({
      where: { cartId_variantId: { cartId: cart.id, variantId } },
    });

    const desiredQty = (existingItem?.quantity ?? 0) + quantity;
    const availableQty = variant.stockQty - variant.reservedQty;
    if (availableQty < desiredQty) {
      throw new BadRequestException(
        `Insufficient stock. Available: ${Math.max(0, availableQty)}`,
      );
    }

    await this.prisma.cartItem.upsert({
      where: { cartId_variantId: { cartId: cart.id, variantId } },
      update: { quantity: desiredQty },
      create: { cartId: cart.id, variantId, quantity: desiredQty },
    });

    return this.getOrCreateCart(userId);
  }

  async updateItemQuantity(
    userId: string,
    variantId: string,
    quantity: number,
  ) {
    const cart = await this.prisma.cart.findUnique({ where: { userId } });
    if (!cart) throw new NotFoundException('Cart not found');

    if (quantity <= 0) {
      await this.prisma.cartItem.deleteMany({
        where: { cartId: cart.id, variantId },
      });
      return this.getOrCreateCart(userId);
    }

    const variant = await this.prisma.productVariant.findUnique({
      where: { id: variantId },
    });
    if (!variant) throw new NotFoundException('Variant not found');

    const availableQty = variant.stockQty - variant.reservedQty;
    if (availableQty < quantity) {
      throw new BadRequestException(
        `Insufficient stock. Available: ${Math.max(0, availableQty)}`,
      );
    }

    await this.prisma.cartItem.update({
      where: { cartId_variantId: { cartId: cart.id, variantId } },
      data: { quantity },
    });

    return this.getOrCreateCart(userId);
  }

  async removeItem(userId: string, variantId: string) {
    const cart = await this.prisma.cart.findUnique({ where: { userId } });
    if (!cart) throw new NotFoundException('Cart not found');
    await this.prisma.cartItem.deleteMany({
      where: { cartId: cart.id, variantId },
    });
    return this.getOrCreateCart(userId);
  }

  async clearCart(userId: string) {
    const cart = await this.prisma.cart.findUnique({ where: { userId } });
    if (!cart) return { cleared: true };
    await this.prisma.cartItem.deleteMany({ where: { cartId: cart.id } });
    return { cleared: true };
  }
}
