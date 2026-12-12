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
  ApplySellerDto,
  BankAccountDto,
  CreateCommerceSpaceDto,
  UpdateCommerceSpaceDto,
} from './dto/sellers.dto';
import { SellersService } from './sellers.service';

@ApiTags('Sellers & Commerce Spaces')
@ApiBearerAuth()
@Controller('sellers')
export class SellersController {
  constructor(private readonly sellersService: SellersService) {}

  @Post('apply')
  @ApiOperation({
    summary: 'Apply or resubmit seller onboarding application',
  })
  apply(@CurrentUser() user: AuthenticatedUser, @Body() dto: ApplySellerDto) {
    return this.sellersService.applyOrResubmit(user.id, dto);
  }

  @Get('me')
  @ApiOperation({ summary: 'Get authenticated seller profile & status' })
  getMe(@CurrentUser() user: AuthenticatedUser) {
    return this.sellersService.getMySellerProfile(user.id);
  }

  @Get('me/spaces')
  @Roles('SELLER')
  @ApiOperation({ summary: 'List commerce spaces owned by current seller' })
  listSpaces(@CurrentUser() user: AuthenticatedUser) {
    return this.sellersService.listMyCommerceSpaces(user.id);
  }

  @Post('me/spaces')
  @Roles('SELLER')
  @ApiOperation({ summary: 'Create an additional commerce space' })
  createSpace(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateCommerceSpaceDto,
  ) {
    return this.sellersService.createCommerceSpace(user.id, dto);
  }

  @Patch('me/spaces/:spaceId')
  @Roles('SELLER')
  @ApiOperation({ summary: 'Update a commerce space owned by current seller' })
  updateSpace(
    @CurrentUser() user: AuthenticatedUser,
    @Param('spaceId', ParseUUIDPipe) spaceId: string,
    @Body() dto: UpdateCommerceSpaceDto,
  ) {
    return this.sellersService.updateCommerceSpace(user.id, spaceId, dto);
  }

  @Patch('me/bank-account')
  @Roles('SELLER')
  @ApiOperation({ summary: 'Seller: Update payout bank account details' })
  updateBankAccount(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: BankAccountDto,
  ) {
    return this.sellersService.updateBankAccount(
      user.id,
      dto as unknown as Record<string, unknown>,
    );
  }
}
