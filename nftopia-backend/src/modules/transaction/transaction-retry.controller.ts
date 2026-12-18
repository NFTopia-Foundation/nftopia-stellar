import {
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { TransactionRetryQueueService } from './transaction-retry-queue.service';
import { TransactionRetry } from './entities/transaction-retry.entity';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { UserRole } from '../../common/enums/user-role.enum';
import { TransactionRetryStatus } from './interfaces/transaction-retry.interface';
import { IsOptional, IsString, IsInt, Min, Max } from 'class-validator';
import { Type } from 'class-transformer';
import { DistributedLockService } from '../../common/locks/distributed-lock.service';

/** Hard upper bound on how many DLQ entries one bulk-retry request may target. */
export const BULK_RETRY_DLQ_MAX_LIMIT = 200;
export const BULK_RETRY_DLQ_DEFAULT_LIMIT = 50;
/** Entries are re-enqueued in small batches, with a pause between batches, so one
 * request can't fire an unbounded number of queue inserts in a single tick. */
export const BULK_RETRY_DLQ_BATCH_SIZE = 10;
export const BULK_RETRY_DLQ_BATCH_DELAY_MS = 50;
export const BULK_RETRY_DLQ_LOCK_KEY = 'lock:transaction-retry:bulk-retry-dlq';
export const BULK_RETRY_DLQ_LOCK_TTL_MS = 5 * 60 * 1000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * DTO for querying retry entries
 */
export class RetryQueryDto {
  @IsOptional()
  @IsString()
  status?: TransactionRetryStatus;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 20;
}

/**
 * DTO for retrying a DLQ entry
 */
export class RetryDlqDto {
  @IsOptional()
  @IsString()
  reason?: string;
}

/**
 * DTO for bulk-retrying DLQ entries
 */
export class BulkRetryDlqDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(BULK_RETRY_DLQ_MAX_LIMIT)
  limit?: number;
}

/**
 * Controller for managing transaction retries
 * Provides admin endpoints for monitoring and manual intervention
 */
@Controller('transaction-retry')
@UseGuards(JwtAuthGuard, RolesGuard)
export class TransactionRetryController {
  constructor(
    private readonly retryQueueService: TransactionRetryQueueService,
    private readonly lockService: DistributedLockService,
  ) {}

  /**
   * Get retry metrics
   */
  @Get('metrics')
  @Roles(UserRole.ADMIN)
  async getMetrics() {
    return this.retryQueueService.getMetrics();
  }

  /**
   * Get DLQ entries with pagination
   */
  @Get('dlq')
  @Roles(UserRole.ADMIN)
  async getDlqEntries(@Query() query: RetryQueryDto) {
    const [data, total] = await this.retryQueueService.getDlqEntries(
      query.limit || 20,
      ((query.page || 1) - 1) * (query.limit || 20),
    );
    return {
      data,
      page: query.page || 1,
      limit: query.limit || 20,
      total,
    };
  }

  /**
   * Retry a specific DLQ entry
   */
  @Post('dlq/:retryId/retry')
  @Roles(UserRole.ADMIN)
  async retryDlqEntry(
    @Param('retryId') retryId: string,
    @Body() dto: RetryDlqDto,
  ) {
    const result = await this.retryQueueService.retryDlqEntry(retryId);
    return {
      message: 'DLQ entry re-enqueued for retry',
      reason: dto.reason,
      data: result,
    };
  }

  /**
   * Get retry status for a specific retry ID
   */
  @Get(':retryId')
  @Roles(UserRole.ADMIN)
  async getRetryStatus(@Param('retryId') retryId: string) {
    const result = await this.retryQueueService.getRetryStatus(retryId);
    if (!result) {
      return {
        statusCode: HttpStatus.NOT_FOUND,
        message: `Retry ${retryId} not found`,
      };
    }
    return result;
  }

  /**
   * Get all retries for a specific transaction
   */
  @Get('transaction/:transactionId')
  @Roles(UserRole.ADMIN)
  async getRetriesForTransaction(
    @Param('transactionId') transactionId: string,
  ) {
    const results = await this.retryQueueService.getRetriesForTransaction(
      parseInt(transactionId, 10),
    );
    return results;
  }

  /**
   * Cancel a pending retry
   */
  @Delete(':retryId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Roles(UserRole.ADMIN)
  async cancelRetry(@Param('retryId') retryId: string) {
    await this.retryQueueService.cancelRetry(retryId);
  }

  /**
   * Bulk retry DLQ entries.
   *
   * Bounded to `BULK_RETRY_DLQ_MAX_LIMIT` entries, processed in small
   * batches with a short pause between them, and guarded by a distributed
   * lock so two overlapping bulk retries (two admins, or a double-click)
   * can never run at the same time.
   */
  @Post('dlq/bulk-retry')
  @Roles(UserRole.ADMIN)
  async bulkRetryDlq(@Body() body: BulkRetryDlqDto) {
    const limit = body.limit ?? BULK_RETRY_DLQ_DEFAULT_LIMIT;

    const lockToken = await this.lockService.acquire(
      BULK_RETRY_DLQ_LOCK_KEY,
      BULK_RETRY_DLQ_LOCK_TTL_MS,
    );
    if (!lockToken) {
      throw new ConflictException(
        'A bulk DLQ retry is already in progress; try again once it completes.',
      );
    }

    try {
      const [dlqEntries] = await this.retryQueueService.getDlqEntries(limit, 0);

      const results: Array<{
        retryId: string;
        success: boolean;
        data?: TransactionRetry;
        error?: string;
      }> = [];

      for (
        let start = 0;
        start < dlqEntries.length;
        start += BULK_RETRY_DLQ_BATCH_SIZE
      ) {
        const batch = dlqEntries.slice(
          start,
          start + BULK_RETRY_DLQ_BATCH_SIZE,
        );
        const batchResults = await Promise.all(
          batch.map(async (entry) => {
            try {
              const result = await this.retryQueueService.retryDlqEntry(
                entry.retryId,
              );
              return { retryId: entry.retryId, success: true, data: result };
            } catch (error) {
              return {
                retryId: entry.retryId,
                success: false,
                error: error instanceof Error ? error.message : String(error),
              };
            }
          }),
        );
        results.push(...batchResults);

        if (start + BULK_RETRY_DLQ_BATCH_SIZE < dlqEntries.length) {
          await sleep(BULK_RETRY_DLQ_BATCH_DELAY_MS);
        }
      }

      return {
        message: `Bulk retry initiated for ${results.length} DLQ entries`,
        results,
      };
    } finally {
      await this.lockService.release(BULK_RETRY_DLQ_LOCK_KEY, lockToken);
    }
  }

  /**
   * Clear all completed retries older than a specified number of days
   */
  @Delete('cleanup/:days')
  @Roles(UserRole.ADMIN)
  cleanupRetries(@Param('days') days: string) {
    const daysNum = parseInt(days, 10);
    if (isNaN(daysNum) || daysNum < 1) {
      throw new Error('Days must be a positive number');
    }

    const cutoffDate = new Date();
    cutoffDate.setDate(cutoffDate.getDate() - daysNum);

    // This would need to be implemented in the service
    // For now, we'll return a message
    return {
      message: `Cleanup for retries older than ${daysNum} days`,
      // Implementation would be added here
    };
  }
}
