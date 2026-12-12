import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { PaymentMethod } from '@prisma/client';
import {
  IsBoolean,
  IsEnum,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
} from 'class-validator';

export class CheckoutDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  addressId!: string;

  @ApiProperty({ enum: PaymentMethod, example: PaymentMethod.ONLINE })
  @IsEnum(PaymentMethod)
  paymentMethod!: PaymentMethod;

  @ApiPropertyOptional({ example: 'WELCOME10' })
  @IsOptional()
  @IsString()
  couponCode?: string;
}

export class SellerOrderStatusDto {
  @ApiProperty({
    enum: ['CONFIRMED', 'PACKED', 'SHIPPED', 'OUT_FOR_DELIVERY', 'CANCELLED'],
  })
  @IsIn(['CONFIRMED', 'PACKED', 'SHIPPED', 'OUT_FOR_DELIVERY', 'CANCELLED'])
  status!: 'CONFIRMED' | 'PACKED' | 'SHIPPED' | 'OUT_FOR_DELIVERY' | 'CANCELLED';

  @ApiPropertyOptional({ example: 'Delhivery' })
  @IsOptional()
  @IsString()
  courierName?: string;

  @ApiPropertyOptional({ example: 'DLV-987654321' })
  @IsOptional()
  @IsString()
  trackingNumber?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  cancelReason?: string;
}

export class VerifyDeliveryOtpDto {
  @ApiProperty({ example: '482910' })
  @IsString()
  code!: string;
}

export class FailedDeliveryDto {
  @ApiProperty({ example: 'Customer unavailable at address' })
  @IsString()
  reason!: string;
}

export class ConfirmReturnDto {
  @ApiProperty({
    example: true,
    description: 'Restores inventory only when true',
  })
  @IsBoolean()
  isSellable!: boolean;

  @ApiPropertyOptional({ example: 'Seal intact, sellable' })
  @IsOptional()
  @IsString()
  notes?: string;
}

export class CancelOrderDto {
  @ApiPropertyOptional({ example: 'Ordered by mistake' })
  @IsOptional()
  @IsString()
  reason?: string;
}
