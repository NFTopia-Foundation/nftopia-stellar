import { Module, forwardRef } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Order } from './entities/order.entity';
import { OrderController } from './order.controller';
import { OrderService } from './order.service';
import { AuctionModule } from '../auction/auction.module';
import { StellarModule } from '../stellar/stellar.module';
import { IdempotencyInterceptor } from '../../common/idempotency/idempotency.interceptor';
import { IdempotencyStoreService } from '../../common/idempotency/idempotency-store.service';
import { DistributedLockService } from '../../common/locks/distributed-lock.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([Order]),
    forwardRef(() => AuctionModule),
    StellarModule,
  ],
  controllers: [OrderController],
  providers: [
    OrderService,
    IdempotencyInterceptor,
    IdempotencyStoreService,
    DistributedLockService,
  ],
  exports: [OrderService],
})
export class OrderModule {}
