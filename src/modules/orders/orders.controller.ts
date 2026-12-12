import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  AuthenticatedUser,
  CurrentUser,
} from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import {
  CancelOrderDto,
  CheckoutDto,
  ConfirmReturnDto,
  FailedDeliveryDto,
  SellerOrderStatusDto,
  VerifyDeliveryOtpDto,
} from './dto/orders.dto';
import { OrdersService } from './orders.service';

@ApiTags('Checkout & Orders')
@ApiBearerAuth()
@Controller('orders')
export class OrdersController {
  constructor(private readonly ordersService: OrdersService) {}

  @Post('checkout')
  @ApiOperation({
    summary:
      'Customer: Execute all-or-nothing multi-seller checkout with 15-min inventory reservation',
  })
  checkout(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CheckoutDto,
  ) {
    return this.ordersService.checkout(user.id, dto);
  }

  @Get('my')
  @ApiOperation({ summary: 'Customer: List unified checkout orders & sub-orders' })
  listMyOrders(@CurrentUser() user: AuthenticatedUser) {
    return this.ordersService.listCustomerOrders(user.id);
  }

  @Get('my/:id')
  @ApiOperation({ summary: 'Customer: Get single checkout order detail' })
  getMyOrder(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.ordersService.getCustomerOrderDetail(user.id, id);
  }

  @Get('seller-orders/:id/tracking')
  @ApiOperation({
    summary: 'Customer/Seller: View seller order delivery tracking & attempts',
  })
  getTracking(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.ordersService.getSellerOrderTracking(user.id, id);
  }

  @Post('seller-orders/:id/cancel')
  @ApiOperation({
    summary: 'Customer: Cancel seller order before shipment',
  })
  cancelByCustomer(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CancelOrderDto,
  ) {
    return this.ordersService.cancelByCustomer(user.id, id, dto.reason);
  }

  @Get('seller')
  @Roles('SELLER')
  @ApiOperation({ summary: 'Seller: List seller-specific orders' })
  listSellerOrders(@CurrentUser() user: AuthenticatedUser) {
    return this.ordersService.listSellerOrders(user.id);
  }

  @Patch('seller-orders/:id/status')
  @Roles('SELLER')
  @ApiOperation({
    summary:
      'Seller: Update order status (CONFIRMED, PACKED, SHIPPED with tracking, OUT_FOR_DELIVERY -> issues 2h Delivery OTP, CANCELLED)',
  })
  updateSellerOrderStatus(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SellerOrderStatusDto,
  ) {
    return this.ordersService.sellerUpdateOrderStatus(user.id, id, dto);
  }

  @Post('seller-orders/:id/verify-delivery-otp')
  @Roles('SELLER')
  @ApiOperation({
    summary:
      'Seller: Verify 2h Delivery OTP to confirm delivery, COD cash collection, and release wallet earnings',
  })
  verifyDeliveryOtp(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: VerifyDeliveryOtpDto,
  ) {
    return this.ordersService.verifyDeliveryOtp(user.id, id, dto.code);
  }

  @Post('seller-orders/:id/resend-delivery-otp')
  @Roles('SELLER')
  @ApiOperation({
    summary: 'Seller: Resend 2h Delivery OTP (max 3 resends)',
  })
  resendDeliveryOtp(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.ordersService.resendDeliveryOtp(user.id, id);
  }

  @Post('seller-orders/:id/delivery-failed')
  @Roles('SELLER')
  @ApiOperation({
    summary:
      'Seller: Record failed delivery attempt (auto-cancels after 3 attempts with 48h return SLA)',
  })
  recordFailedDelivery(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: FailedDeliveryDto,
  ) {
    return this.ordersService.recordFailedDeliveryAttempt(
      user.id,
      id,
      dto.reason,
    );
  }

  @Post('seller-orders/:id/confirm-return')
  @Roles('SELLER')
  @ApiOperation({
    summary:
      'Seller: Confirm return package receipt within 48h (restores stock only if sellable)',
  })
  confirmReturn(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ConfirmReturnDto,
  ) {
    return this.ordersService.confirmReturnReceived(
      user.id,
      id,
      dto.isSellable,
      dto.notes,
    );
  }
}
