import { BadRequestException } from '@nestjs/common';
import {
  Language,
  NotificationCategory,
  NotificationChannel,
  NotificationStatus,
} from '@prisma/client';
import { NotificationsService } from './notifications.service';

describe('NotificationsService', () => {
  const mockPrisma = {
    user: { findUnique: jest.fn() },
    notificationPreference: { create: jest.fn(), upsert: jest.fn() },
    notification: {
      findMany: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
    },
  };

  let service: NotificationsService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new NotificationsService(mockPrisma as any);
  });

  it('skips promotional notifications if user has not opted in', async () => {
    mockPrisma.user.findUnique.mockResolvedValue({
      id: 'u1',
      preferredLanguage: Language.HI,
      notificationPreference: {
        promotionalOptIn: false,
        emailEnabled: true,
        inAppEnabled: true,
        timezone: 'Asia/Kolkata',
      },
    });

    const res = await service.send({
      userId: 'u1',
      category: NotificationCategory.PROMOTIONAL,
      templateKey: 'PROMO_CAMPAIGN',
      vars: { title: 'Sale', message: '50% off' },
    });

    expect(res).toEqual([]);
    expect(mockPrisma.notification.create).not.toHaveBeenCalled();
  });

  it('defers promotional notification outside 9:00 AM - 9:00 PM local time', async () => {
    mockPrisma.user.findUnique.mockResolvedValue({
      id: 'u1',
      preferredLanguage: Language.EN,
      notificationPreference: {
        promotionalOptIn: true,
        inAppEnabled: true,
        timezone: 'Asia/Kolkata',
      },
    });
    mockPrisma.notification.findMany.mockResolvedValue([]);
    mockPrisma.notification.create.mockImplementation(async ({ data }) => data);

    // 23:00 IST = 17:30 UTC (outside 9AM - 9PM IST)
    const lateNight = new Date('2026-11-26T17:30:00Z');
    const res = await service.send({
      userId: 'u1',
      category: NotificationCategory.PROMOTIONAL,
      templateKey: 'PROMO_CAMPAIGN',
      vars: { title: 'Diwali Sale', message: 'Check deals' },
      channels: [NotificationChannel.IN_APP],
      now: lateNight,
    });

    expect(res).toHaveLength(1);
    expect(res[0].status).toBe(NotificationStatus.DEFERRED);
    expect(res[0].scheduledFor).toBeInstanceOf(Date);
  });

  it('enforces max 1 promotional notification per local calendar day', async () => {
    const noonIst = new Date('2026-11-26T06:30:00Z'); // 12:00 PM IST
    mockPrisma.user.findUnique.mockResolvedValue({
      id: 'u1',
      preferredLanguage: Language.MR,
      notificationPreference: {
        promotionalOptIn: true,
        inAppEnabled: true,
        timezone: 'Asia/Kolkata',
      },
    });
    mockPrisma.notification.findMany.mockResolvedValue([
      { createdAt: noonIst, scheduledFor: null },
    ]);

    await expect(
      service.send({
        userId: 'u1',
        category: NotificationCategory.PROMOTIONAL,
        templateKey: 'PROMO_CAMPAIGN',
        vars: { title: 'Second Promo', message: 'Should fail' },
        now: new Date('2026-11-26T09:00:00Z'),
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('sends mandatory transactional notifications in Marathi even if promo opted out', async () => {
    mockPrisma.user.findUnique.mockResolvedValue({
      id: 'u1',
      preferredLanguage: Language.MR,
      notificationPreference: {
        promotionalOptIn: false,
        inAppEnabled: false,
        smsEnabled: false,
        timezone: 'Asia/Kolkata',
      },
    });
    mockPrisma.notification.create.mockImplementation(async ({ data }) => data);

    const res = await service.send({
      userId: 'u1',
      category: NotificationCategory.TRANSACTIONAL,
      templateKey: 'ORDER_CONFIRMED',
      vars: { orderNumber: 'VND-001' },
      channels: [NotificationChannel.IN_APP],
      mandatory: true,
    });

    expect(res).toHaveLength(1);
    expect(res[0].status).toBe(NotificationStatus.SENT);
    expect(res[0].title).toBe('ऑर्डर निश्चित झाली');
    expect(res[0].body).toContain('VND-001');
  });
});
