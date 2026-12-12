import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  AuthenticatedUser,
  CurrentUser,
} from '../../common/decorators/current-user.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { CatalogService } from './catalog.service';
import {
  CreateProductDto,
  CreateVariantDto,
  ProductImageDto,
  UpdateProductDto,
  UpdateVariantDto,
} from './dto/catalog.dto';

@ApiTags('Catalog & Products')
@Controller('catalog')
export class CatalogController {
  constructor(private readonly catalogService: CatalogService) {}

  @Get('categories')
  @Public()
  @ApiOperation({ summary: 'Customer: List public categories and subcategories' })
  listCategories() {
    return this.catalogService.listCategories();
  }

  @Get('tax-categories')
  @Public()
  @ApiOperation({ summary: 'List active GST tax categories' })
  listTaxCategories() {
    return this.catalogService.listTaxCategories();
  }

  @Get('products')
  @Public()
  @ApiOperation({ summary: 'Customer: Search approved marketplace products' })
  searchProducts(
    @Query('q') q?: string,
    @Query('categoryId') categoryId?: string,
    @Query('commerceSpaceId') commerceSpaceId?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    return this.catalogService.searchPublicProducts({
      q,
      categoryId,
      commerceSpaceId,
      page: page ? Number(page) : undefined,
      limit: limit ? Number(limit) : undefined,
    });
  }

  @Get('products/:id')
  @Public()
  @ApiOperation({
    summary: 'Customer: Get approved product details, variants, and availability',
  })
  getProduct(@Param('id', ParseUUIDPipe) id: string) {
    return this.catalogService.getPublicProductDetail(id);
  }

  @Post('products')
  @Roles('SELLER')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Seller: Create a new product (pending admin approval)' })
  createProduct(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateProductDto,
  ) {
    return this.catalogService.createProduct(user.id, dto);
  }

  @Patch('variants/:variantId')
  @Roles('SELLER')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Seller: Update variant stock, price, or active status' })
  updateVariant(
    @CurrentUser() user: AuthenticatedUser,
    @Param('variantId', ParseUUIDPipe) variantId: string,
    @Body() dto: UpdateVariantDto,
  ) {
    return this.catalogService.updateVariantStock(user.id, variantId, dto);
  }

  @Get('seller/products')
  @Roles('SELLER')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Seller: List all own products across commerce spaces' })
  listSellerProducts(@CurrentUser() user: AuthenticatedUser) {
    return this.catalogService.listSellerProducts(user.id);
  }

  @Patch('products/:id')
  @Roles('SELLER')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Seller: Update own product details or active flag' })
  updateProduct(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateProductDto,
  ) {
    return this.catalogService.updateProduct(user.id, id, dto);
  }

  @Post('products/:id/variants')
  @Roles('SELLER')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Seller: Add a new variant to an existing product' })
  addVariant(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateVariantDto,
  ) {
    return this.catalogService.addProductVariant(user.id, id, dto);
  }

  @Post('products/:id/images')
  @Roles('SELLER')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Seller: Attach an image to an existing product' })
  addImage(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ProductImageDto,
  ) {
    return this.catalogService.addProductImage(user.id, id, dto);
  }

  @Delete('products/:id/images/:imageId')
  @Roles('SELLER')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Seller: Remove an image from an existing product' })
  removeImage(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('imageId', ParseUUIDPipe) imageId: string,
  ) {
    return this.catalogService.removeProductImage(user.id, id, imageId);
  }
}
