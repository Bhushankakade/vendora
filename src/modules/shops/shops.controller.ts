import { Controller, Get, Param, Query } from '@nestjs/common';
import { ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { Public } from '../../common/decorators/public.decorator';
import { ShopsService } from './shops.service';

@ApiTags('Customer Storefront & Shops')
@Controller('shops')
export class ShopsController {
  constructor(private readonly shopsService: ShopsService) {}

  @Get()
  @Public()
  @ApiOperation({
    summary: 'Customer: Browse and search approved seller shops (commerce spaces)',
  })
  @ApiQuery({ name: 'q', required: false, description: 'Search shop name or description' })
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  listShops(
    @Query('q') q?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    return this.shopsService.listPublicShops({
      q,
      page: page ? Number(page) : undefined,
      limit: limit ? Number(limit) : undefined,
    });
  }

  @Get(':slugOrId')
  @Public()
  @ApiOperation({
    summary: 'Customer: View a shop storefront and its approved products by slug or ID',
  })
  getShop(@Param('slugOrId') slugOrId: string) {
    return this.shopsService.getPublicShopStorefront(slugOrId);
  }
}
