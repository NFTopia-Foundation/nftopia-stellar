import { Controller, Get, UseGuards } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bull';
import type { Queue } from 'bull';
import { ContentFlagService } from '../modules/ai-agent/content-flag.service';
import { AI_MODERATION_QUEUE_NAME } from '../modules/ai-agent/listeners/ai-moderation.types';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { UserRole } from '../common/enums/user-role.enum';

export interface ModerationSummaryResponse {
  pendingFlags: number;
  queueWaiting: number;
  queueFailed: number;
}

/**
 * Lightweight admin endpoint for the header backlog alert banner (#771).
 * Reads only scalar counts from PostgreSQL and Bull/Redis in parallel.
 *
 * Time Complexity: O(log n + k) indexed SQL count + O(1) Redis queue counts
 * Space Complexity: O(1)
 */
@Controller('admin/ai/moderation')
@UseGuards(JwtAuthGuard, RolesGuard)
export class AdminAiModerationController {
  constructor(
    private readonly contentFlagService: ContentFlagService,
    @InjectQueue(AI_MODERATION_QUEUE_NAME)
    private readonly moderationQueue: Queue,
  ) {}

  @Get('summary')
  @Roles(UserRole.ADMIN, UserRole.MODERATOR)
  async getSummary(): Promise<ModerationSummaryResponse> {
    const [pendingFlags, jobCounts] = await Promise.all([
      this.contentFlagService.countPendingFlags(),
      this.moderationQueue.getJobCounts(),
    ]);

    return {
      pendingFlags,
      queueWaiting: jobCounts.waiting ?? 0,
      queueFailed: jobCounts.failed ?? 0,
    };
  }
}
