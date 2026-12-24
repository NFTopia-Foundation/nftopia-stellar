import { Injectable, Logger } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bull';
import type { Queue } from 'bull';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { EmailLog, EmailStatus, EmailType } from './entities/email-log.entity';
import { EmailTemplateService } from './template.service';
import {
  EMAIL_QUEUE_NAME,
  SEND_EMAIL_JOB,
} from './interfaces/email-job.interface';
import { getEmailConfig } from './email.config';

const DEFAULT_JOB_OPTIONS = {
  attempts: 5,
  backoff: { type: 'exponential' as const, delay: 2000 },
  removeOnComplete: true,
  removeOnFail: false,
};

/**
 * Public entry point for sending transactional email. Every method renders
 * the relevant Handlebars template, writes a queued EmailLog row, and
 * enqueues a Bull job for the EmailProcessor to deliver asynchronously —
 * callers never block on the network round-trip to the email provider.
 */
@Injectable()
export class EmailService {
  private readonly logger = new Logger(EmailService.name);
  private readonly frontendUrl: string;

  constructor(
    @InjectQueue(EMAIL_QUEUE_NAME) private readonly emailQueue: Queue,
    @InjectRepository(EmailLog)
    private readonly emailLogRepo: Repository<EmailLog>,
    private readonly templateService: EmailTemplateService,
  ) {
    this.frontendUrl = getEmailConfig(process.env).frontendUrl;
  }

  async sendVerificationEmail(
    to: string,
    token: string,
    username?: string,
  ): Promise<void> {
    const verificationUrl = `${this.frontendUrl}/verify-email?token=${encodeURIComponent(token)}`;
    const { html, text } = this.templateService.render('verification-email', {
      username: username || 'there',
      verificationUrl,
    });

    await this.enqueue(
      EmailType.VERIFICATION,
      to,
      'Verify your NFTopia email address',
      html,
      text,
      {},
    );
  }

  async sendPasswordResetEmail(
    to: string,
    token: string,
    username?: string,
  ): Promise<void> {
    const resetUrl = `${this.frontendUrl}/reset-password?token=${encodeURIComponent(token)}`;
    const { html, text } = this.templateService.render('password-reset', {
      username: username || 'there',
      resetUrl,
    });

    await this.enqueue(
      EmailType.PASSWORD_RESET,
      to,
      'Reset your NFTopia password',
      html,
      text,
      {},
    );
  }

  async sendPasswordChangedEmail(to: string, username?: string): Promise<void> {
    const { html, text } = this.templateService.render('password-changed', {
      username: username || 'there',
    });

    await this.enqueue(
      EmailType.PASSWORD_CHANGED,
      to,
      'Your NFTopia password was changed',
      html,
      text,
      {},
    );
  }

  async sendAccountDeletionVerificationEmail(
    to: string,
    token: string,
    username?: string,
  ): Promise<void> {
    const verificationUrl = `${this.frontendUrl}/account/deletion?token=${encodeURIComponent(token)}`;
    const { html, text } = this.templateService.render(
      'account-deletion-verification',
      { username: username || 'there', verificationUrl },
    );

    await this.enqueue(
      EmailType.ACCOUNT_DELETION_VERIFICATION,
      to,
      'Verify your NFTopia account deletion request',
      html,
      text,
      {},
    );
  }

  async sendBidNotificationEmail(
    to: string,
    auctionId: string,
    amount: number,
    username?: string,
  ): Promise<void> {
    const auctionUrl = `${this.frontendUrl}/auctions/${auctionId}`;
    const { html, text } = this.templateService.render('bid-notification', {
      username: username || 'there',
      auctionId,
      amount: amount.toFixed(2),
      auctionUrl,
    });

    await this.enqueue(
      EmailType.BID_NOTIFICATION,
      to,
      'New bid on your auction',
      html,
      text,
      { auctionId, amount },
    );
  }

