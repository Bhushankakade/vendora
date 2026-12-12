import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { SellerType } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsEnum,
  IsObject,
  IsOptional,
  IsString,
  ValidateNested,
} from 'class-validator';

export class DocumentInputDto {
  @ApiProperty({ example: 'PAN_CARD' })
  @IsString()
  docType!: string;

  @ApiProperty({ example: '/api/v1/storage/files/kyc/pan.pdf' })
  @IsString()
  fileUrl!: string;
}

export class BankAccountDto {
  @ApiProperty({ example: '123456789012' })
  @IsString()
  accountNo!: string;

  @ApiProperty({ example: 'HDFC0001234' })
  @IsString()
  ifsc!: string;

  @ApiPropertyOptional({ example: 'Rahul Electronics Pvt Ltd' })
  @IsOptional()
  @IsString()
  accountHolderName?: string;
}

export class ApplySellerDto {
  @ApiProperty({ enum: SellerType, example: SellerType.BUSINESS })
  @IsEnum(SellerType)
  sellerType!: SellerType;

  @ApiProperty({ example: 'Rahul Electronics' })
  @IsString()
  businessName!: string;

  @ApiProperty({ example: 'Rahul Electronics Pvt Ltd' })
  @IsString()
  legalName!: string;

  @ApiProperty({ example: 'ABCDE1234F' })
  @IsString()
  panNumber!: string;

  @ApiPropertyOptional({ example: '27ABCDE1234F1Z5' })
  @IsOptional()
  @IsString()
  gstin?: string;

  @ApiPropertyOptional({
    default: false,
    description: 'Continue as unregistered seller if GSTIN check fails',
  })
  @IsOptional()
  @IsBoolean()
  continueUnregisteredIfGstinFails?: boolean;

  @ApiPropertyOptional({ type: BankAccountDto })
  @IsOptional()
  @IsObject()
  bankAccountJson?: Record<string, unknown>;

  @ApiPropertyOptional({ type: [DocumentInputDto] })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => DocumentInputDto)
  documents?: DocumentInputDto[];
}

export class CreateCommerceSpaceDto {
  @ApiProperty({ example: 'Rahul Audio Store' })
  @IsString()
  name!: string;

  @ApiPropertyOptional({ example: 'Official audio accessories storefront' })
  @IsOptional()
  @IsString()
  description?: string;

  @ApiPropertyOptional({ example: 'support@rahulstore.in' })
  @IsOptional()
  @IsString()
  supportEmail?: string;

  @ApiPropertyOptional({ example: '+919811111111' })
  @IsOptional()
  @IsString()
  supportPhone?: string;

  @ApiPropertyOptional({ example: 'Maharashtra', default: 'Maharashtra' })
  @IsOptional()
  @IsString()
  state?: string;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  codEnabled?: boolean;
}

export class UpdateCommerceSpaceDto {
  @ApiPropertyOptional() @IsOptional() @IsString() name?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() description?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() supportEmail?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() supportPhone?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() state?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() codEnabled?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() isActive?: boolean;
}
