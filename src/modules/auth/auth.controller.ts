import { Body, Controller, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  AuthenticatedUser,
  CurrentUser,
} from '../../common/decorators/current-user.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { AuthService } from './auth.service';
import {
  LoginDto,
  RefreshDto,
  RegisterDto,
  RequestOtpDto,
  RequestPasswordResetDto,
  ResetPasswordDto,
  VerifyOtpDto,
} from './dto/auth.dto';

@ApiTags('Authentication')
@Controller('auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Post('register')
  @Public()
  @ApiOperation({
    summary:
      'Register a new user account (CUSTOMER role default) and send verification OTP email via Mailpit/SMTP',
  })
  register(@Body() dto: RegisterDto) {
    return this.authService.register(dto);
  }

  @Post('login')
  @Public()
  @ApiOperation({ summary: 'Authenticate user and issue JWT tokens' })
  login(@Body() dto: LoginDto) {
    return this.authService.login(dto);
  }

  @Post('refresh')
  @Public()
  @ApiOperation({ summary: 'Rotate refresh token and issue new access token' })
  refresh(@Body() dto: RefreshDto) {
    return this.authService.refresh(dto.refreshToken);
  }

  @Post('logout')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Revoke refresh token' })
  logout(@Body() dto: RefreshDto) {
    return this.authService.logout(dto.refreshToken);
  }

  @Post('otp/request')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Request contact verification OTP (dispatches Mailpit/SMTP email if target is email)',
  })
  requestOtp(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: RequestOtpDto,
  ) {
    return this.authService.requestVerificationOtp(user.id, dto.target);
  }

  @Post('otp/verify')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Verify contact OTP' })
  verifyOtp(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: VerifyOtpDto,
  ) {
    return this.authService.verifyContactOtp(user.id, dto.target, dto.code);
  }

  @Post('password-reset/request')
  @Public()
  @ApiOperation({ summary: 'Request password reset OTP via Mailpit/SMTP email' })
  requestPasswordReset(@Body() dto: RequestPasswordResetDto) {
    return this.authService.requestPasswordReset(dto.email);
  }

  @Post('password-reset/confirm')
  @Public()
  @ApiOperation({ summary: 'Confirm password reset OTP and set new password' })
  resetPassword(@Body() dto: ResetPasswordDto) {
    return this.authService.resetPassword(
      dto.email,
      dto.code,
      dto.newPassword,
    );
  }
}
