import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as nodemailer from 'nodemailer';
import type { Transporter } from 'nodemailer';

export interface SendMailInput {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);
  private transporter: Transporter | null = null;
  private readonly provider: string;
  private readonly fromAddress: string;

  constructor(private readonly configService: ConfigService) {
    this.provider = (
      this.configService.get<string>('EMAIL_PROVIDER') ?? 'mock'
    ).toLowerCase();
    this.fromAddress =
      this.configService.get<string>('MAIL_FROM') ??
      'Vendora <no-reply@vendora.in>';

    const user = this.configService.get<string>('SMTP_USER');
    const pass = this.configService.get<string>('SMTP_PASS');
    const host =
      this.configService.get<string>('SMTP_HOST') ||
      (this.provider === 'mailpit' ? 'localhost' : undefined);
    const port = Number(
      this.configService.get<string>('SMTP_PORT') ||
        (this.provider === 'mailpit' ? 1025 : 587),
    );

    const isTest = this.configService.get<string>('NODE_ENV') === 'test';
    if (!isTest && (this.provider === 'mailpit' || this.provider === 'smtp')) {
      if (this.provider === 'mailpit' || (host && user && pass)) {
        this.transporter = nodemailer.createTransport({
          host: host || 'localhost',
          port,
          secure: port === 465,
          ...(user && pass ? { auth: { user, pass } } : {}),
        });
        this.logger.log(
          `${this.provider.toUpperCase()} SMTP transport initialized (${host || 'localhost'}:${port})`,
        );
      } else {
        this.logger.warn(
          `EMAIL_PROVIDER=${this.provider} set, but SMTP host/credentials are empty. Falling back to log-only mode until credentials are set in .env`,
        );
      }
    }
  }

  async sendMail(input: SendMailInput): Promise<{ delivered: boolean; mode: string }> {
    if (!this.transporter) {
      this.logger.debug(
        `[MOCK EMAIL] To: ${input.to} | Subject: ${input.subject} | Body: ${input.text}`,
      );
      return { delivered: false, mode: 'mock' };
    }

    try {
      await this.transporter.sendMail({
        from: this.fromAddress,
        to: input.to,
        subject: input.subject,
        text: input.text,
        html: input.html,
      });

      this.logger.log(
        `Email sent via ${this.provider.toUpperCase()} to ${input.to}: ${input.subject}`,
      );
      return { delivered: true, mode: this.provider };
    } catch (err) {
      this.logger.error(
        `Failed to send email via ${this.provider} to ${input.to}: ${err instanceof Error ? err.message : String(err)}`,
      );
      return { delivered: false, mode: `${this.provider}-error` };
    }
  }

  async sendOtpEmail(params: {
    to: string;
    fullName?: string;
    otp: string;
    purposeLabel: string;
    ttlMinutes: number;
  }) {
    const greeting = params.fullName ? `Hi ${params.fullName},` : 'Hello,';
    const subject = `Vendora - ${params.purposeLabel} OTP`;
    const text = `${greeting}\n\nYour Vendora ${params.purposeLabel} OTP is: ${params.otp}\nIt is valid for ${params.ttlMinutes} minutes.\n\nIf you did not request this, please ignore this email.`;
    const html = `
      <div style="font-family: Arial, sans-serif; max-width: 520px; margin: 0 auto;">
        <h2>Vendora Verification</h2>
        <p>${greeting}</p>
        <p>Your <strong>${params.purposeLabel}</strong> OTP is:</p>
        <p style="font-size: 28px; font-weight: bold; letter-spacing: 6px; color: #1f2937;">${params.otp}</p>
        <p>This code expires in <strong>${params.ttlMinutes} minutes</strong>.</p>
      </div>
    `;
    return this.sendMail({ to: params.to, subject, text, html });
  }
}
