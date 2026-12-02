import { Module } from '@nestjs/common';
import { PrismaService } from './infrastructure/database/prisma.service';
import { SessionStateService } from './infrastructure/redis/session-state.service';
import { HealthController } from './infrastructure/health/health.controller';
import { PlatformUiRenderer } from './modules/ui-renderer/platform-ui.renderer';
import { MultiPlatformHub } from './modules/adapters/multi-platform.hub';
import { WeatherService } from './modules/weather/weather.service';
import { AiService } from './modules/ai/ai.service';
import { KazerunCoreService } from './modules/reports/kazerun-core.service';

@Module({
  controllers: [HealthController],
  providers: [
    PrismaService,
    SessionStateService,
    PlatformUiRenderer,
    MultiPlatformHub,
    WeatherService,
    AiService,
    KazerunCoreService,
  ],
})
export class AppModule {}