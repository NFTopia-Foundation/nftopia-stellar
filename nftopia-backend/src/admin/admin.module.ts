import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bull';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AdminController } from './admin.controller';
import { AdminAiFlagsController } from './admin-ai-flags.controller';
import { AdminAiModerationController } from './admin-ai-moderation.controller';
import { AdminService } from './admin.service';
import { User } from '../users/user.entity';
import { Collection } from '../modules/collection/entities/collection.entity';
import { ContentFlag } from '../modules/ai-agent/entities/content-flag.entity';
import { ContentFlagService } from '../modules/ai-agent/content-flag.service';
import { AI_MODERATION_QUEUE_NAME } from '../modules/ai-agent/listeners/ai-moderation.types';
import { AuditModule } from '../common/audit/audit.module';

@Module({
  imports: [
    TypeOrmModule.forFeature([User, Collection, ContentFlag]),
    BullModule.registerQueue({ name: AI_MODERATION_QUEUE_NAME }),
    AuditModule,
  ],
  controllers: [
    AdminController,
    AdminAiFlagsController,
    AdminAiModerationController,
  ],
  providers: [AdminService, ContentFlagService],
})
export class AdminModule {}
