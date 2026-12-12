import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { DiscountType } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  IsDate,
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Min,
} from 'class-validator';
import {
  AuthenticatedUser,
  CurrentUser,
} from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { CouponsService } from './coupons.service';

class CreateSellerCouponDto {
  @IsString() code!: string;
  @IsIn(['SELLER', 'COMMERCE_SPACE', 'PRODUCT'])
  scope!: 'SELLER' | 'COMMERCE_SPACE' | 'PRODUCT';
  @IsOptional() @IsUUID() commerceSpaceId?: string;
  @IsOptional() @IsUUID() productId?: string;
  @IsEnum(DiscountType) discountType!: DiscountType;
  @IsInt() @Min(1) discountValue!: number;
  @IsOptional() @IsInt() @Min(1) maxDiscountPaise?: number;
  @IsOptional() @IsInt() @Min(0) minOrderPaise?: number;
  @IsOptional() @IsInt() @Min(1) usageLimitTotal?: number;
  @IsOptional() @IsInt() @Min(1) usageLimitPerUser?: number;
  @Type(() => Date) @IsDate() startsAt!: Date;
  @Type(() => Date) @IsDate() expiresAt!: Date;
}

@ApiTags('Coupons')
@ApiBearerAuth()
@Controller('coupons')
export class CouponsController {
  constructor(private readonly couponsService: CouponsService) {}

  @Post('seller')
  @Roles('SELLER')
  @ApiOperation({
    summary: 'Seller: Create a seller, commerce-space, or product coupon',
  })
  createSellerCoupon(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateSellerCouponDto,
  ) {
    return this.couponsService.createSellerCoupon(user.id, dto);
  }

  @Get('seller')
  @Roles('SELLER')
  @ApiOperation({ summary: 'Seller: List coupons created by seller' })
  listSellerCoupons(@CurrentUser() user: AuthenticatedUser) {
    return this.couponsService.listSellerCoupons(user.id);
  }

  @Get('platform')
  @ApiOperation({ summary: 'List active platform-wide coupons' })
  listPlatformCoupons() {
    return this.couponsService.listActivePlatformCoupons();
  }

  @Patch(':id/deactivate')
  @ApiOperation({ summary: 'Deactivate an own seller coupon or platform coupon (Admin)' })
  deactivate(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.couponsService.deactivateCoupon(user.id, user.roles, id);
  }
}
