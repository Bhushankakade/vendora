import {
  BadRequestException,
  Injectable,
  Logger,
  Optional,
} from '@nestjs/common';
import {
  Language,
  NotificationCategory,
  NotificationChannel,
  NotificationStatus,
  Prisma,
} from '@prisma/client';
import { VENDORA_CONSTANTS } from '../../common/constants/business.constants';
import { PrismaService } from '../../prisma/prisma.service';
import { MailService } from '../mail/mail.service';
import { renderNotificationTemplate } from './notification-templates';
import { PushService } from './push.service';
import { SmsService } from './sms.service';

export interface SendNotificationInput {
  userId: string;
  category: NotificationCategory;
  templateKey: string;
  vars?: Record<string, string | number>;
  channels?: NotificationChannel[];
  mandatory?: boolean;
  now?: Date;
}

@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly mailService?: MailService,
    @Optional() private readonly smsService?: SmsService,
    @Optional() private readonly pushService?: PushService,
  ) {}

  async getPreferences(userId: string) {
    return this.prisma.notificationPreference.upsert({
      where: { userId },
      update: {},
      create: { userId },
    });
  }

  async updatePreferences(
    userId: string,
    dto: {
      emailEnabled?: boolean;
      smsEnabled?: boolean;
      inAppEnabled?: boolean;
      pushEnabled?: boolean;
      promotionalOptIn?: boolean;
      timezone?: string;
      fcmToken?: string;
    },
  ) {
    return this.prisma.notificationPreference.upsert({
      where: { userId },
      update: dto,
      create: { userId, ...dto },
    });
  }

  async listUserNotifications(userId: string, limit = 50) {
    return this.prisma.notification.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      take: Math.min(limit, 100),
    });
  }

  async markAsRead(userId: string, notificationId: string) {
    return this.prisma.notification.updateMany({
      where: { id: notificationId, userId },
      data: { status: NotificationStatus.READ, readAt: new Date() },
    });
  }

  /**
   * Computes local hour and local YYYY-MM-DD in the user's timezone, plus next 9:00 AM window if outside 9 AM - 9 PM.
   */
  evaluatePromotionalSchedule(
    now: Date,
    timezone: string,
  ): {
    localDateKey: string;
    inAllowedWindow: boolean;
    nextAllowedAt: Date;
  } {
    const tz = timezone || VENDORA_CONSTANTS.DEFAULT_TIMEZONE;
    let parts: Intl.DateTimeFormatPart[];
    try {
      parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: tz,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }).formatToParts(now);
    } catch {
      parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: VENDORA_CONSTANTS.DEFAULT_TIMEZONE,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }).formatToParts(now);
    }

    const get = (type: string) =>
      parts.find((p) => p.type === type)?.value ?? '00';
    const year = Number(get('year'));
    const month = Number(get('month'));
    const day = Number(get('day'));
    const hour = Number(get('hour')) % 24;
    const localDateKey = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;

    const inAllowedWindow =
      hour >= VENDORA_CONSTANTS.PROMO_WINDOW_START_HOUR &&
      hour < VENDORA_CONSTANTS.PROMO_WINDOW_END_HOUR;

    // Approximate next 9:00 AM local by shifting hours from current local hour
    const hoursUntil9Am =
      hour < VENDORA_CONSTANTS.PROMO_WINDOW_START_HOUR
        ? VENDORA_CONSTANTS.PROMO_WINDOW_START_HOUR - hour
        : 24 - hour + VENDORA_CONSTANTS.PROMO_WINDOW_START_HOUR;
    const nextAllowedAt = new Date(
      now.getTime() + hoursUntil9Am * 60 * 60 * 1000,
    );
    nextAllowedAt.setUTCMinutes(0, 0, 0);

    return { localDateKey, inAllowedWindow, nextAllowedAt };
  }

  async send(input: SendNotificationInput) {
    const user = await this.prisma.user.findUnique({
      where: { id: input.userId },
      include: { notificationPreference: true },
    });
    if (!user) return [];

    const prefs =
      user.notificationPreference ??
      (await this.prisma.notificationPreference.create({
        data: { userId: user.id },
      }));

    const now = input.now ?? new Date();
    const channels = input.channels ?? [NotificationChannel.IN_APP];

    // Promotional policy enforcement (PRD §8.2)
    let isDeferredPromo = false;
    let scheduledFor: Date | null = null;

    if (input.category === NotificationCategory.PROMOTIONAL) {
      if (!prefs.promotionalOptIn) {
        return [];
      }

      // Max 1 promotional notification per customer per local calendar day
      const { localDateKey, inAllowedWindow, nextAllowedAt } =
        this.evaluatePromotionalSchedule(now, prefs.timezone);

      const recentPromos = await this.prisma.notification.findMany({
        where: {
          userId: user.id,
          category: NotificationCategory.PROMOTIONAL,
          createdAt: { gte: new Date(now.getTime() - 36 * 60 * 60 * 1000) },
        },
        select: { createdAt: true, scheduledFor: true },
      });

      const alreadySentToday = recentPromos.some((n) => {
        const refDate = n.scheduledFor ?? n.createdAt;
        return (
          this.evaluatePromotionalSchedule(refDate, prefs.timezone)
            .localDateKey === localDateKey
        );
      });

      if (alreadySentToday) {
        throw new BadRequestException(
          'Promotional notification daily limit (1 per local calendar day) reached',
        );
      }

      if (!inAllowedWindow) {
        isDeferredPromo = true;
        scheduledFor = nextAllowedAt;
      }
    }

    const rendered = renderNotificationTemplate(
      input.templateKey,
      user.preferredLanguage ?? Language.EN,
      input.vars ?? {},
    );

    const created = [];
    for (const channel of channels) {
      const channelAllowed =
        input.mandatory ||
        (channel === NotificationChannel.IN_APP && prefs.inAppEnabled) ||
        (channel === NotificationChannel.EMAIL && prefs.emailEnabled) ||
        (channel === NotificationChannel.SMS && prefs.smsEnabled) ||
        (channel === NotificationChannel.PUSH && prefs.pushEnabled);

      if (!channelAllowed) continue;

      const status = isDeferredPromo
        ? NotificationStatus.DEFERRED
        : NotificationStatus.SENT;

      const row = await this.prisma.notification.create({
        data: {
          userId: user.id,
          channel,
          category: input.category,
          language: user.preferredLanguage,
          templateKey: input.templateKey,
          title: rendered.title,
          body: rendered.body,
          payload: (input.vars ?? {}) as Prisma.InputJsonValue,
          status,
          scheduledFor,
          sentAt: isDeferredPromo ? null : now,
        },
      });
      created.push(row);

      if (!isDeferredPromo) {
        if (channel === NotificationChannel.EMAIL && user.email && this.mailService) {
          await this.mailService.sendMail({
            to: user.email,
            subject: rendered.title,
            text: rendered.body,
          });
        }
        if (channel === NotificationChannel.SMS && user.phone && this.smsService) {
          await this.smsService.sendSms(
            user.phone,
            `${rendered.title}: ${rendered.body}`,
          );
        }
        if (channel === NotificationChannel.PUSH && this.pushService) {
          await this.pushService.sendPush({
            token: prefs.fcmToken,
            title: rendered.title,
            body: rendered.body,
            data: { templateKey: input.templateKey },
          });
        }
        this.logger.debug(
          `[${channel}] -> user=${user.id} (${user.preferredLanguage}): ${rendered.title}`,
        );
      }
    }

    return created;
  }

  async dispatchDeferredNotifications(now: Date = new Date()): Promise<number> {
    const due = await this.prisma.notification.findMany({
      where: {
        status: NotificationStatus.DEFERRED,
        scheduledFor: { lte: now },
      },
      take: 200,
    });

    for (const item of due) {
      await this.prisma.notification.update({
        where: { id: item.id },
        data: {
          status: NotificationStatus.SENT,
          sentAt: now,
        },
      });
    }
    return due.length;
  }
}
