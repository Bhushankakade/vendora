import { Body, Controller, Get, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsInt, Min } from 'class-validator';
import {
  AuthenticatedUser,
  CurrentUser,
} from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { WalletsService } from './wallets.service';

class WithdrawalDto {
  @IsInt() @Min(10000) amountPaise!: number;
}

@ApiTags('Wallets & Withdrawals')
@ApiBearerAuth()
@Controller('wallets')
export class WalletsController {
  constructor(private readonly walletsService: WalletsService) {}

  @Get('customer/me')
  @ApiOperation({ summary: 'Get customer Vendora wallet balance and transactions' })
  getCustomerWallet(@CurrentUser() user: AuthenticatedUser) {
    return this.walletsService.getCustomerWalletDetails(user.id);
  }

  @Get('seller/me')
  @Roles('SELLER')
  @ApiOperation({
    summary: 'Seller: Get seller wallet balance, transactions, and withdrawals',
  })
  getSellerWallet(@CurrentUser() user: AuthenticatedUser) {
    return this.walletsService.getSellerWalletDetails(user.id);
  }

  @Post('seller/withdrawals')
  @Roles('SELLER')
  @ApiOperation({
    summary: 'Seller: Request a withdrawal from available wallet balance',
  })
  requestWithdrawal(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: WithdrawalDto,
  ) {
    return this.walletsService.requestWithdrawal(user.id, dto.amountPaise);
  }
}
