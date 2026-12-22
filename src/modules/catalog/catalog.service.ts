import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import {
  Prisma,
  ProductModerationStatus,
  SellerStatus,
} from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import {
  CACHE_KEYS,
  RedisCacheService,
} from '../../redis/redis-cache.service';
import { AuditService } from '../audit/audit.service';

@Injectable()
export class CatalogService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
    @Optional() private readonly cache?: RedisCacheService,
  ) {}

  async createTaxCategory(dto: {
    name: string;
    hsnCode: string;
    gstRateBps: number;
    cessBps?: number;
  }) {
    const cgstBps = Math.floor(dto.gstRateBps / 2);
    const sgstBps = dto.gstRateBps - cgstBps;
    const created = await this.prisma.taxCategory.create({
      data: {
        name: dto.name.trim(),
        hsnCode: dto.hsnCode.trim(),
        gstRateBps: dto.gstRateBps,
        cgstBps,
        sgstBps,
        igstBps: dto.gstRateBps,
        cessBps: dto.cessBps ?? 0,
      },
    });
    await this.cache?.del(CACHE_KEYS.TAX_CATEGORIES);
    return created;
  }

  async listTaxCategories() {
    const load = () =>
      this.prisma.taxCategory.findMany({
        where: { isActive: true },
        orderBy: { gstRateBps: 'asc' },
      });
    return this.cache
      ? this.cache.remember(CACHE_KEYS.TAX_CATEGORIES, 1800, load)
      : load();
  }

  async createCategory(dto: {
    name: string;
    slug: string;
    description?: string;
    parentId?: string;
    commissionRateBps?: number;
  }) {
    if (dto.parentId) {
      const parent = await this.prisma.category.findUnique({
        where: { id: dto.parentId },
      });
      if (!parent) throw new NotFoundException('Parent category not found');
      if (parent.parentId) {
        throw new BadRequestException(
          'PRD §3.3 supports a 2-level parent category -> subcategory hierarchy',
        );
      }
    }

    const created = await this.prisma.category.create({
      data: {
        name: dto.name.trim(),
        slug: dto.slug.trim().toLowerCase(),
        description: dto.description,
        parentId: dto.parentId ?? null,
        commissionRateBps: dto.commissionRateBps,
      },
    });
    await this.cache?.del(CACHE_KEYS.CATEGORIES);
    return created;
  }

  async listCategories() {
    const load = () =>
      this.prisma.category.findMany({
        where: { isActive: true, parentId: null },
        include: { children: { where: { isActive: true } } },
        orderBy: { name: 'asc' },
      });
    return this.cache
      ? this.cache.remember(CACHE_KEYS.CATEGORIES, 600, load)
      : load();
  }

  async createProduct(
    userId: string,
    dto: {
      commerceSpaceId: string;
      categoryId: string;
      taxCategoryId: string;
      name: string;
      description: string;
      brand?: string;
      hsnCode?: string;
      images?: Array<{ url: string; altText?: string; isPrimary?: boolean }>;
      variants: Array<{
        sku: string;
        title: string;
        attributes?: Record<string, unknown>;
        pricePaise: number;
        mrpPaise?: number;
        stockQty: number;
      }>;
    },
  ) {
    if (!dto.variants || dto.variants.length === 0) {
      throw new BadRequestException('At least one product variant is required');
    }

    const space = await this.prisma.commerceSpace.findUnique({
      where: { id: dto.commerceSpaceId },
      include: { seller: true },
    });
    if (!space) throw new NotFoundException('Commerce space not found');
    if (space.seller.userId !== userId) {
      throw new ForbiddenException(
        'Cannot create product in another seller commerce space',
      );
    }
    if (space.seller.status !== SellerStatus.APPROVED) {
      throw new ForbiddenException('Seller account is not approved');
    }

    const category = await this.prisma.category.findUnique({
      where: { id: dto.categoryId },
    });
    if (!category || !category.parentId) {
      throw new BadRequestException(
        'Product must belong to a valid subcategory (PRD §3.3)',
      );
    }

    const taxCat = await this.prisma.taxCategory.findUnique({
      where: { id: dto.taxCategoryId },
    });
    if (!taxCat) throw new NotFoundException('Tax category not found');

    const slug = `${dto.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)/g, '')}-${Math.random().toString(36).slice(2, 7)}`;

    return this.prisma.product.create({
      data: {
        commerceSpaceId: space.id,
        categoryId: category.id,
        taxCategoryId: taxCat.id,
        name: dto.name.trim(),
        slug,
        description: dto.description,
        brand: dto.brand,
        hsnCode: dto.hsnCode,
        moderationStatus: ProductModerationStatus.PENDING,
        images: dto.images?.length
          ? {
              create: dto.images.map((img, i) => ({
                url: img.url,
                altText: img.altText,
                sortOrder: i,
                isPrimary: img.isPrimary ?? i === 0,
              })),
            }
          : undefined,
        variants: {
          create: dto.variants.map((v) => ({
            sku: v.sku.trim().toUpperCase(),
            title: v.title.trim(),
            attributes: (v.attributes ?? {}) as Prisma.InputJsonValue,
            pricePaise: v.pricePaise,
            mrpPaise: v.mrpPaise,
            stockQty: v.stockQty,
          })),
        },
      },
      include: { images: true, variants: true, category: true, taxCategory: true },
    });
  }

  async updateVariantStock(
    userId: string,
    variantId: string,
    dto: { stockQty?: number; pricePaise?: number; isActive?: boolean },
  ) {
    const variant = await this.prisma.productVariant.findUnique({
      where: { id: variantId },
      include: { product: { include: { commerceSpace: { include: { seller: true } } } } },
    });
    if (!variant) throw new NotFoundException('Variant not found');
    if (variant.product.commerceSpace.seller.userId !== userId) {
      throw new ForbiddenException('Cannot modify another seller inventory');
    }
    if (
      dto.stockQty !== undefined &&
      dto.stockQty < variant.reservedQty
    ) {
      throw new ConflictException(
        `Cannot reduce stockQty (${dto.stockQty}) below active reservedQty (${variant.reservedQty})`,
      );
    }

    return this.prisma.productVariant.update({
      where: { id: variantId },
      data: dto,
    });
  }

  async listSellerProducts(userId: string) {
    const seller = await this.prisma.seller.findUnique({ where: { userId } });
    if (!seller) throw new NotFoundException('Seller profile not found');

    return this.prisma.product.findMany({
      where: { commerceSpace: { sellerId: seller.id } },
      include: {
        images: { orderBy: { sortOrder: 'asc' } },
        variants: true,
        category: true,
        taxCategory: true,
        commerceSpace: { select: { id: true, name: true } },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async updateProduct(
    userId: string,
    productId: string,
    dto: {
      name?: string;
      description?: string;
      brand?: string;
      hsnCode?: string;
      isActive?: boolean;
    },
  ) {
    const product = await this.prisma.product.findUnique({
      where: { id: productId },
      include: { commerceSpace: { include: { seller: true } } },
    });
    if (!product) throw new NotFoundException('Product not found');
    if (product.commerceSpace.seller.userId !== userId) {
      throw new ForbiddenException('Cannot modify another seller product');
    }

    const updated = await this.prisma.product.update({
      where: { id: productId },
      data: {
        ...(dto.name ? { name: dto.name.trim() } : {}),
        ...(dto.description !== undefined ? { description: dto.description } : {}),
        ...(dto.brand !== undefined ? { brand: dto.brand } : {}),
        ...(dto.hsnCode !== undefined ? { hsnCode: dto.hsnCode } : {}),
        ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
      },
      include: { images: true, variants: true },
    });
    await this.cache?.delByPrefix(CACHE_KEYS.SHOPS_LIST_PREFIX);
    return updated;
  }

  async addProductVariant(
    userId: string,
    productId: string,
    dto: {
      sku: string;
      title: string;
      attributes?: Record<string, unknown>;
      pricePaise: number;
      mrpPaise?: number;
      stockQty: number;
    },
  ) {
    const product = await this.prisma.product.findUnique({
      where: { id: productId },
      include: { commerceSpace: { include: { seller: true } } },
    });
    if (!product) throw new NotFoundException('Product not found');
    if (product.commerceSpace.seller.userId !== userId) {
      throw new ForbiddenException('Cannot add variant to another seller product');
    }

    return this.prisma.productVariant.create({
      data: {
        productId,
        sku: dto.sku.trim().toUpperCase(),
        title: dto.title.trim(),
        attributes: (dto.attributes ?? {}) as Prisma.InputJsonValue,
        pricePaise: dto.pricePaise,
        mrpPaise: dto.mrpPaise,
        stockQty: dto.stockQty,
      },
    });
  }

  async addProductImage(
    userId: string,
    productId: string,
    dto: { url: string; altText?: string; isPrimary?: boolean },
  ) {
    const product = await this.prisma.product.findUnique({
      where: { id: productId },
      include: { commerceSpace: { include: { seller: true } }, images: true },
    });
    if (!product) throw new NotFoundException('Product not found');
    if (product.commerceSpace.seller.userId !== userId) {
      throw new ForbiddenException('Cannot modify another seller product images');
    }

    return this.prisma.$transaction(async (tx) => {
      if (dto.isPrimary) {
        await tx.productImage.updateMany({
          where: { productId },
          data: { isPrimary: false },
        });
      }
      return tx.productImage.create({
        data: {
          productId,
          url: dto.url,
          altText: dto.altText,
          sortOrder: product.images.length,
          isPrimary: dto.isPrimary ?? product.images.length === 0,
        },
      });
    });
  }

  async removeProductImage(userId: string, productId: string, imageId: string) {
    const product = await this.prisma.product.findUnique({
      where: { id: productId },
      include: { commerceSpace: { include: { seller: true } } },
    });
    if (!product) throw new NotFoundException('Product not found');
    if (product.commerceSpace.seller.userId !== userId) {
      throw new ForbiddenException('Cannot delete another seller product image');
    }
    await this.prisma.productImage.deleteMany({
      where: { id: imageId, productId },
    });
    return { deleted: true };
  }

  async searchPublicProducts(params: {
    q?: string;
    categoryId?: string;
    commerceSpaceId?: string;
    page?: number;
    limit?: number;
  }) {
    const page = Math.max(1, params.page ?? 1);
    const limit = Math.min(50, Math.max(1, params.limit ?? 20));
    const where: Prisma.ProductWhereInput = {
      moderationStatus: ProductModerationStatus.APPROVED,
      isActive: true,
      commerceSpace: {
        isActive: true,
        seller: { status: SellerStatus.APPROVED },
      },
      ...(params.categoryId ? { categoryId: params.categoryId } : {}),
      ...(params.commerceSpaceId
        ? { commerceSpaceId: params.commerceSpaceId }
        : {}),
      ...(params.q
        ? {
            OR: [
              { name: { contains: params.q, mode: 'insensitive' } },
              { description: { contains: params.q, mode: 'insensitive' } },
              { brand: { contains: params.q, mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    const [items, total] = await this.prisma.$transaction([
      this.prisma.product.findMany({
        where,
        include: {
          images: { orderBy: { sortOrder: 'asc' } },
          variants: { where: { isActive: true } },
          category: { include: { parent: true } },
          commerceSpace: { select: { id: true, name: true, slug: true } },
        },
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.product.count({ where }),
    ]);

    return { items, total, page, limit };
  }

  async getPublicProductDetail(productId: string) {
    const product = await this.prisma.product.findFirst({
      where: {
        id: productId,
        moderationStatus: ProductModerationStatus.APPROVED,
        isActive: true,
      },
      include: {
        images: { orderBy: { sortOrder: 'asc' } },
        variants: { where: { isActive: true } },
        category: { include: { parent: true } },
        taxCategory: true,
        commerceSpace: {
          select: {
            id: true,
            name: true,
            slug: true,
            codEnabled: true,
            seller: { select: { id: true, businessName: true, gstStatus: true } },
          },
        },
        reviews: {
          where: { isHidden: false },
          orderBy: { createdAt: 'desc' },
          take: 20,
        },
      },
    });
    if (!product) throw new NotFoundException('Product not found');

    return {
      ...product,
      variants: product.variants.map((v) => ({
        ...v,
        availableQty: Math.max(0, v.stockQty - v.reservedQty),
      })),
    };
  }

  async moderateProduct(
    productId: string,
    status: ProductModerationStatus,
    notes: string | undefined,
    adminId: string,
    adminRoles: string[],
  ) {
    const product = await this.prisma.product.findUnique({
      where: { id: productId },
    });
    if (!product) throw new NotFoundException('Product not found');

    const updated = await this.prisma.product.update({
      where: { id: productId },
      data: {
        moderationStatus: status,
        moderationNotes: notes,
        moderatedById: adminId,
        moderatedAt: new Date(),
      },
    });

    await this.auditService.log({
      actorId: adminId,
      actorRoles: adminRoles,
      action: 'PRODUCT_MODERATED',
      entityType: 'Product',
      entityId: product.id,
      beforeData: { moderationStatus: product.moderationStatus },
      afterData: { moderationStatus: status, notes },
    });

    await this.cache?.delByPrefix(CACHE_KEYS.SHOPS_LIST_PREFIX);
    return updated;
  }
}
