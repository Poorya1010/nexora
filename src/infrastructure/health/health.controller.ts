import { Controller, Get } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { SessionStateService } from '../redis/session-state.service';

@Controller()
export class HealthController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly session: SessionStateService,
  ) {}

  @Get('/health')
  health() {
    return { status: 'ok', version: '6.0.0-ultimate-enterprise', timestamp: new Date().toISOString() };
  }

  @Get('/ready')
  async ready() {
    await this.prisma.$queryRaw`SELECT 1`;
    const pong = await this.session.redis.ping();
    return { status: 'ready', postgres: 'up', redis: pong === 'PONG' ? 'up' : 'down' };
  }
}