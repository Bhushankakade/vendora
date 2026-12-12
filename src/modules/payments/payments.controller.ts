import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  AuthenticatedUser,
  CurrentUser,
} from '../../common/decorators/current-user.decorator';
import { Public } from '../../common/decorators/public.decorator';
import {
  ConfirmMockPaymentDto,
  InitiatePaymentDto,
  RequestRefundDto,
  VerifyCodOtpDto,
  WebhookDto,
} from './dto/payments.dto';
import { PaymentsService } from './payments.service';

@ApiTags('Payments, COD & Refunds')
@Controller('payments')
export class PaymentsController {
  constructor(private readonly paymentsService: PaymentsService) {}

  @Post('initiate')
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      'Customer: Initiate or retry online payment within original 15-min reservation window',
  })
  initiate(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: InitiatePaymentDto,
  ) {
    return this.paymentsService.initiateOnlinePayment(user.id, dto);
  }

  @Post(':paymentId/mock-capture')
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      'Development/Test: Simulate payment gateway capture (also tests late-payment stock recheck)',
  })
  mockCapture(
    @Param('paymentId', ParseUUIDPipe) paymentId: string,
    @Body() dto: ConfirmMockPaymentDto,
  ) {
    return this.paymentsService.confirmOnlinePaymentSuccess(
      paymentId,
      dto.providerPaymentId ?? `MOCKPAY-${Date.now()}`,
    );
  }

  @Post('cod/:checkoutOrderId/verify-otp')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Customer: Verify 10-min COD order confirmation OTP' })
  verifyCodOtp(
    @CurrentUser() user: AuthenticatedUser,
    @Param('checkoutOrderId', ParseUUIDPipe) checkoutOrderId: string,
    @Body() dto: VerifyCodOtpDto,
  ) {
    return this.paymentsService.verifyCodOtp(user.id, checkoutOrderId, dto.code);
  }

  @Post('cod/:checkoutOrderId/resend-otp')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Customer: Resend COD confirmation OTP (max 3 resends)' })
  resendCodOtp(
    @CurrentUser() user: AuthenticatedUser,
    @Param('checkoutOrderId', ParseUUIDPipe) checkoutOrderId: string,
  ) {
    return this.paymentsService.resendCodOtp(user.id, checkoutOrderId);
  }

  @Post('webhooks')
  @Public()
  @ApiOperation({
    summary: 'Idempotent payment gateway webhook receiver (supports Razorpay & mock)',
  })
  webhook(
    @Body() dto: WebhookDto,
    @Headers('x-vendora-signature') vendoraSig?: string,
    @Headers('x-razorpay-signature') razorpaySig?: string,
  ) {
    return this.paymentsService.processWebhook(
      dto.provider,
      dto.eventId,
      dto.eventType,
      dto.payload,
      razorpaySig ?? vendoraSig,
    );
  }

  @Post('refunds')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Customer: Request full or partial refund for a seller order',
  })
  requestRefund(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: RequestRefundDto,
  ) {
    return this.paymentsService.requestRefund(user.id, dto);
  }

  @Get('refunds')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Customer: List all own refunds' })
  listRefunds(@CurrentUser() user: AuthenticatedUser) {
    return this.paymentsService.listCustomerRefunds(user.id);
  }

  @Get('refunds/:refundId')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Customer: Track refund status, destination, and retry attempts',
  })
  trackRefund(
    @CurrentUser() user: AuthenticatedUser,
    @Param('refundId', ParseUUIDPipe) refundId: string,
  ) {
    return this.paymentsService.getRefundTracking(user.id, refundId);
  }
}