  async sendAuctionWonEmail(
    to: string,
    auctionId: string,
    nftName: string,
    username?: string,
  ): Promise<void> {
    const auctionUrl = `${this.frontendUrl}/auctions/${auctionId}`;
    const { html, text } = this.templateService.render('auction-won', {
      username: username || 'there',
      auctionId,
      nftName,
      auctionUrl,
    });

    await this.enqueue(
      EmailType.AUCTION_WON,
      to,
      `You won ${nftName}!`,
      html,
      text,
      { auctionId, nftName },
    );
  }

  async sendModerationExhaustedAlertEmail(
    to: string,
    listingId: string,
    errorMessage: string,
    suppressedCount: number,
  ): Promise<void> {
    const { html, text } = this.templateService.render(
      'moderation-exhausted-alert',
      { listingId, errorMessage, suppressedCount },
    );

    await this.enqueue(
      EmailType.MODERATION_EXHAUSTED_ALERT,
      to,
      'AI moderation retries exhausted',
      html,
      text,
      { listingId, suppressedCount },
    );
  }

  async sendAiPlatformSpendAlertEmail(
    to: string | undefined,
    window: string,
    threshold: number,
    spend: number,
    rows: Array<{ toolSet: string; estimatedCostUsd: number }>,
  ): Promise<void> {
    if (!to) return;
    const { html, text } = this.templateService.render(
      'ai-platform-spend-alert',
      {
        window,
        threshold: threshold.toFixed(2),
        spend: spend.toFixed(2),
        breakdown: rows
          .map((row) => `${row.toolSet}: $${row.estimatedCostUsd.toFixed(2)}`)
          .join(', '),
      },
    );
    await this.enqueue(
      EmailType.AI_PLATFORM_SPEND_ALERT,
      to,
      `AI ${window} spend threshold crossed`,
      html,
      text,
      { window, threshold, spend, rows },
    );
  }

  async sendIndexerLagAlertEmail(
    to: string,
    pipeline: string,
    lagLedgers: number,
    threshold: number,
    suppressedCount: number,
  ): Promise<void> {
    const { html, text } = this.templateService.render('indexer-lag-alert', {
      pipeline,
      lagLedgers,
      threshold,
      suppressedCount,
    });

    await this.enqueue(
      EmailType.INDEXER_LAG_ALERT,
      to,
      `Indexer lag alert: ${pipeline}`,
      html,
      text,
      { pipeline, lagLedgers, threshold, suppressedCount },
    );
  }

  async sendTransactionDlqAlertEmail(
    to: string,
    dlqSize: number,
    queueSize: number,
    threshold: number,
    suppressedCount: number,
  ): Promise<void> {
    const { html, text } = this.templateService.render(
      'transaction-dlq-alert',
      { dlqSize, queueSize, threshold, suppressedCount },
    );

    await this.enqueue(
      EmailType.TRANSACTION_DLQ_ALERT,
      to,
      `Transaction-retry DLQ alert (${dlqSize} entries)`,
      html,
      text,
      { dlqSize, queueSize, threshold, suppressedCount },
    );
  }

  private async enqueue(
    type: EmailType,
    to: string,
    subject: string,
    html: string,
    text: string,
    metadata: Record<string, unknown>,
  ): Promise<void> {
    const log = await this.emailLogRepo.save(
      this.emailLogRepo.create({
        to,
        subject,
        type,
        status: EmailStatus.QUEUED,
        metadata,
      }),
    );

    try {
      await this.emailQueue.add(
        SEND_EMAIL_JOB,
        { logId: log.id, to, subject, html, text, type },
        DEFAULT_JOB_OPTIONS,
      );
    } catch (err) {
      const message = (err as Error).message;
      this.logger.error(
        `Failed to enqueue email to=${to} type=${type}: ${message}`,
      );
      await this.emailLogRepo.update(log.id, {
        status: EmailStatus.FAILED,
        error: message,
      });
    }
  }
}
