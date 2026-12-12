import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { RefundDestination } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsEnum,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Min,
  ValidateNested,
} from 'class-validator';

export class InitiatePaymentDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  checkoutOrderId!: string;

  @ApiProperty({ example: 'pay-idem-001' })
  @IsString()
  idempotencyKey!: string;

  @ApiPropertyOptional({ example: 'UPI', default: 'UPI' })
  @IsOptional()
  @IsString()
  channel?: string;
}

export class ConfirmMockPaymentDto {
  @ApiPropertyOptional({ example: 'MOCKPAY-123456' })
  @IsOptional()
  @IsString()
  providerPaymentId?: string;
}

export class VerifyCodOtpDto {
  @ApiProperty({ example: '482910' })
  @IsString()
  code!: string;
}

export class RefundItemDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  orderItemId!: string;

  @ApiProperty({ example: 1, minimum: 1 })
  @IsInt()
  @Min(1)
  quantity!: number;
}

export class RequestRefundDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  sellerOrderId!: string;

  @ApiProperty({ example: 'Damaged unit received' })
  @IsString()
  reason!: string;

  @ApiPropertyOptional({
    enum: RefundDestination,
    default: RefundDestination.ORIGINAL_METHOD,
  })
  @IsOptional()
  @IsEnum(RefundDestination)
  destination?: RefundDestination;

  @ApiPropertyOptional({ type: [RefundItemDto] })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => RefundItemDto)
  items?: RefundItemDto[];
}

export class WebhookDto {
  @ApiProperty({ example: 'mock' })
  @IsString()
  provider!: string;

  @ApiProperty({ example: 'evt-001' })
  @IsString()
  eventId!: string;

  @ApiProperty({ example: 'payment.captured' })
  @IsString()
  eventType!: string;

  @ApiProperty({ example: { paymentId: '<uuid>', providerPaymentId: 'PG-1' } })
  @IsObject()
  payload!: Record<string, unknown>;
}
