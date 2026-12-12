import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Min,
  ValidateNested,
} from 'class-validator';

export class ProductImageDto {
  @ApiProperty({ example: '/api/v1/storage/files/products/earbuds.png' })
  @IsString()
  url!: string;

  @ApiPropertyOptional({ example: 'Front view' })
  @IsOptional()
  @IsString()
  altText?: string;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  isPrimary?: boolean;
}

export class CreateVariantDto {
  @ApiProperty({ example: 'EARBUD-BLK-01' })
  @IsString()
  sku!: string;

  @ApiProperty({ example: 'Matte Black' })
  @IsString()
  title!: string;

  @ApiPropertyOptional({ example: { color: 'Black', warranty: '1 Year' } })
  @IsOptional()
  @IsObject()
  attributes?: Record<string, unknown>;

  @ApiProperty({ example: 118000, description: 'GST-inclusive price in paise' })
  @IsInt()
  @Min(100)
  pricePaise!: number;

  @ApiPropertyOptional({ example: 149900 })
  @IsOptional()
  @IsInt()
  @Min(100)
  mrpPaise?: number;

  @ApiProperty({ example: 10 })
  @IsInt()
  @Min(0)
  stockQty!: number;
}

export class CreateProductDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  commerceSpaceId!: string;

  @ApiProperty({ format: 'uuid', description: 'Subcategory UUID' })
  @IsUUID()
  categoryId!: string;

  @ApiProperty({ format: 'uuid', description: 'GST Tax Category UUID' })
  @IsUUID()
  taxCategoryId!: string;

  @ApiProperty({ example: 'Vendora Wireless Earbuds' })
  @IsString()
  name!: string;

  @ApiProperty({ example: 'Active noise cancelling wireless earbuds' })
  @IsString()
  description!: string;

  @ApiPropertyOptional({ example: 'Vendora Audio' })
  @IsOptional()
  @IsString()
  brand?: string;

  @ApiPropertyOptional({ example: '8517' })
  @IsOptional()
  @IsString()
  hsnCode?: string;

  @ApiPropertyOptional({ type: [ProductImageDto] })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ProductImageDto)
  images?: ProductImageDto[];

  @ApiProperty({ type: [CreateVariantDto] })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CreateVariantDto)
  variants!: CreateVariantDto[];
}

export class UpdateVariantDto {
  @ApiPropertyOptional({ example: 20 })
  @IsOptional()
  @IsInt()
  @Min(0)
  stockQty?: number;

  @ApiPropertyOptional({ example: 109900 })
  @IsOptional()
  @IsInt()
  @Min(100)
  pricePaise?: number;

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class UpdateProductDto {
  @ApiPropertyOptional() @IsOptional() @IsString() name?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() description?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() brand?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() hsnCode?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() isActive?: boolean;
}
