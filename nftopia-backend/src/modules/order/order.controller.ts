import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  Query,
  Patch,
  UseGuards,
  UseInterceptors,
  Req,
} from '@nestjs/common';
import { OrderService } from './order.service';
import { CreateOrderDto } from './dto/create-order.dto';
import { OrderQueryDto } from './dto/order-query.dto';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { UserRole } from '../../common/enums/user-role.enum';
import { IdempotencyInterceptor } from '../../common/idempotency/idempotency.interceptor';
import type { Request as ExpressRequest } from 'express';

type AuthReq = ExpressRequest & {
  user?: { userId?: string; stellarAddress?: string };
};

@Controller('orders')
export class OrderController {
  constructor(private readonly orderService: OrderService) {}

  // Order creation records a match between two already-identified parties
  // (both buyerId and sellerId are required on the DTO) rather than acting
  // on behalf of a single authenticated caller, so it is out of scope for
  // the auth hardening in #808 and intentionally left unguarded here.
  // Idempotency-Key header support (#809): a retried request with the
  // same key and an identical body replays the stored response instead
  // of creating a second order.
  @UseInterceptors(IdempotencyInterceptor)
  @Post()
  async create(@Body() createOrderDto: CreateOrderDto) {
    return this.orderService.create(createOrderDto);
  }

  // Intentionally public: order data is marketplace orderbook information,
  // not sensitive to the viewer (#808).
  @Get()
  async findAll(@Query() query: OrderQueryDto) {
    return this.orderService.findAll(query);
  }

  // Intentionally public, see findAll() above (#808).
  @Get(':id')
  async findOne(@Param('id') id: string) {
    return this.orderService.findOne(id);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN)
  @Patch(':id/status')
  async updateStatus(@Param('id') id: string, @Body('status') status: string) {
    return this.orderService.updateStatus(id, status);
  }

  // See the Idempotency-Key comment on create() above (#809).
  @UseGuards(JwtAuthGuard)
  @UseInterceptors(IdempotencyInterceptor)
  @Post(':id/execute')
  async executeBundle(
    @Param('id') id: string,
    @Req() req: AuthReq,
    @Body('amount') amount?: string,
  ) {
    const buyerId = req.user?.userId as string;
    const buyerAddress = req.user?.stellarAddress;
    return this.orderService.executeBundle(id, buyerId, buyerAddress, amount);
  }

  @UseGuards(JwtAuthGuard)
  @Post(':id/cancel')
  async cancelBundle(@Param('id') id: string, @Req() req: AuthReq) {
    const sellerId = req.user?.userId as string;
    const sellerAddress = req.user?.stellarAddress;
    return this.orderService.cancelBundle(id, sellerId, sellerAddress);
  }

  // Intentionally public, see findAll() above (#808).
  @Get(':id/stats')
  async getStats(@Param('id') nftId: string) {
    return this.orderService.getStats(nftId);
  }
}
