import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { VENDORA_CONSTANTS } from '../../common/constants/business.constants';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';

export interface CodConfig {
  enabled: boolean;
  maxOrderPaise: number;
}

export interface FailedDeliveryPolicy {
  defaultChargePaise: number;
  borneBy: 'SELLER' | 'PLATFORM';
}

@Injectable()
export class SettingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
  ) {}

  async getSetting<T>(key: string, fallback: T): Promise<T> {
    const row = await this.prisma.platformSetting.findUnique({ where: { key } });
    if (!row) return fallback;
    return row.value as T;
  }

  async setSetting(
    key: string,
    value: unknown,
    actorId: string,
    actorRoles: string[],
  ) {
    const before = await this.prisma.platformSetting.findUnique({
      where: { key },
    });
    const updated = await this.prisma.platformSetting.upsert({
      where: { key },
      update: {
        value: value as Prisma.InputJsonValue,
        updatedById: actorId,
      },
      create: {
        key,
        value: value as Prisma.InputJsonValue,
        updatedById: actorId,
      },
    });
    await this.auditService.log({
      actorId,
      actorRoles,
      action: 'PLATFORM_SETTING_UPDATED',
      entityType: 'PlatformSetting',
      entityId: key,
      beforeData: before?.value ?? null,
      afterData: value,
    });
    return updated;
  }

  async getCodConfig(): Promise<CodConfig> {
    return this.getSetting<CodConfig>('cod_config', {
      enabled: true,
      maxOrderPaise: VENDORA_CONSTANTS.DEFAULT_MAX_COD_AMOUNT_PAISE,
    });
  }

  async getDefaultCommissionBps(): Promise<number> {
    const val = await this.getSetting<{ rateBps: number }>(
      'default_commission',
      { rateBps: VENDORA_CONSTANTS.DEFAULT_COMMISSION_RATE_BPS },
    );
    return val.rateBps;
  }

  async getFailedDeliveryPolicy(): Promise<FailedDeliveryPolicy> {
    return this.getSetting<FailedDeliveryPolicy>('failed_delivery_policy', {
      defaultChargePaise: VENDORA_CONSTANTS.DEFAULT_FAILED_DELIVERY_CHARGE_PAISE,
      borneBy: 'SELLER',
    });
  }
}
