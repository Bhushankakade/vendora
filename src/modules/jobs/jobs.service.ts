import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Queue, Worker } from 'bullmq';
import { GstService } from '../gst/gst.service';
import { NotificationsService } from '../notifications/notifications.service';
import { OrdersService } from '../orders/orders.service';
import { PaymentsService } from '../payments/payments.service';
import { SellersService } from '../sellers/sellers.service';

@Injectable()
export class JobsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(JobsService.name);
  private queue?: Queue;
  private worker?: Worker;
  private intervalTimer?: NodeJS.Timeout;

  constructor(
    private readonly configService: ConfigService,
    private readonly ordersService: OrdersService,
    private readonly paymentsService: PaymentsService,
    private readonly gstService: GstService,
    private readonly sellersService: SellersService,
    private readonly notificationsService: NotificationsService,
  ) {}

  async onModuleInit() {
    const redisEnabled =
      this.configService.get<string>('REDIS_ENABLED') === 'true';
    const isTest = this.configService.get<string>('NODE_ENV') === 'test';

    if (redisEnabled) {
      const connection = {
        host: this.configService.get<string>('REDIS_HOST') ?? 'localhost',
        port: Number(this.configService.get<string>('REDIS_PORT') ?? 6379),
        password: this.configService.get<string>('REDIS_PASSWORD') || undefined,
      };
      this.queue = new Queue('vendora-maintenance', { connection });
      this.worker = new Worker(
        'vendora-maintenance',
        async (job) => {
          if (job.name === 'maintenance-tick') {
            await this.runAllScheduledMaintenance();
          } else if (job.name === 'weekly-gstin') {
            await this.sellersService.runWeeklyGstinReverification();
          }
        },
        { connection },
      );

      await this.queue.add(
        'maintenance-tick',
        {},
        { repeat: { every: 60_000 }, jobId: 'maintenance-tick-every-1m' },
      );
      await this.queue.add(
        'weekly-gstin',
        {},
        { repeat: { pattern: '0 2 * * 0' }, jobId: 'weekly-gstin-check' },
      );
      this.logger.log('BullMQ background job queue & worker initialized');
    } else if (!isTest) {
      this.intervalTimer = setInterval(() => {
        void this.runAllScheduledMaintenance().catch((err) =>
          this.logger.error('Maintenance tick failed', err),
        );
      }, 60_000);
      this.logger.log('In-process maintenance interval initialized (Redis disabled)');
    }
  }

  async onModuleDestroy() {
    if (this.intervalTimer) clearInterval(this.intervalTimer);
    if (this.worker) await this.worker.close();
    if (this.queue) await this.queue.close();
  }

  async runAllScheduledMaintenance(now: Date = new Date()) {
    const [
      releasedReservations,
      processedRefundRetries,
      escalatedReturns,
      escalatedCreditNotes,
      dispatchedPromos,
    ] = await Promise.all([
      this.ordersService.releaseExpiredReservations(now),
      this.paymentsService.processDueRefundRetries(now),
      this.ordersService.escalateOverdueReturns(now),
      this.gstService.escalateOverdueCreditNotes(now),
      this.notificationsService.dispatchDeferredNotifications(now),
    ]);

    return {
      releasedReservations,
      processedRefundRetries,
      escalatedReturns,
      escalatedCreditNotes,
      dispatchedPromos,
    };
  }
}
