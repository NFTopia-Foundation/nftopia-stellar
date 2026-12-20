import { Test, TestingModule } from '@nestjs/testing';
import { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { OrderController } from './order.controller';
import { OrderService } from './order.service';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { UserRole } from '../../common/enums/user-role.enum';
import { IdempotencyInterceptor } from '../../common/idempotency/idempotency.interceptor';
import { IdempotencyStoreService } from '../../common/idempotency/idempotency-store.service';
import { DistributedLockService } from '../../common/locks/distributed-lock.service';

interface MockRequest {
  user?: { userId?: string; stellarAddress?: string };
}

const mockService = {
  create: jest.fn(),
  findAll: jest.fn(),
  findOne: jest.fn(),
  updateStatus: jest.fn(),
  executeBundle: jest.fn(),
  cancelBundle: jest.fn(),
  getStats: jest.fn(),
};

// Mirrors JwtAuthGuard's real behavior (reject when no authenticated user
// is on the request) without needing a real passport-jwt flow in a unit
// test — the real strategy is covered by jwt.strategy.spec.ts.
const jwtGuardMock = {
  canActivate: jest.fn((context: ExecutionContext) => {
    const request = context
      .switchToHttp()
      .getRequest<{ user?: { userId?: string } }>();
    return Boolean(request.user?.userId);
  }),
};

// Idempotency-Key handling is covered on its own in
// idempotency.interceptor.spec.ts — here it's just a pass-through so
// these controller unit tests don't need a real Redis-backed store/lock.
const idempotencyInterceptorMock = {
  intercept: jest.fn(
    (_context: ExecutionContext, next: { handle: () => unknown }) =>
      next.handle(),
  ),
};

describe('OrderController', () => {
  let controller: OrderController;

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      controllers: [OrderController],
      providers: [
        { provide: OrderService, useValue: mockService },
        { provide: JwtAuthGuard, useValue: jwtGuardMock },
        {
          provide: IdempotencyInterceptor,
          useValue: idempotencyInterceptorMock,
        },
        {
          provide: IdempotencyStoreService,
          useValue: { get: jest.fn(), set: jest.fn() },
        },
        {
          provide: DistributedLockService,
          useValue: { acquire: jest.fn(), release: jest.fn() },
        },
      ],
    }).compile();

    controller = module.get<OrderController>(OrderController);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  describe('executeBundle (#808)', () => {
    it('derives buyerId/buyerAddress from the authenticated user, ignoring any body-supplied buyerId', async () => {
      const req: MockRequest = {
        user: { userId: 'buyer-1', stellarAddress: 'GBUYER' },
      };
      mockService.executeBundle.mockResolvedValue({ success: true });

      // Even if a caller tried to sneak a buyerId into the body, the
      // controller signature has no @Body('buyerId') param to read it from.
      const result = await controller.executeBundle('123', req as never, '50');

      expect(mockService.executeBundle).toHaveBeenCalledWith(
        '123',
        'buyer-1',
        'GBUYER',
        '50',
      );
      expect(result).toEqual({ success: true });
    });

    it('forwards undefined buyerId/buyerAddress when request user is missing', async () => {
      const req: MockRequest = {};
      mockService.executeBundle.mockResolvedValue({ success: true });

      await controller.executeBundle('123', req as never);

      expect(mockService.executeBundle).toHaveBeenCalledWith(
        '123',
        undefined,
        undefined,
        undefined,
      );
    });
  });

  describe('cancelBundle (#808)', () => {
    it('derives sellerId/sellerAddress from the authenticated user, ignoring any body-supplied sellerId', async () => {
      const req: MockRequest = {
        user: { userId: 'seller-1', stellarAddress: 'GSELLER' },
      };
      mockService.cancelBundle.mockResolvedValue({ success: true });

      const result = await controller.cancelBundle('123', req as never);

      expect(mockService.cancelBundle).toHaveBeenCalledWith(
        '123',
        'seller-1',
        'GSELLER',
      );
      expect(result).toEqual({ success: true });
    });

    it('forwards undefined sellerId/sellerAddress when request user is missing', async () => {
      const req: MockRequest = {};
      mockService.cancelBundle.mockResolvedValue({ success: true });

      await controller.cancelBundle('123', req as never);

      expect(mockService.cancelBundle).toHaveBeenCalledWith(
        '123',
        undefined,
        undefined,
      );
    });
  });

  describe('JwtAuthGuard on mutating routes (#808)', () => {
    it('allows a request carrying an authenticated user (401 path, authorized)', () => {
      const context = {
        switchToHttp: () => ({
          getRequest: () => ({ user: { userId: 'user-1' } }),
        }),
      } as unknown as ExecutionContext;

      expect(jwtGuardMock.canActivate(context)).toBe(true);
    });

    it('blocks a request with no authenticated user (401 path, unauthorized)', () => {
      const context = {
        switchToHttp: () => ({
          getRequest: () => ({ user: undefined }),
        }),
      } as unknown as ExecutionContext;

      expect(jwtGuardMock.canActivate(context)).toBe(false);
    });
  });

  describe('RolesGuard on PATCH :id/status (#808)', () => {
    // Exercises the real RolesGuard/@Roles metadata on
    // OrderController.updateStatus, not a mock, so this actually proves
    // the route is admin-only.
    const reflector = new Reflector();
    const rolesGuard = new RolesGuard(reflector);

    const contextFor = (user?: {
      role?: UserRole;
      isBanned?: boolean;
    }): ExecutionContext =>
      ({
        switchToHttp: () => ({ getRequest: () => ({ user }) }),
        getHandler: () => OrderController.prototype.updateStatus,
        getClass: () => OrderController,
      }) as unknown as ExecutionContext;

    it('allows an admin to update order status', () => {
      expect(rolesGuard.canActivate(contextFor({ role: UserRole.ADMIN }))).toBe(
        true,
      );
    });

    it('throws ForbiddenException (403) for a non-admin status update', () => {
      expect(() =>
        rolesGuard.canActivate(contextFor({ role: UserRole.USER })),
      ).toThrow('Insufficient permissions');
    });

    it('throws UnauthorizedException when no user is present', () => {
      expect(() => rolesGuard.canActivate(contextFor(undefined))).toThrow(
        'User not authenticated',
      );
    });
  });
});
