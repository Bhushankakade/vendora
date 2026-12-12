import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsBoolean, IsOptional, IsString } from 'class-validator';
import { NotificationCategory, NotificationChannel } from '@prisma/client';
import {
  AuthenticatedUser,
  CurrentUser,
} from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { NotificationsService } from './notifications.service';

class UpdatePreferencesDto {
  @ApiPropertyOptional() @IsOptional() @IsBoolean() emailEnabled?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() smsEnabled?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() inAppEnabled?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() pushEnabled?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() promotionalOptIn?: boolean;
  @ApiPropertyOptional({ example: 'Asia/Kolkata' }) @IsOptional() @IsString() timezone?: string;
  @ApiPropertyOptional({ description: 'Firebase FCM device token' }) @IsOptional() @IsString() fcmToken?: string;
}

class SendPromoDto {
  @IsString() userId!: string;
  @IsString() title!: string;
  @IsString() message!: string;
}

@ApiTags('Notifications')
@ApiBearerAuth()
@Controller('notifications')
export class NotificationsController {
  constructor(private readonly notificationsService: NotificationsService) {}

  @Get()
  @ApiOperation({ summary: 'List current user notifications' })
  list(@CurrentUser() user: AuthenticatedUser) {
    return this.notificationsService.listUserNotifications(user.id);
  }

  @Get('preferences')
  @ApiOperation({ summary: 'Get notification channel & opt-in preferences' })
  getPreferences(@CurrentUser() user: AuthenticatedUser) {
    return this.notificationsService.getPreferences(user.id);
  }

  @Patch('preferences')
  @ApiOperation({ summary: 'Update notification preferences' })
  updatePreferences(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: UpdatePreferencesDto,
  ) {
    return this.notificationsService.updatePreferences(user.id, dto);
  }

  @Patch(':id/read')
  @ApiOperation({ summary: 'Mark an in-app notification as read' })
  markRead(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.notificationsService.markAsRead(user.id, id);
  }

  @Post('promotional')
  @Roles('ADMIN', 'SUPER_ADMIN')
  @ApiOperation({
    summary:
      'Admin: Send promotional notification (enforces opt-in, 1/day limit, and 9AM-9PM window)',
  })
  sendPromo(@Body() dto: SendPromoDto) {
    return this.notificationsService.send({
      userId: dto.userId,
      category: NotificationCategory.PROMOTIONAL,
      templateKey: 'PROMO_CAMPAIGN',
      vars: { title: dto.title, message: dto.message },
      channels: [NotificationChannel.IN_APP, NotificationChannel.EMAIL],
    });
  }
}
