import { Body, Controller, Get, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { DisputeType } from '@prisma/client';
import {
  IsArray,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  Min,
} from 'class-validator';
import {
  AuthenticatedUser,
  CurrentUser,
} from '../../common/decorators/current-user.decorator';
import { ReviewsService } from './reviews.service';

class CreateReviewDto {
  @IsUUID() productId!: string;
  @IsUUID() sellerOrderId!: string;
  @IsInt() @Min(1) @Max(5) rating!: number;
  @IsOptional() @IsString() title?: string;
  @IsOptional() @IsString() comment?: string;
}

class RaiseDisputeDto {
  @IsUUID() sellerOrderId!: string;
  @IsOptional() @IsEnum(DisputeType) type?: DisputeType;
  @IsString() subject!: string;
  @IsString() description!: string;
  @IsOptional() @IsArray() @IsString({ each: true }) evidenceUrls?: string[];
}

@ApiTags('Reviews & Disputes')
@ApiBearerAuth()
@Controller('reviews')
export class ReviewsController {
  constructor(private readonly reviewsService: ReviewsService) {}

  @Post()
  @ApiOperation({ summary: 'Write a verified-purchase product review' })
  createReview(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateReviewDto,
  ) {
    return this.reviewsService.createVerifiedReview(user.id, dto);
  }

  @Post('disputes')
  @ApiOperation({ summary: 'Raise an order/return dispute or complaint' })
  raiseDispute(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: RaiseDisputeDto,
  ) {
    return this.reviewsService.raiseDispute(user.id, dto);
  }

  @Get('disputes')
  @ApiOperation({ summary: 'List disputes involving the authenticated customer or seller' })
  listDisputes(@CurrentUser() user: AuthenticatedUser) {
    return this.reviewsService.listUserDisputes(user.id);
  }
}
