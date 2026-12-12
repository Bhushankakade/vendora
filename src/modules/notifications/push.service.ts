import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { cert, getApps, initializeApp } from 'firebase-admin/app';
import { getMessaging } from 'firebase-admin/messaging';

@Injectable()
export class PushService {
  private readonly logger = new Logger(PushService.name);
  private readonly ready: boolean = false;

  constructor(private readonly configService: ConfigService) {
    const provider = (
      this.configService.get<string>('FCM_PROVIDER') ?? 'mock'
    ).toLowerCase();
    const projectId = this.configService.get<string>('FCM_PROJECT_ID');
    const clientEmail = this.configService.get<string>('FCM_CLIENT_EMAIL');
    const privateKey = this.configService
      .get<string>('FCM_PRIVATE_KEY')
      ?.replace(/\\n/g, '\n');

    const isTest = this.configService.get<string>('NODE_ENV') === 'test';
    if (!isTest && provider === 'fcm') {
      if (projectId && clientEmail && privateKey) {
        if (getApps().length === 0) {
          initializeApp({
            credential: cert({
              projectId,
              clientEmail,
              privateKey,
            }),
          });
        }
        this.ready = true;
        this.logger.log(`Firebase FCM initialized (project=${projectId})`);
      } else {
        this.logger.warn(
          'FCM_PROVIDER=fcm set, but Firebase credentials are incomplete. Falling back to log-only mode',
        );
      }
    }
  }

  async sendPush(params: {
    token?: string | null;
    title: string;
    body: string;
    data?: Record<string, string>;
  }): Promise<{ delivered: boolean; mode: string }> {
    if (!this.ready || !params.token) {
      this.logger.debug(
        `[MOCK FCM] Token: ${params.token ?? 'none'} | Title: ${params.title}`,
      );
      return { delivered: false, mode: 'mock' };
    }

    try {
      await getMessaging().send({
        token: params.token,
        notification: { title: params.title, body: params.body },
        data: params.data,
      });
      this.logger.log(`FCM push delivered to token=${params.token.slice(0, 12)}...`);
      return { delivered: true, mode: 'fcm' };
    } catch (err) {
      this.logger.error(
        `Failed to send FCM push: ${err instanceof Error ? err.message : String(err)}`,
      );
      return { delivered: false, mode: 'fcm-error' };
    }
  }
}
