import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import {
  DiscountType,
  DisputeStatus,
  ProductModerationStatus,
  RefundStatus,
  RoleName,
  SellerStatus,
  WalletBucket,
  WalletTxDirection,
  WithdrawalStatus,
} from '@prisma/client';
import { Response } from 'express';
import { Type } from 'class-transformer';
import {
  IsBoolean,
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
import { AuditService } from '../audit/audit.service';
import { CatalogService } from '../catalog/catalog.service';
import { CouponsService } from '../coupons/coupons.service';
import { GstService } from '../gst/gst.service';
import { JobsService } from '../jobs/jobs.service';
import { OrdersService } from '../orders/orders.service';
import { PaymentsService } from '../payments/payments.service';
import { ReviewsService } from '../reviews/reviews.service';
import { SellersService } from '../sellers/sellers.service';
import { SettingsService } from '../settings/settings.service';
import { WalletsService } from '../wallets/wallets.service';
import { AdminService } from './admin.service';

class ApproveSellerDto {
  @IsOptional() @IsString() defaultSpaceName?: string;
}

class ReasonDto {
  @IsString() reason!: string;
}

class SuspendSellerDto {
  @IsBoolean() suspend!: boolean;
  @IsOptional() @IsString() reason?: string;
}

class ReviewGstinDto {
  @IsIn(['VALID', 'INVALID']) decision!: 'VALID' | 'INVALID';
  @IsOptional() @IsString() notes?: string;
}

class CreateTaxCategoryDto {
  @IsString() name!: string;
  @IsString() hsnCode!: string;
  @IsInt() @Min(0) gstRateBps!: number;
  @IsOptional() @IsInt() @Min(0) cessBps?: number;
}

class CreateCategoryDto {
  @IsString() name!: string;
  @IsString() slug!: string;
  @IsOptional() @IsString() description?: string;
  @IsOptional() @IsUUID() parentId?: string;
  @IsOptional() @IsInt() @Min(0) commissionRateBps?: number;
}

class ModerateProductDto {
  @IsEnum(ProductModerationStatus) status!: ProductModerationStatus;
  @IsOptional() @IsString() notes?: string;
}

class CommissionDto {
  @IsInt() @Min(0) commissionRateBps!: number;
}

class CodConfigDto {
  @IsBoolean() enabled!: boolean;
  @IsInt() @Min(0) maxOrderPaise!: number;
}

class ReviewWithdrawalDto {
  @IsBoolean() approve!: boolean;
  @IsOptional() @IsString() payoutReference?: string;
  @IsOptional() @IsString() rejectionReason?: string;
}

class ReviewRefundDto {
  @IsBoolean() approve!: boolean;
  @IsOptional() @IsString() rejectedReason?: string;
}

class ReviseCreditNoteDto {
  @IsString() notes!: string;
  @IsOptional() @IsInt() @Min(0) taxableTotalPaise?: number;
  @IsOptional() @IsInt() @Min(0) cgstTotalPaise?: number;
  @IsOptional() @IsInt() @Min(0) sgstTotalPaise?: number;
  @IsOptional() @IsInt() @Min(0) igstTotalPaise?: number;
  @IsOptional() @IsInt() @Min(0) grandTotalPaise?: number;
}

class CreatePlatformCouponDto {
  @IsString() code!: string;
  @IsEnum(DiscountType) discountType!: DiscountType;
  @IsInt() @Min(1) discountValue!: number;
  @IsOptional() @IsInt() @Min(1) maxDiscountPaise?: number;
  @IsOptional() @IsInt() @Min(0) minOrderPaise?: number;
  @IsOptional() @IsInt() @Min(1) usageLimitTotal?: number;
  @IsOptional() @IsInt() @Min(1) usageLimitPerUser?: number;
  @Type(() => Date) @IsDate() startsAt!: Date;
  @Type(() => Date) @IsDate() expiresAt!: Date;
}

class ModerateReviewDto {
  @IsBoolean() isHidden!: boolean;
  @IsOptional() @IsString() reason?: string;
}

class ResolveDisputeDto {
  @IsEnum(DisputeStatus) status!: DisputeStatus;
  @IsString() resolutionNotes!: string;
}

class UserStatusDto {
  @IsBoolean() isActive!: boolean;
}

class GrantRoleDto {
  @IsEnum(RoleName) role!: RoleName;
}

class PauseRefundDto {
  @IsBoolean() pause!: boolean;
  @IsOptional() @IsString() notes?: string;
}

class ResolveRefundDto {
  @IsString() providerRefundId!: string;
  @IsString() notes!: string;
}

class ResolveOverdueReturnDto {
  @IsBoolean() approveRefund!: boolean;
  @IsString() notes!: string;
}

class AdjustWalletDto {
  @IsEnum(WalletTxDirection) direction!: WalletTxDirection;
  @IsEnum(WalletBucket) bucket!: WalletBucket;
  @IsInt() @Min(1) amountPaise!: number;
  @IsString() reason!: string;
}

@ApiTags('Admin Operations')
@ApiBearerAuth()
@Roles('ADMIN', 'SUPER_ADMIN')
@Controller('admin')
export class AdminController {
  constructor(
    private readonly adminService: AdminService,
    private readonly sellersService: SellersService,
    private readonly catalogService: CatalogService,
    private readonly settingsService: SettingsService,
    private readonly walletsService: WalletsService,
    private readonly paymentsService: PaymentsService,
    private readonly gstService: GstService,
    private readonly couponsService: CouponsService,
    private readonly reviewsService: ReviewsService,
    private readonly auditService: AuditService,
    private readonly jobsService: JobsService,
    private readonly ordersService: OrdersService,
  ) {}

  @Get('analytics')
  @ApiOperation({ summary: 'Platform operational metrics summary' })
  analytics() {
    return this.adminService.getDashboardAnalytics();
  }

  @Get('audit-logs')
  @ApiOperation({ summary: 'Query immutable admin & financial audit logs' })
  auditLogs(
    @Query('entityType') entityType?: string,
    @Query('entityId') entityId?: string,
    @Query('action') action?: string,
  ) {
    return this.auditService.list({ entityType, entityId, action });
  }

  // --- Sellers & GSTIN ---
  @Post('sellers/:sellerId/approve')
  @ApiOperation({ summary: 'Approve seller onboarding & auto-create commerce space' })
  approveSeller(
    @CurrentUser() admin: AuthenticatedUser,
    @Param('sellerId', ParseUUIDPipe) sellerId: string,
    @Body() dto: ApproveSellerDto,
  ) {
    return this.sellersService.approveSeller(
      sellerId,
      admin.id,
      admin.roles,
      dto.defaultSpaceName,
    );
  }

  @Post('sellers/:sellerId/reject')
  @ApiOperation({ summary: 'Reject seller onboarding with mandatory reason' })
  rejectSeller(
    @CurrentUser() admin: AuthenticatedUser,
    @Param('sellerId', ParseUUIDPipe) sellerId: string,
    @Body() dto: ReasonDto,
  ) {
    return this.sellersService.rejectSeller(
      sellerId,
      admin.id,
      admin.roles,
      dto.reason,
    );
  }

  @Patch('sellers/:sellerId/suspension')
  @ApiOperation({ summary: 'Suspend or reactivate seller' })
  suspendSeller(
    @CurrentUser() admin: AuthenticatedUser,
    @Param('sellerId', ParseUUIDPipe) sellerId: string,
    @Body() dto: SuspendSellerDto,
  ) {
    return this.sellersService.suspendOrReactivateSeller(
      sellerId,
      dto.suspend,
      dto.reason,
      admin.id,
      admin.roles,
    );
  }

  @Post('gstin-logs/:logId/review')
  @ApiOperation({ summary: 'Review flagged GSTIN verification entry' })
  reviewGstin(
    @CurrentUser() admin: AuthenticatedUser,
    @Param('logId', ParseUUIDPipe) logId: string,
    @Body() dto: ReviewGstinDto,
  ) {
    return this.sellersService.adminReviewGstinLog(
      logId,
      admin.id,
      admin.roles,
      dto.decision,
      dto.notes,
    );
  }

  // --- Catalog & Taxes ---
  @Post('tax-categories')
  @ApiOperation({ summary: 'Create GST tax category' })
  createTaxCategory(@Body() dto: CreateTaxCategoryDto) {
    return this.catalogService.createTaxCategory(dto);
  }

  @Post('categories')
  @ApiOperation({ summary: 'Create category or subcategory' })
  createCategory(@Body() dto: CreateCategoryDto) {
    return this.catalogService.createCategory(dto);
  }

  @Patch('products/:productId/moderate')
  @ApiOperation({ summary: 'Approve, reject, or suspend product' })
  moderateProduct(
    @CurrentUser() admin: AuthenticatedUser,
    @Param('productId', ParseUUIDPipe) productId: string,
    @Body() dto: ModerateProductDto,
  ) {
    return this.catalogService.moderateProduct(
      productId,
      dto.status,
      dto.notes,
      admin.id,
      admin.roles,
    );
  }

  // --- Commissions & Settings ---
  @Patch('sellers/:sellerId/commission')
  @ApiOperation({ summary: 'Override seller commission rate (bps)' })
  setSellerCommission(
    @CurrentUser() admin: AuthenticatedUser,
    @Param('sellerId', ParseUUIDPipe) sellerId: string,
    @Body() dto: CommissionDto,
  ) {
    return this.adminService.updateSellerCommission(
      sellerId,
      dto.commissionRateBps,
      admin.id,
      admin.roles,
    );
  }

  @Patch('categories/:categoryId/commission')
  @ApiOperation({ summary: 'Override category commission rate (bps)' })
  setCategoryCommission(
    @CurrentUser() admin: AuthenticatedUser,
    @Param('categoryId', ParseUUIDPipe) categoryId: string,
    @Body() dto: CommissionDto,
  ) {
    return this.adminService.updateCategoryCommission(
      categoryId,
      dto.commissionRateBps,
      admin.id,
      admin.roles,
    );
  }

  @Patch('settings/cod')
  @ApiOperation({ summary: 'Configure platform COD availability and max order value' })
  setCodConfig(
    @CurrentUser() admin: AuthenticatedUser,
    @Body() dto: CodConfigDto,
  ) {
    return this.settingsService.setSetting(
      'cod_config',
      dto,
      admin.id,
      admin.roles,
    );
  }

  // --- Financial: Withdrawals, Refunds, Credit Notes, GST Reports ---
  @Post('withdrawals/:withdrawalId/review')
  @ApiOperation({ summary: 'Approve/pay or reject seller withdrawal request' })
  reviewWithdrawal(
    @CurrentUser() admin: AuthenticatedUser,
    @Param('withdrawalId', ParseUUIDPipe) withdrawalId: string,
    @Body() dto: ReviewWithdrawalDto,
  ) {
    return this.walletsService.reviewWithdrawal(
      withdrawalId,
      dto.approve,
      admin.id,
      admin.roles,
      dto.payoutReference,
      dto.rejectionReason,
    );
  }

  @Post('refunds/:refundId/review')
  @ApiOperation({
    summary:
      'Approve (auto-initiates refund & creates draft credit note) or reject refund request',
  })
  reviewRefund(
    @CurrentUser() admin: AuthenticatedUser,
    @Param('refundId', ParseUUIDPipe) refundId: string,
    @Body() dto: ReviewRefundDto,
  ) {
    return this.paymentsService.adminReviewRefund(
      refundId,
      admin.id,
      admin.roles,
      dto.approve,
      dto.rejectedReason,
    );
  }

  @Post('credit-notes/:creditNoteId/revise')
  @ApiOperation({ summary: 'Revise rejected/escalated credit note for seller re-review' })
  reviseCreditNote(
    @CurrentUser() admin: AuthenticatedUser,
    @Param('creditNoteId', ParseUUIDPipe) creditNoteId: string,
    @Body() dto: ReviseCreditNoteDto,
  ) {
    const { notes, ...revisedAmounts } = dto;
    return this.gstService.adminReviseCreditNote(
      creditNoteId,
      admin.id,
      admin.roles,
      notes,
      revisedAmounts,
    );
  }

  @Get('gst/reports/platform')
  @ApiOperation({
    summary: 'Platform-wide financial year GST summary report (json|csv|pdf|xlsx)',
  })
  @ApiQuery({ name: 'financialYear', required: false, example: '2026-27' })
  @ApiQuery({
    name: 'format',
    enum: ['json', 'csv', 'pdf', 'xlsx'],
    required: false,
  })
  async platformGstReport(
    @Query('financialYear') financialYear?: string,
    @Query('format') format: 'json' | 'csv' | 'pdf' | 'xlsx' = 'json',
    @Res({ passthrough: true }) res?: Response,
  ) {
    const result = await this.gstService.getPlatformGstReport(
      financialYear,
      format,
    );
    if ('buffer' in result && result.buffer && res) {
      res.setHeader(
        'Content-Type',
        result.format === 'pdf'
          ? 'application/pdf'
          : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      );
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${result.filename}"`,
      );
      res.send(result.buffer);
      return;
    }
    return result;
  }

  // --- Coupons, Reviews, Disputes, Maintenance Jobs ---
  @Post('coupons')
  @ApiOperation({ summary: 'Create platform-wide coupon' })
  createPlatformCoupon(
    @CurrentUser() admin: AuthenticatedUser,
    @Body() dto: CreatePlatformCouponDto,
  ) {
    return this.couponsService.createPlatformCoupon(admin.id, dto);
  }

  @Patch('reviews/:reviewId/moderate')
  @ApiOperation({ summary: 'Hide or restore a published review' })
  moderateReview(
    @CurrentUser() admin: AuthenticatedUser,
    @Param('reviewId', ParseUUIDPipe) reviewId: string,
    @Body() dto: ModerateReviewDto,
  ) {
    return this.reviewsService.moderateReview(
      reviewId,
      dto.isHidden,
      dto.reason,
      admin.id,
      admin.roles,
    );
  }

  @Patch('disputes/:disputeId')
  @ApiOperation({ summary: 'Update or resolve customer/seller dispute' })
  resolveDispute(
    @CurrentUser() admin: AuthenticatedUser,
    @Param('disputeId', ParseUUIDPipe) disputeId: string,
    @Body() dto: ResolveDisputeDto,
  ) {
    return this.reviewsService.resolveDispute(
      disputeId,
      dto.status,
      dto.resolutionNotes,
      admin.id,
      admin.roles,
    );
  }

  @Post('jobs/run-maintenance')
  @ApiOperation({
    summary:
      'Trigger scheduled maintenance jobs (reservation expiry, refund retries, overdue returns/credit notes, promos)',
  })
  runMaintenance() {
    return this.jobsService.runAllScheduledMaintenance();
  }

  @Post('jobs/run-gstin-reverification')
  @ApiOperation({ summary: 'Trigger weekly GSTIN re-verification check' })
  runGstinReverification() {
    return this.sellersService.runWeeklyGstinReverification();
  }

  // --- Admin Queues, User Management & Escalation Controls ---
  @Get('users')
  @ApiOperation({ summary: 'List user accounts and roles' })
  listUsers() {
    return this.adminService.listUsers();
  }

  @Patch('users/:userId/status')
  @ApiOperation({ summary: 'Activate or deactivate a user account' })
  setUserStatus(
    @CurrentUser() admin: AuthenticatedUser,
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body() dto: UserStatusDto,
  ) {
    return this.adminService.setUserActiveStatus(
      userId,
      dto.isActive,
      admin.id,
      admin.roles,
    );
  }

  @Post('users/:userId/roles')
  @Roles('SUPER_ADMIN')
  @ApiOperation({ summary: 'Super Admin: Grant a role to a user' })
  grantRole(
    @CurrentUser() admin: AuthenticatedUser,
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body() dto: GrantRoleDto,
  ) {
    return this.adminService.grantRole(
      userId,
      dto.role,
      admin.id,
      admin.roles,
    );
  }

  @Get('sellers')
  @ApiOperation({ summary: 'List seller applications/accounts (filter by status)' })
  @ApiQuery({ name: 'status', enum: SellerStatus, required: false })
  listSellers(@Query('status') status?: SellerStatus) {
    return this.adminService.listSellers(status);
  }

  @Get('products')
  @ApiOperation({ summary: 'List products for moderation (filter by moderationStatus)' })
  @ApiQuery({ name: 'status', enum: ProductModerationStatus, required: false })
  listProducts(@Query('status') status?: ProductModerationStatus) {
    return this.adminService.listProductsForModeration(status);
  }

  @Get('gstin-logs/flagged')
  @ApiOperation({ summary: 'List flagged GSTIN verification logs' })
  listFlaggedGstin() {
    return this.adminService.listFlaggedGstinLogs();
  }

  @Get('withdrawals')
  @ApiOperation({ summary: 'List seller withdrawal requests' })
  @ApiQuery({ name: 'status', enum: WithdrawalStatus, required: false })
  listWithdrawals(@Query('status') status?: WithdrawalStatus) {
    return this.adminService.listWithdrawals(status);
  }

  @Get('refunds')
  @ApiOperation({ summary: 'List refunds (filter by status, e.g. ESCALATED_ADMIN)' })
  @ApiQuery({ name: 'status', enum: RefundStatus, required: false })
  listRefunds(@Query('status') status?: RefundStatus) {
    return this.adminService.listRefunds(status);
  }

  @Get('disputes')
  @ApiOperation({ summary: 'List customer/seller disputes' })
  @ApiQuery({ name: 'status', enum: DisputeStatus, required: false })
  listDisputes(@Query('status') status?: DisputeStatus) {
    return this.adminService.listDisputes(status);
  }

  @Post('refunds/:refundId/pause')
  @ApiOperation({ summary: 'Pause or resume automatic refund retries' })
  pauseRefund(
    @CurrentUser() admin: AuthenticatedUser,
    @Param('refundId', ParseUUIDPipe) refundId: string,
    @Body() dto: PauseRefundDto,
  ) {
    return this.paymentsService.adminPauseOrResumeRefund(
      refundId,
      dto.pause,
      admin.id,
      admin.roles,
      dto.notes,
    );
  }

  @Post('refunds/:refundId/resolve')
  @ApiOperation({ summary: 'Manually resolve an escalated or paused refund' })
  resolveRefund(
    @CurrentUser() admin: AuthenticatedUser,
    @Param('refundId', ParseUUIDPipe) refundId: string,
    @Body() dto: ResolveRefundDto,
  ) {
    return this.paymentsService.adminResolveEscalatedRefund(
      refundId,
      admin.id,
      admin.roles,
      dto.providerRefundId,
      dto.notes,
    );
  }

  @Post('orders/:sellerOrderId/resolve-return')
  @ApiOperation({ summary: 'Resolve an overdue escalated return (RETURN_ESCALATED)' })
  resolveOverdueReturn(
    @CurrentUser() admin: AuthenticatedUser,
    @Param('sellerOrderId', ParseUUIDPipe) sellerOrderId: string,
    @Body() dto: ResolveOverdueReturnDto,
  ) {
    return this.ordersService.adminResolveOverdueReturn(
      sellerOrderId,
      admin.id,
      admin.roles,
      dto.approveRefund,
      dto.notes,
    );
  }

  @Post('wallets/:walletId/adjust')
  @ApiOperation({ summary: 'Audit-logged manual wallet balance adjustment' })
  adjustWallet(
    @CurrentUser() admin: AuthenticatedUser,
    @Param('walletId', ParseUUIDPipe) walletId: string,
    @Body() dto: AdjustWalletDto,
  ) {
    return this.walletsService.adminAdjustWallet(
      walletId,
      dto,
      admin.id,
      admin.roles,
    );
  }
}
