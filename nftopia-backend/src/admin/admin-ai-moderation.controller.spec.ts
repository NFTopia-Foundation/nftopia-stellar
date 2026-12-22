import { Reflector } from '@nestjs/core';
import { AdminAiModerationController } from './admin-ai-moderation.controller';
import { ROLES_KEY } from '../common/decorators/roles.decorator';
import { UserRole } from '../common/enums/user-role.enum';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';

describe('AdminAiModerationController', () => {
  let controller: AdminAiModerationController;

  const contentFlagService = {
    countPendingFlags: jest.fn(),
  };

  const moderationQueue = {
    getJobCounts: jest.fn(),
  };

  beforeEach(() => {
    jest.clearAllMocks();
    controller = new AdminAiModerationController(
      contentFlagService as never,
      moderationQueue as never,
    );
  });

  it('guards the controller with JwtAuthGuard and RolesGuard', () => {
    const reflector = new Reflector();
    const guards = reflector.get<unknown[]>(
      '__guards__',
      AdminAiModerationController,
    );
    expect(guards).toEqual([JwtAuthGuard, RolesGuard]);
  });

  it('restricts getSummary to ADMIN and MODERATOR roles', () => {
    const reflector = new Reflector();
    const roles = reflector.get<UserRole[]>(
      ROLES_KEY,
      AdminAiModerationController.prototype.getSummary,
    );
    expect(roles).toEqual([UserRole.ADMIN, UserRole.MODERATOR]);
  });

  it('returns pending flag count and waiting/failed queue counts', async () => {
    contentFlagService.countPendingFlags.mockResolvedValue(14);
    moderationQueue.getJobCounts.mockResolvedValue({
      waiting: 25,
      active: 2,
      completed: 100,
      failed: 3,
      delayed: 1,
    });

    const result = await controller.getSummary();

    expect(contentFlagService.countPendingFlags).toHaveBeenCalledTimes(1);
    expect(moderationQueue.getJobCounts).toHaveBeenCalledTimes(1);
    expect(result).toEqual({
      pendingFlags: 14,
      queueWaiting: 25,
      queueFailed: 3,
    });
  });

  it('defaults missing waiting/failed job counts to 0', async () => {
    contentFlagService.countPendingFlags.mockResolvedValue(0);
    moderationQueue.getJobCounts.mockResolvedValue({});

    const result = await controller.getSummary();

    expect(result).toEqual({
      pendingFlags: 0,
      queueWaiting: 0,
      queueFailed: 0,
    });
  });

  it('propagates errors from the queue or flag service', async () => {
    contentFlagService.countPendingFlags.mockResolvedValue(5);
    moderationQueue.getJobCounts.mockRejectedValue(new Error('redis down'));

    await expect(controller.getSummary()).rejects.toThrow('redis down');
  });
});
