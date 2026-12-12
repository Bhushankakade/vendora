import { Injectable, Logger } from '@nestjs/common';

@Injectable()
export class SmsService {
  private readonly logger = new Logger(SmsService.name);

  async sendSms(
    to: string,
    message: string,
  ): Promise<{ delivered: boolean; mode: string }> {
    this.logger.debug(`[SMS-DEV] To: ${to} | Body: ${message}`);
    return { delivered: false, mode: 'mock' };
  }
}
