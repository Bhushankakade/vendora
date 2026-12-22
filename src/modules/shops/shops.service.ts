import { Injectable, NotFoundException, Optional } from '@nestjs/common';
import { ProductModerationStatus, SellerStatus } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import {
  CACHE_KEYS,
  RedisCacheService,
} from '../../redis/redis-cache.service';

@Injectable()
export class ShopsService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly cache?: RedisCacheService,
  ) {}

  async listPublicShops(params: { q?: string; page?: number; limit?: number }) {
    const page = Math.max(1, params.page ?? 1);
    const limit = Math.min(50, Math.max(1, params.limit ?? 20));
    const qNorm = (params.q ?? '').trim().toLowerCase();
    const cacheKey = `${CACHE_KEYS.SHOPS_LIST_PREFIX}${page}:${limit}:${qNorm}`;

    const load = async () => {
      const where = {
        isActive: true,
        seller: { status: SellerStatus.APPROVED },
        ...(params.q
          ? {
              OR: [
                { name: { contains: params.q, mode: 'insensitive' as const } },
                {
                  description: {
                    contains: params.q,
                    mode: 'insensitive' as const,
                  },
                },
              ],
            }
          : {}),
      };

      const [items, total] = await this.prisma.$transaction([
        this.prisma.commerceSpace.findMany({
          where,
          select: {
            id: true,
            name: true,
            slug: true,
            description: true,
            logoUrl: true,
            state: true,
            codEnabled: true,
            createdAt: true,
            seller: {
              select: {
                id: true,
                businessName: true,
                sellerType: true,
                gstStatus: true,
              },
            },
            _count: {
              select: {
                products: {
                  where: {
                    isActive: true,
                    moderationStatus: ProductModerationStatus.APPROVED,
                  },
                },
              },
            },
          },
          skip: (page - 1) * limit,
          take: limit,
          orderBy: { createdAt: 'desc' },
        }),
        this.prisma.commerceSpace.count({ where }),
      ]);

      return { items, total, page, limit };
    };

    return this.cache ? this.cache.remember(cacheKey, 120, load) : load();
  }

  async getPublicShopStorefront(slugOrId: string) {
    const isUuid =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        slugOrId,
      );

    const shop = await this.prisma.commerceSpace.findFirst({
      where: {
        ...(isUuid ? { id: slugOrId } : { slug: slugOrId }),
        isActive: true,
        seller: { status: SellerStatus.APPROVED },
      },
      select: {
        id: true,
        name: true,
        slug: true,
        description: true,
        logoUrl: true,
        supportEmail: true,
        supportPhone: true,
        state: true,
        codEnabled: true,
        seller: {
          select: {
            id: true,
            businessName: true,
            sellerType: true,
            gstStatus: true,
          },
        },
        products: {
          where: {
            isActive: true,
            moderationStatus: ProductModerationStatus.APPROVED,
          },
          include: {
            images: { orderBy: { sortOrder: 'asc' } },
            variants: { where: { isActive: true } },
            category: { include: { parent: true } },
          },
          orderBy: { createdAt: 'desc' },
        },
      },
    });

    if (!shop) {
      throw new NotFoundException('Shop not found');
    }
    return shop;
  }
}
