import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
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
import { IsBoolean, IsOptional, IsString } from 'class-validator';
import { Response } from 'express';
import {
  AuthenticatedUser,
  CurrentUser,
} from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { GstService } from './gst.service';

class ReviewCreditNoteDto {
  @IsBoolean() approve!: boolean;
  @IsOptional() @IsString() rejectionReason?: string;
}

@ApiTags('GST, Invoices & Credit Notes')
@ApiBearerAuth()
@Controller('gst')
export class GstController {
  constructor(private readonly gstService: GstService) {}

  @Get('invoices/:id')
  @ApiOperation({ summary: 'View GST invoice by ID (Customer, Seller, or Admin)' })
  getInvoice(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.gstService.getInvoiceById(user.id, user.roles, id);
  }

  @Get('credit-notes')
  @ApiOperation({ summary: 'List credit notes for current seller/customer/admin' })
  listCreditNotes(@CurrentUser() user: AuthenticatedUser) {
    return this.gstService.listCreditNotes(user.id, user.roles);
  }

  @Post('credit-notes/:id/review')
  @Roles('SELLER')
  @ApiOperation({
    summary: 'Seller: Approve or reject draft credit note within 48h window',
  })
  reviewCreditNote(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReviewCreditNoteDto,
  ) {
    return this.gstService.sellerReviewCreditNote(
      user.id,
      id,
      dto.approve,
      dto.rejectionReason,
    );
  }

  @Get('reports/seller')
  @Roles('SELLER')
  @ApiOperation({
    summary: 'Seller: Export/view financial-year GST sales & credit note report (json|csv|pdf|xlsx)',
  })
  @ApiQuery({ name: 'financialYear', required: false, example: '2026-27' })
  @ApiQuery({
    name: 'format',
    enum: ['json', 'csv', 'pdf', 'xlsx'],
    required: false,
  })
  async sellerReport(
    @CurrentUser() user: AuthenticatedUser,
    @Query('financialYear') financialYear?: string,
    @Query('format') format: 'json' | 'csv' | 'pdf' | 'xlsx' = 'json',
    @Res({ passthrough: true }) res?: Response,
  ) {
    const result = await this.gstService.getSellerGstReport(
      user.id,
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
}
