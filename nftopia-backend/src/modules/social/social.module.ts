import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { SocialService } from './social.service';
import { SocialController } from './social.controller';
import { Follow } from './entities/follow.entity';
import { Activity } from './entities/activity.entity';
import { User } from '../../users/user.entity';
import { socialFollowRateLimiterProvider } from '../../common/guards/social-follow-rate-limiter.provider';
import { SocialFollowRateLimitGuard } from '../../common/guards/social-follow-rate-limit.guard';

@Module({
  imports: [TypeOrmModule.forFeature([Follow, Activity, User])],
  providers: [
    SocialService,
    socialFollowRateLimiterProvider,
    SocialFollowRateLimitGuard,
  ],
  controllers: [SocialController],
  exports: [SocialService],
})
export class SocialModule {}
