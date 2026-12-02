import 'dotenv/config';
import * as dns from 'dns';
import { NestFactory } from '@nestjs/core';

dns.setDefaultResultOrder('ipv4first');
import { AppModule } from './app.module';
import { Logger } from '@nestjs/common';

async function bootstrap() {
  const logger = new Logger('Bootstrap');
  const app = await NestFactory.create(AppModule);
  app.enableShutdownHooks(['SIGINT', 'SIGTERM']);

  const port = process.env.PORT || 3050;
  await app.listen(port);
  logger.log(`🚀 ابرسامانه هوشمند «کازرون‌خبر» (نسخه v8.0 Clean — تلگرام + بله + هوش مصنوعی + آرنای مسابقات غیرتکراری + رادار مطالبات) روی پورت ${port} فعال شد.`);
}
bootstrap();