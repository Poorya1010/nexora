import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import { PrismaService } from '../../infrastructure/database/prisma.service';
import { SessionStateService, MediaItem } from '../../infrastructure/redis/session-state.service';
import { PlatformUiRenderer } from '../ui-renderer/platform-ui.renderer';
import { MultiPlatformHub } from '../adapters/multi-platform.hub';
import { WeatherService } from '../weather/weather.service';
import { AiService } from '../ai/ai.service';
import {
  generateTrackingCode,
  evaluateCitizenLevel,
  formatSlaCountdown,
  getCurrentShamsiDate,
  toPersianDigits,
  toEnglishDigits,
  rebrandChannelPost,
} from '../../common/utils/tracking-code.util';
import {
  KAZERUN_NEIGHBORHOODS,
  KAZERUN_ORGANIZATIONS,
  REPORTER_SPECIALTIES,
  JOURNALISM_SKILL_TEST_QUESTIONS,
  DEFAULT_OPEN_PROJECTS,
  SHAMSI_MONTH_NAMES,
  SHAMSI_MONTH_DAYS,
  SHAMSI_MONTH_EMOJIS,
  KAZERUN_SLOGAN,
} from '../../common/constants/kazerun-glossary.constant';
import {
  Platform,
  ReportStatus,
  UrgencyLevel,
  UserRole,
  ReporterSpecialty,
  ReporterApplicationStatus,
} from '@prisma/client';

const DEFAULT_CALENDAR_SOURCE = 'تقویم تاریخ و فرهنگ کازرون';

@Injectable()
export class KazerunCoreService implements OnModuleInit {
  private readonly logger = new Logger(KazerunCoreService.name);
  private baleOffset = 0;
  private telegramOffset = 0;
  private crisisMode = false;
  private lastMorningDigestDate = '';
  private isBroadcastingMorning = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly sessionService: SessionStateService,
    private readonly ui: PlatformUiRenderer,
    private readonly hub: MultiPlatformHub,
    private readonly weatherService: WeatherService,
    private readonly aiService: AiService,
  ) {}

  async onModuleInit() {
    await this.ensureCalendarSeeded();
    await this.ensureOpenProjectsSeeded();

    if (this.hub.baleToken && !this.hub.baleToken.includes('YOUR_')) {
      this.startBalePolling();
    }
    if (this.hub.telegramToken && !this.hub.telegramToken.includes('YOUR_')) {
      this.startTelegramPolling();
    }
    this.startBackgroundSchedulers();
  }

  /**
   * ۱. تزریق و پاکسازی دیتابیس ۲,۳۱۳ واقعه‌ای تقویم شطرنجی کازرون
   */
  private async ensureCalendarSeeded() {
    try {
      // پاکسازی خودکار هرگونه نام شخصی قدیمی از رکوردهای قبلی دیتابیس
      await this.prisma.kazerunCalendarEvent.updateMany({
        where: { source: { contains: 'صنعتی' } },
        data: { source: DEFAULT_CALENDAR_SOURCE },
      }).catch(() => {});
      await this.prisma.kazerunCalendarEvent.updateMany({
        where: { source: { contains: 'صنعتی' } },
        data: { title: 'انتشار اولین ویرایش از تقویم جامع تاریخ کازرون' },
      }).catch(() => {});

      const seedSetting = await this.prisma.systemSetting.findUnique({
        where: { key: 'CALENDAR_V6_CLEAN_COMPLETE' },
      });
      const currentCount = await this.prisma.kazerunCalendarEvent.count();

      if (seedSetting && currentCount >= 2200) {
        this.logger.log(`📅 دیتابیس تقویم شطرنجی کازرون با ${currentCount} واقعه مستند آماده است.`);
        return;
      }

      const seedPath = path.join(process.cwd(), 'prisma', 'kazerun-events-seed.json');
      if (!fs.existsSync(seedPath)) return;

      const rawList = JSON.parse(fs.readFileSync(seedPath, 'utf8'));
      const recordsToInsert = rawList.map((item: any) => ({
        month: Number(item.m ?? 0),
        day: Number(item.d ?? 0),
        yearShamsi: item.y !== null && item.y !== undefined ? Number(item.y) : null,
        typeYear: String(item.ty || 'شمسی'),
        title: String(item.t || '').slice(0, 250),
        description: String(item.desc || item.t || ''),
        category: 'کازرون',
        source: DEFAULT_CALENDAR_SOURCE,
        isApproved: true,
      }));

      if (recordsToInsert.length > 0) {
        await this.prisma.kazerunCalendarEvent.deleteMany({});
        for (let i = 0; i < recordsToInsert.length; i += 500) {
          await this.prisma.kazerunCalendarEvent.createMany({
            data: recordsToInsert.slice(i, i + 500),
            skipDuplicates: true,
          });
        }
        const finalTotal = await this.prisma.kazerunCalendarEvent.count();
        await this.prisma.systemSetting.upsert({
          where: { key: 'CALENDAR_V6_CLEAN_COMPLETE' },
          update: { value: { loaded: true, count: finalTotal, updatedAt: new Date().toISOString() } },
          create: {
            key: 'CALENDAR_V6_CLEAN_COMPLETE',
            value: { loaded: true, count: finalTotal, updatedAt: new Date().toISOString() },
            description: 'تزریق کامل تقویم شطرنجی کازرون (نسخه v6.0)',
          },
        });
        this.logger.log(`✅ دیتابیس تقویم شطرنجی کازرون با ${finalTotal} واقعه مستند آماده شد.`);
      }
    } catch (err) {
      this.logger.warn(`خطا در بروزرسانی تقویم: ${(err as Error).message}`);
    }
  }

  /**
   * ۳. تزریق پروژه‌های باز اولیه تحریریه برای عکاسان، تدوین‌گران و خبرنگاران
   */
  private async ensureOpenProjectsSeeded() {
    try {
      const count = await this.prisma.editorialOpenProject.count();
      if (count > 0) return;
      for (const prj of DEFAULT_OPEN_PROJECTS) {
        await this.prisma.editorialOpenProject.upsert({
          where: { projectCode: prj.projectCode },
          update: {},
          create: {
            projectCode: prj.projectCode,
            title: prj.title,
            description: prj.description,
            roleNeeded: prj.roleNeeded,
            rewardPoints: prj.rewardPoints,
            status: 'OPEN',
          },
        });
      }
    } catch {}
  }

  /**
   * زمان‌بندهای هوشمند پس‌زمینه:
   * ۱. ارسال خودکار پیک صبحگاهی راس ساعت ۶:۰۰ صبح به وقت ایران
   * ۲. ارسال خودکار گزارش مانیتورینگ هر ۵ ساعت به گروه تحریریه بله و ایتا
   * ۳. پایش ضرب‌الاجل قانونی ۷ روزه ادارات (SLA Watchdog)
   */
  private startBackgroundSchedulers() {
    // بررسی هر ۶۰ ثانیه برای پیک ساعت ۶:۰۰ صبح
    setInterval(async () => {
      try {
        const tehranHour = Number(
          new Intl.DateTimeFormat('en-US', {
            timeZone: 'Asia/Tehran',
            hour: 'numeric',
            hour12: false,
          }).format(new Date()),
        );
        const shamsi = getCurrentShamsiDate();

        if (tehranHour === 6 && this.lastMorningDigestDate !== shamsi.numericSlash && !this.isBroadcastingMorning) {
          const dbCheck = await this.prisma.systemSetting.findUnique({
            where: { key: 'LAST_MORNING_DIGEST_SHAMSI' },
          });
          const lastSentInDb = (dbCheck?.value as any)?.date || '';

          if (lastSentInDb !== shamsi.numericSlash) {
            this.lastMorningDigestDate = shamsi.numericSlash;
            await this.prisma.systemSetting.upsert({
              where: { key: 'LAST_MORNING_DIGEST_SHAMSI' },
              update: { value: { date: shamsi.numericSlash, sentAt: new Date().toISOString() } },
              create: {
                key: 'LAST_MORNING_DIGEST_SHAMSI',
                value: { date: shamsi.numericSlash, sentAt: new Date().toISOString() },
                description: 'آخرین تاریخ ارسال پیک صبحگاهی ساعت ۶ صبح',
              },
            });
            await this.broadcastMorningDigestToAllUsers();
          } else {
            this.lastMorningDigestDate = shamsi.numericSlash;
          }
        }
      } catch {}
    }, 60 * 1000);

    // ارسال خودکار گزارش مانیتورینگ هر ۵ ساعت به گروه هیئت تحریریه بله، تلگرام و ایتا
    setInterval(async () => {
      try {
        await this.sendFiveHourMonitoringReport();
        await this.checkSlaDay4AndDay7Reminders();
      } catch (err) {
        this.logger.warn(`خطا در ارسال گزارش مانیتورینگ ۵ ساعته: ${(err as Error).message}`);
      }
    }, 5 * 60 * 60 * 1000);

    // اجرای صف انتشار زمان‌بندی‌شده (Scheduled Queue) هر ۳۰ دقیقه
    setInterval(async () => {
      try {
        const nextPost = await this.sessionService.popNextScheduledPost();
        if (nextPost && nextPost.text) {
          await this.hub.crossPostOfficialNews(nextPost.text);
        }
      } catch {}
    }, 30 * 60 * 1000);
  }

  /**
   * ساخت و ارسال گزارش تحلیلی مانیتورینگ (هر ۵ ساعت به صورت خودکار + قابل فراخوانی آنی توسط ادمین)
   */
  async sendFiveHourMonitoringReport(targetChatId?: string): Promise<void> {
    const shamsi = getCurrentShamsiDate();
    const totalUsers = await this.prisma.user.count({ where: { isActive: true } });
    const baleUsers = await this.prisma.user.count({ where: { platform: Platform.BALE, isActive: true } });
    const telegramUsers = await this.prisma.user.count({ where: { platform: Platform.TELEGRAM, isActive: true } });

    const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const newUsers24h = await this.prisma.user.count({ where: { createdAt: { gte: since24h } } });

    const totalReports = await this.prisma.citizenReport.count();
    const pendingReports = await this.prisma.citizenReport.count({ where: { status: ReportStatus.SUBMITTED } });
    const activeWallReports = await this.prisma.citizenReport.count({
      where: { status: { in: [ReportStatus.APPROVED_FOR_PUBLISH, ReportStatus.ASSIGNED_TO_REPORTER, ReportStatus.AWAITING_AUTHORITY] } },
    });
    const resolvedReports = await this.prisma.citizenReport.count({ where: { status: ReportStatus.RESOLVED } });
    const pendingReporterApps = await this.prisma.reporterApplication.count({ where: { status: ReporterApplicationStatus.PENDING } });


    const hits = await this.sessionService.getModuleHitsSummary();
    const moduleLabels: Record<string, string> = {
      calendar: '📅 تقویم شطرنجی کازرون',
      weather: '🌤 ایستگاه آب‌وهوا',
      report_submit: '📢 ثبت گزارش مردمی',
      reporter_hub: '🎖 بخش همکاری و خبرنگاری',
      open_projects: '📂 تالار پروژه‌های باز',
    };

    const sortedModules = Object.entries(moduleLabels)
      .map(([k, label]) => ({ label, count: hits[k] || 0 }))
      .sort((a, b) => b.count - a.count);

    const moduleRankText = sortedModules
      .map((m, idx) => `${toPersianDigits(idx + 1)}. ${m.label}: *${toPersianDigits(m.count)} بار*`)
      .join('\n');

    const reportText =
      `┏━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓\n` +
      `   📊 *گزارش مانیتورینگ ۵ ساعته «کازرون‌خبر»*\n` +
      `   🕒 *زمان گزارش:* ${this.ui.getPersianTime()}\n` +
      `┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛\n` +
      `👥 *آمار مخاطبان ربات:*\n` +
      `• کل کاربران فعال: *${toPersianDigits(totalUsers)} نفر* (🟢 بله: ${toPersianDigits(baleUsers)} | 🔵 تلگرام: ${toPersianDigits(telegramUsers)})\n` +
      `• ورودی‌های جدید ۲۴ ساعت اخیر: *+${toPersianDigits(newUsers24h)} نفر*\n` +
      `━━━━━━━━━━━━━━━━━━━━\n` +
      `🔥 *میزان استقبال از بخش‌های مختلف (پرطرفدارترین‌ها):*\n` +
      `${moduleRankText}\n` +
      `━━━━━━━━━━━━━━━━━━━━\n` +
      `📑 *وضعیت پرونده‌ها و تحریریه:*\n` +
      `• کل گزارش‌ها: *${toPersianDigits(totalReports)}* (🟡 در صف بررسی: *${toPersianDigits(pendingReports)}*)\n` +
      `• فعال در تالار: *${toPersianDigits(activeWallReports)}* | 🟢 حل‌شده: *${toPersianDigits(resolvedReports)}*\n` +
      `• متقاضیان جدید خبرنگاری/تدوین: *${toPersianDigits(pendingReporterApps)} نفر*`;

    const inlineKeyboard = {
      inline_keyboard: [
        [
          { text: '🔄 بروزرسانی لحظه‌ای آمار', callback_data: 'v35|ed_refresh_monitor|0' },
          { text: '📥 دریافت فایل اکسل (CSV) آمار', callback_data: 'v35|ed_export_csv|0' },
        ],
        [
          { text: '⚡ ۵ گزارش آخر صف بررسی', callback_data: 'v35|ed_quick_pending|0' },
          { text: '🏛 پیشخوان مدیریت تالار', callback_data: 'v35|ed_wall_console|0' },
        ],
        [
          { text: '🌅 ارسال فوری پیک صبحگاهی', callback_data: 'v35|ed_send_morning|0' },
          { text: '📖 راهنمای کامل دستورات (/help)', callback_data: 'v35|ed_show_help|0' },
        ],
      ],
    };

    const destBaleChat = targetChatId || this.hub.baleEditorialChatId;
    if (destBaleChat) {
      await this.hub.sendPlatformMessage(Platform.BALE, destBaleChat, {
        text: reportText,
        replyMarkup: inlineKeyboard,
      });
    }

    if (!targetChatId && this.hub.eitaaEditorialChatId) {
      await this.hub.sendEitaaMessage(this.hub.eitaaEditorialChatId, reportText.replace(/\*/g, ''));
    }
  }

  /**
   * ارسال فایل CSV آمار کامل برای ادمین‌های تحریریه
   */
  private async exportMonitoringCsvToEditorial(chatId: string) {
    const users = await this.prisma.user.findMany({
      orderBy: { reputationScore: 'desc' },
      take: 200,
    });
    const header = 'FullName,Platform,Neighborhood,Role,ReputationScore,CreatedAt\n';
    const rows = users
      .map(
        (u) =>
          `"${(u.fullName || '').replace(/"/g, '')}","${u.platform}","${u.neighborhood || 'کازرون'}","${u.role}",${u.reputationScore},"${u.createdAt.toISOString()}"`,
      )
      .join('\n');
    const csvBuffer = Buffer.from('\uFEFF' + header + rows, 'utf8');
    await this.hub.sendBufferDocumentToBale(
      chatId,
      csvBuffer,
      `KazerunKhabar_Analytics_${Date.now()}.csv`,
      `📊 فایل خروجی اکسل (CSV) آمار کاربران و امتیازات «کازرون‌خبر»`,
    );
  }

  /**
   * ارسال خودکار پیک صبحگاهی ساعت ۶:۰۰ صبح به همه مخاطبان بله و روبیکا
   */
  async broadcastMorningDigestToAllUsers(): Promise<{ sentCount: number; eventCount: number }> {
    if (this.isBroadcastingMorning) return { sentCount: 0, eventCount: 0 };
    this.isBroadcastingMorning = true;

    try {
      const shamsi = getCurrentShamsiDate();
      const weatherSnap = await this.weatherService.getKazerunWeather(true);
      const weatherDigest = this.weatherService.formatMorningWeatherDigest(weatherSnap);

      const todayEvents = await this.prisma.kazerunCalendarEvent.findMany({
        where: { month: shamsi.month, day: shamsi.day, isApproved: true },
        orderBy: { yearShamsi: 'asc' },
      });

      const MAX_PREVIEW_EVENTS = 7;
      let eventsSection = '';
      if (todayEvents.length > 0) {
        const preview = todayEvents.slice(0, MAX_PREVIEW_EVENTS);
        const lines = preview.map((e, idx) => {
          const yLabel = e.yearShamsi ? ` (سال ${toPersianDigits(e.yearShamsi)} ${e.typeYear || 'شمسی'})` : '';
          return `${toPersianDigits(idx + 1)}. 📌 *${e.title}*${yLabel}`;
        });
        eventsSection = lines.join('\n');
        if (todayEvents.length > MAX_PREVIEW_EVENTS) {
          eventsSection += `\n➕ *و ${toPersianDigits(todayEvents.length - MAX_PREVIEW_EVENTS)} واقعه دیگر در تقویم امروز ثبت شده است.*`;
        }
      } else {
        eventsSection = `برای مرور وقایع ماه ${shamsi.monthName} روی دکمه تقویم شطرنجی بزنید.`;
      }

      const digestText =
        `┏━━━━━━━━━━━━━━━━━━━━━━━━┓\n` +
        `   🌅 *صبح بخیر کازرون | پیک هوشمند ۶ صبح*\n` +
        `   🏛 *رسانه مردمی «کازرون‌خبر»*\n` +
        `┗━━━━━━━━━━━━━━━━━━━━━━━━┛\n` +
        `📅 *امروز:* *${shamsi.formatted}*\n` +
        `━━━━━━━━━━━━━━━━━━━━\n` +
        `${weatherDigest}\n` +
        `━━━━━━━━━━━━━━━━━━━━\n` +
        `📜 *در چنین روزی در تقویم تاریخ کازرون (${toPersianDigits(shamsi.day)} ${shamsi.monthName}):*\n` +
        `${eventsSection}`;

      const inlineRows = [
        [
          {
            text: `📅 مشاهده کامل وقایع امروز (${toPersianDigits(todayEvents.length)} مورد)`,
            callback_data: `v35|calendar_day|${shamsi.month}_${shamsi.day}_1`,
          },
        ],
        [
          { text: '🌤 جزئیات کامل آب‌وهوا', callback_data: 'v35|weather_hub|main' },
        ],
        [
          { text: '📢 ثبت گزارش یا مطالبه محله', callback_data: 'v35|start_report|init' },
          { text: '🏠 منوی اصلی', callback_data: 'v35|cancel|now' },
        ],
      ];

      if (this.hub.baleEditorialChatId) {
        await this.hub.sendPlatformMessage(
          Platform.BALE,
          this.hub.baleEditorialChatId,
          this.ui.buildPlatformPayload(Platform.BALE, digestText, inlineRows),
        );
      }

      const users = await this.prisma.user.findMany({
        where: {
          isActive: true,
          platform: { in: [Platform.BALE, Platform.TELEGRAM] },
        },
        select: { platform: true, platformUserId: true },
      });

      let sentCount = 0;
      for (const u of users) {
        if (!u.platformUserId || String(u.platformUserId) === String(this.hub.baleChannelId)) continue;
        const payload = this.ui.buildPlatformPayload(u.platform, digestText, inlineRows);
        const msgId = await this.hub.sendPlatformMessage(u.platform, u.platformUserId, payload);
        if (msgId) sentCount++;
        await new Promise((r) => setTimeout(r, 60));
      }

      return { sentCount, eventCount: todayEvents.length };
    } finally {
      this.isBroadcastingMorning = false;
    }
  }

  private async startBalePolling() {
    this.logger.log('🟢 آداپتور اختصاصی «بله» (نسخه v8.0 Clean) روشن شد.');
    while (true) {
      try {
        const res = await fetch(
          `https://tapi.bale.ai/bot${this.hub.baleToken}/getUpdates?offset=${this.baleOffset}&timeout=20`,
          { signal: AbortSignal.timeout(25000) },
        );
        const data: any = await res.json();
        if (data.ok && Array.isArray(data.result)) {
          for (const update of data.result) {
            this.baleOffset = update.update_id + 1;
            await this.handleBaleUpdate(update);
          }
        }
      } catch {
        await new Promise((r) => setTimeout(r, 3000));
      }
    }
  }

  private async startTelegramPolling() {
    this.logger.log('🔵 آداپتور اختصاصی «تلگرام» (نسخه v8.0 Clean — تمام امکانات بله + مسابقات جدید) روشن شد.');
    // حذف وب‌هوک احتمالی قبلی روی تلگرام تا getUpdates بدون تداخل کار کند
    try {
      await fetch(`https://api.telegram.org/bot${this.hub.telegramToken}/deleteWebhook`);
    } catch {}

    while (true) {
      try {
        const res = await fetch(
          `https://api.telegram.org/bot${this.hub.telegramToken}/getUpdates?offset=${this.telegramOffset}&timeout=20`,
          { signal: AbortSignal.timeout(25000) },
        );
        const data: any = await res.json();
        if (data.ok && Array.isArray(data.result)) {
          for (const update of data.result) {
            this.telegramOffset = update.update_id + 1;
            await this.handleTelegramUpdate(update);
          }
        }
      } catch {
        await new Promise((r) => setTimeout(r, 3000));
      }
    }
  }

  private async handleTelegramUpdate(update: any) {
    if (update.callback_query) {
      const cb = update.callback_query;
      const chatId = String(cb.message?.chat?.id || '');
      const messageId = String(cb.message?.message_id || '');
      const userId = String(cb.from?.id || '');
      const actorName = `${cb.from?.first_name || ''} ${cb.from?.last_name || ''}`.trim() || 'همشهری تلگرام';
      await this.processActionCallback(Platform.TELEGRAM, chatId, messageId, userId, actorName, cb.data || '', cb.id);
      return;
    }

    const msg = update.message || update.edited_message || update.channel_post;
    if (!msg || !msg.chat) return;
    const chatId = String(msg.chat.id);
    const chatType = msg.chat.type;

    if (chatType === 'channel' || (this.hub.telegramChannelId && chatId === String(this.hub.telegramChannelId))) {
      await this.indexChannelPostSilently(Platform.TELEGRAM, msg);
      return;
    }

    if (
      (this.hub.telegramEditorialChatId && chatId === String(this.hub.telegramEditorialChatId)) ||
      chatType === 'group' ||
      chatType === 'supergroup'
    ) {
      await this.handleEditorialGroupMessages(Platform.TELEGRAM, msg);
      return;
    }

    const userId = String(msg.from?.id || chatId);
    const fullName = `${msg.from?.first_name || ''} ${msg.from?.last_name || ''}`.trim() || 'شهروند کازرونی';
    const username = msg.from?.username || null;
    const text = (msg.text || msg.caption || '').trim();
    const media = this.extractMedia(Platform.TELEGRAM, msg);

    await this.processCitizenMessage(Platform.TELEGRAM, chatId, userId, fullName, username, text, media ? [media] : []);
  }

  private async handleBaleUpdate(update: any) {
    if (update.callback_query) {
      const cb = update.callback_query;
      const chatId = String(cb.message?.chat?.id || '');
      const messageId = String(cb.message?.message_id || '');
      const userId = String(cb.from?.id || '');
      const actorName = `${cb.from?.first_name || ''} ${cb.from?.last_name || ''}`.trim() || 'کاربر کازرون‌خبر';
      await this.processActionCallback(Platform.BALE, chatId, messageId, userId, actorName, cb.data || '', cb.id);
      return;
    }

    const msg = update.message || update.edited_message || update.channel_post;
    if (!msg || !msg.chat) return;
    const chatId = String(msg.chat.id);
    const chatType = msg.chat.type;

    if (chatType === 'channel' || chatId === String(this.hub.baleChannelId)) {
      await this.indexChannelPostSilently(Platform.BALE, msg);
      return;
    }

    if (
      chatId === String(this.hub.baleEditorialChatId) ||
      chatType === 'group' ||
      chatType === 'supergroup'
    ) {
      await this.handleEditorialGroupMessages(Platform.BALE, msg);
      return;
    }

    const userId = String(msg.from?.id || chatId);
    const fullName = `${msg.from?.first_name || ''} ${msg.from?.last_name || ''}`.trim() || 'شهروند کازرونی';
    const username = msg.from?.username || null;
    const text = (msg.text || msg.caption || '').trim();
    const media = this.extractMedia(Platform.BALE, msg);

    await this.processCitizenMessage(Platform.BALE, chatId, userId, fullName, username, text, media ? [media] : []);
  }

  private async indexChannelPostSilently(platform: Platform, msg: any) {
    try {
      const content = (msg.text || msg.caption || '').trim();
      if (!content) return;
      const messageId = String(msg.message_id);
      const hashtags = (content.match(/#[\w\u0600-\u06FF]+/g) || []).map((h: string) => h.slice(1));

      await this.prisma.channelArchivePost.upsert({
        where: { platform_messageId: { platform, messageId } },
        update: { content, hashtags },
        create: {
          platform,
          messageId,
          postUrl: `https://ble.ir/kazerun_khabar/${messageId}`,
          title: content.split('\n')[0].slice(0, 120),
          content,
          hashtags,
          publishedAt: msg.date ? new Date(msg.date * 1000) : new Date(),
        },
      });
    } catch {}
  }

  private extractMedia(platform: Platform, msg: any): MediaItem | null {
    if (Array.isArray(msg.photo) && msg.photo.length > 0) {
      const best = msg.photo[msg.photo.length - 1];
      return { type: 'IMAGE', fileId: best.file_id, sourcePlatform: platform, fileSize: best.file_size };
    }
    if (msg.video) {
      return {
        type: 'VIDEO',
        fileId: msg.video.file_id,
        sourcePlatform: platform,
        mimeType: msg.video.mime_type,
        fileSize: msg.video.file_size,
      };
    }
    if (msg.voice || msg.audio) {
      const v = msg.voice || msg.audio;
      return {
        type: 'VOICE',
        fileId: v.file_id,
        sourcePlatform: platform,
        mimeType: v.mime_type,
        fileSize: v.file_size,
      };
    }
    if (msg.document) {
      return {
        type: 'DOCUMENT',
        fileId: msg.document.file_id,
        sourcePlatform: platform,
        mimeType: msg.document.mime_type,
        fileSize: msg.document.file_size,
      };
    }
    return null;
  }

  private async getCitizenOfMonthName(): Promise<string | undefined> {
    try {
      const top = await this.prisma.user.findFirst({
        where: { isActive: true, reputationScore: { gt: 0 } },
        orderBy: [{ reputationScore: 'desc' }, { quizScore: 'desc' }],
        select: { fullName: true },
      });
      return top?.fullName || undefined;
    } catch {
      return undefined;
    }
  }

  private async processCitizenMessage(
    platform: Platform,
    chatId: string,
    userId: string,
    fullName: string,
    username: string | null,
    text: string,
    mediaItems: MediaItem[],
  ) {
    if (await this.sessionService.isUserBanned(userId)) {
      return;
    }

    const rl = await this.sessionService.checkRateLimit(platform, userId, 12, 5);
    if (!rl.allowed) {
      await this.hub.sendPlatformMessage(platform, chatId, {
        text: `⏳ همشهری گرامی؛ لطفاً کمی آهسته‌تر پیام ارسال کنید (چند ثانیه دیگر مجدداً تلاش نمایید).`,
      });
      return;
    }

    const user = await this.prisma.user.upsert({
      where: { platform_platformUserId: { platform, platformUserId: userId } },
      update: { fullName: fullName || undefined, username: username || undefined },
      create: { platform, platformUserId: userId, fullName, username },
    });

    // بررسی لینک دعوت اختصاصی (Referral) در دستور /start ref_XXXX
    if (text.startsWith('/start ref_')) {
      const refCode = text.replace('/start ref_', '').trim();
      if (refCode && refCode !== user.id && refCode.length >= 32) {
        const inviter = await this.prisma.user.findFirst({
          where: { id: refCode },
        }).catch(() => null);
        if (inviter && inviter.id !== user.id) {
          await this.prisma.user.update({
            where: { id: inviter.id },
            data: { reputationScore: { increment: 20 }, quizScore: { increment: 20 } },
          }).catch(() => {});
          if (inviter.platformUserId) {
            await this.hub.sendPlatformMessage(inviter.platform, inviter.platformUserId, {
              text: `🎉 *پاداش دعوت همشهری!* کاربر «${fullName}» با لینک دعوت اختصاصی شما وارد «کازرون‌خبر» شد و *+۲۰ امتیاز طلایی* به حساب شما اضافه گردید!`,
            });
          }
        }
      }
    }

    if (
      text === '/start' ||
      text.startsWith('/start ') ||
      text === '/cancel' ||
      text === 'منوی اصلی' ||
      text === '🏠 منوی اصلی' ||
      text === 'انصراف'
    ) {
      await this.sessionService.clearSession(platform, userId);
      const topCitizen = await this.getCitizenOfMonthName();
      await this.hub.sendPlatformMessage(
        platform,
        chatId,
        this.ui.renderWelcomeMenu(platform, user, this.crisisMode, topCitizen),
      );
      return;
    }

    const session = await this.sessionService.getSession(platform, userId);

    if (session.step === 'AWAITING_TRACKING_CODE') {
      await this.handleTrackingLookup(platform, chatId, userId, text);
      return;
    }

    if (session.step === 'AWAITING_WALL_SEARCH_QUERY') {
      await this.sessionService.clearSession(platform, userId);
      await this.showCommunityWall(platform, chatId, 'search', text);
      return;
    }

    if (session.step === 'AWAITING_CALENDAR_SEARCH_QUERY' && text) {
      await this.sessionService.clearSession(platform, userId);
      await this.searchCalendarEvents(platform, chatId, text);
      return;
    }

    if (session.step === 'AWAITING_CALENDAR_CITIZEN_SUBMIT' && text) {
      await this.sessionService.clearSession(platform, userId);
      await this.handleCitizenCalendarSubmission(platform, chatId, user, text);
      return;
    }

    if (session.step === 'AWAITING_PROFILE_BIO' && text) {
      await this.prisma.user.update({
        where: { id: user.id },
        data: { bio: text.slice(0, 250) },
      });
      await this.sessionService.clearSession(platform, userId);
      await this.hub.sendPlatformMessage(platform, chatId, {
        text: '✅ معرفی کوتاه و حوزه دغدغه شما در پروفایل شهروندی ثبت گردید.',
      });
      await this.showCitizenProfile(platform, chatId, userId);
      return;
    }

    if (session.step === 'AWAITING_MEDIA_FEEDBACK' && text) {
      await this.sessionService.clearSession(platform, userId);
      await this.prisma.user.update({
        where: { id: user.id },
        data: { reputationScore: { increment: 5 } },
      }).catch(() => {});

      const fbCard =
        `📮 *صندوق انتقادات و پیشنهادات مستقیم از عملکرد «کازرون‌خبر»*
` +
        `👤 فرستنده: ${user.fullName} (${platform} — ${user.neighborhood || 'کازرون'})
` +
        `━━━━━━━━━━━━━━━━━━━━
` +
        `📝 متن دیدگاه:
«${text}»`;

      if (this.hub.baleEditorialChatId) {
        await this.hub.sendPlatformMessage(Platform.BALE, this.hub.baleEditorialChatId, { text: fbCard });
      }
      if (this.hub.telegramEditorialChatId) {
        await this.hub.sendPlatformMessage(Platform.TELEGRAM, this.hub.telegramEditorialChatId, { text: fbCard });
      }
      await this.hub.sendPlatformMessage(
        platform,
        chatId,
        this.ui.buildPlatformPayload(
          platform,
          `🌺 *سپاس از نقد دلسوزانه و همراهی شما با «کازرون‌خبر»!*
دیدگاه شما مستقیماً در صندوق رشد کیفی رسانه ثبت شد و *+۵ امتیاز شهروندی* به پروفایل شما افزوده گردید.`,
          [[{ text: '🏠 بازگشت به منوی اصلی', callback_data: 'v35|cancel|now' }]],
        ),
      );
      return;
    }

    if (session.step === 'AWAITING_CHIEF_EDITOR_MESSAGE') {
      await this.sessionService.clearSession(platform, userId);
      if (this.hub.baleEditorialChatId) {
        await this.hub.sendPlatformMessage(Platform.BALE, this.hub.baleEditorialChatId, {
          text:
            `✉️ *پیام مستقیم مخاطب به سردبیر کازرون‌خبر*\n` +
            `👤 فرستنده: ${user.fullName} (${platform})\n` +
            `━━━━━━━━━━━━━━━━━━━━\n` +
            `${text || '[فایل پیوست]'}`,
        });
        for (const m of mediaItems) {
          await this.hub.sendMediaToBale(
            this.hub.baleEditorialChatId,
            m,
            `📎 پیوست پیام به سردبیر (${user.fullName})`,
          );
        }
      }
      await this.hub.sendPlatformMessage(platform, chatId, {
        text: '✅ پیام شما مستقیماً به میز سردبیر «کازرون‌خبر» تحویل داده شد.',
      });
      return;
    }

    if (session.step === 'AWAITING_SIMPLE_REPORTER_APPLY') {
      if (!text && mediaItems.length === 0) {
        await this.hub.sendPlatformMessage(platform, chatId, {
          text: '✍️ لطفاً نام و نام خانوادگی، محله/روستا، شماره تماس، مهارت‌ها و در صورت تمایل نمونه‌کار خود را ارسال نمایید:',
        });
        return;
      }
      await this.submitReporterApplicationWithSpecialty(platform, chatId, user, session, text, mediaItems);
      return;
    }

    if (session.step === 'AWAITING_EXPRESS_REPORT_CONTENT') {
      for (const m of mediaItems) {
        session.reportDraft.attachments.push(m);
      }
      if (text) {
        session.reportDraft.rawText = session.reportDraft.rawText
          ? `${session.reportDraft.rawText}\n${text}`
          : text;
      }
      await this.sessionService.saveSession(platform, userId, session);
      await this.hub.sendPlatformMessage(
        platform,
        chatId,
        this.ui.buildPlatformPayload(
          platform,
          `⚡ *میز ارسال مستقیم خبر همکار افتخاری*\n` +
            `📝 متن خبر: ${session.reportDraft.rawText ? 'ثبت شد ✔️' : 'در انتظار متن'}\n` +
            `📎 مستندات پیوست: *${toPersianDigits(session.reportDraft.attachments.length)} فایل*\n\n` +
            `می‌توانید عکس یا ویدیوی دیگری اضافه کنید یا دکمه ارسال فوری به تحریریه را بزنید:`,
          [
            [{ text: '🚀 ارسال فوری خبر به میز تحریریه', callback_data: 'v35|submit_final|profile' }],
            [{ text: '❌ انصراف', callback_data: 'v35|cancel|now' }],
          ],
        ),
      );
      return;
    }

    if (session.step === 'AWAITING_NEIGHBORHOOD' && text) {
      const cleanedHood = text.replace('📍', '').trim();
      session.reportDraft.neighborhood = cleanedHood;
      session.step = 'AWAITING_ORG_SELECTION';
      await this.sessionService.saveSession(platform, userId, session);
      await this.hub.sendPlatformMessage(platform, chatId, this.ui.renderOrganizationPrompt(platform, cleanedHood));
      return;
    }

    if (session.step === 'AWAITING_CONTENT_AND_MEDIA') {
      for (const m of mediaItems) {
        session.reportDraft.attachments.push(m);
      }
      if (text) {
        session.reportDraft.rawText = session.reportDraft.rawText
          ? `${session.reportDraft.rawText}\n${text}`
          : text;
      }

      if (!session.reportDraft.rawText && session.reportDraft.attachments.length === 0) {
        await this.hub.sendPlatformMessage(platform, chatId, {
          text: '⚠️ لطفاً شرح موضوع را تایپ کنید، یا عکس، ویدیو یا ویس ارسال نمایید:',
        });
        return;
      }

      await this.sessionService.saveSession(platform, userId, session);
      await this.hub.sendPlatformMessage(
        platform,
        chatId,
        this.ui.renderDraftReadyCard(
          platform,
          Boolean(session.reportDraft.rawText),
          session.reportDraft.attachments.length,
        ),
      );
      return;
    }

    const topCitizen = await this.getCitizenOfMonthName();
    await this.hub.sendPlatformMessage(
      platform,
      chatId,
      this.ui.renderWelcomeMenu(platform, user, this.crisisMode, topCitizen),
    );
  }

  private async submitReporterApplicationWithSpecialty(
    platform: Platform,
    chatId: string,
    user: any,
    session: any,
    text: string,
    mediaItems: MediaItem[],
  ) {
    const applicationCode = generateTrackingCode('REP');
    const chosenSpec = session.reporterDraft?.specialty || ReporterSpecialty.INVESTIGATIVE_WRITING;

    const app = await this.prisma.reporterApplication.create({
      data: {
        applicationCode,
        userId: user.id,
        fullName: user.fullName || 'همشهری متقاضی همکاری',
        phoneNumber: 'در متن معرفی',
        neighborhood: user.neighborhood || 'کازرون',
        specialty: chosenSpec,
        resumeText: text || 'فایل نمونه‌کار پیوست شده است',
        sampleMediaIds: mediaItems as any,
        status: ReporterApplicationStatus.PENDING,
      },
    });

    await this.sessionService.clearSession(platform, user.platformUserId);

    await this.hub.sendPlatformMessage(
      platform,
      chatId,
      this.ui.buildPlatformPayload(
        platform,
        `🌺 *سپاس از همراهی و اعلام آمادگی شما همشهری گرامی!*\n` +
          `━━━━━━━━━━━━━━━━━━━━\n` +
          `🆔 *کد پرونده همکاری:* \`${applicationCode}\`\n` +
          `مشخصات و نمونه‌کار شما در اختیار هیئت تحریریه «کازرون‌خبر» قرار گرفت.\n\n` +
          `💡 در صورت تمایل می‌توانید هم‌اکنون در *«📝 آزمون آنلاین ۵ سوالی مهارت خبری»* شرکت کنید یا *«📂 پروژه‌های باز تحریریه»* را ببینید:`,
        [
          [{ text: '📝 شرکت در آزمون آنلاین مهارت خبری (۵ سوال)', callback_data: 'v35|rep_quiz|start' }],
          [{ text: '📂 مشاهده تالار پروژه‌های باز تحریریه', callback_data: 'v35|open_projects|list' }],
          [{ text: '🏠 بازگشت به منوی اصلی', callback_data: 'v35|cancel|now' }],
        ],
      ),
    );

    if (this.hub.baleEditorialChatId) {
      const rendered = this.ui.renderReporterApplicationCard(app, user, '🟡 متقاضی جدید همکاری و تولید محتوا');
      await this.hub.sendPlatformMessage(Platform.BALE, this.hub.baleEditorialChatId, {
        text: rendered.text,
        replyMarkup: rendered.keyboard,
      });

      for (let i = 0; i < mediaItems.length; i++) {
        await this.hub.sendMediaToBale(
          this.hub.baleEditorialChatId,
          mediaItems[i],
          `📎 نمونه‌کار متقاضی همکاری (${user.fullName} - ${applicationCode})`,
        );
      }
    }

    if (this.hub.eitaaEditorialChatId) {
      const rendered = this.ui.renderReporterApplicationCard(app, user, '🟡 متقاضی جدید همکاری');
      await this.hub.sendEitaaMessage(this.hub.eitaaEditorialChatId, rendered.text);
    }
  }

  private async processActionCallback(
    platform: Platform,
    chatId: string,
    messageId: string,
    userId: string,
    actorName: string,
    data: string,
    callbackQueryId?: string,
  ) {
    if (!data.startsWith('v35|') && !data.startsWith('v40|') && !data.startsWith('v60|') && !data.startsWith('v70|')) {
      return;
    }
    if (await this.sessionService.isUserBanned(userId)) {
      return;
    }
    const rl = await this.sessionService.checkRateLimit(platform, userId, 14, 5);
    if (!rl.allowed) {
      await this.hub.answerCallbackQuery(platform, callbackQueryId || '', '⏳ لطفاً چند ثانیه صبر کنید...');
      return;
    }
    const [, action, param] = data.split('|');

    const session = await this.sessionService.getSession(platform, userId);
    const user = await this.prisma.user.upsert({
      where: { platform_platformUserId: { platform, platformUserId: userId } },
      update: {},
      create: { platform, platformUserId: userId, fullName: actorName },
    });

    // ۱. ثبت گزارش مردمی (معمولی / اورژانسی و خطر جانی / ایده برای آبادی کازرون)
    if (action === 'start_report') {
      await this.sessionService.incrementModuleHit('report_submit');
      const isUrgent = param === 'urgent';
      const isIdea = param === 'idea';
      await this.sessionService.saveSession(platform, userId, {
        step: 'AWAITING_NEIGHBORHOOD',
        reportDraft: {
          isUrgentHazard: isUrgent,
          isDevelopmentIdea: isIdea,
          attachments: [],
        },
      });
      const modeTitle = isUrgent
        ? '🚨 گزارش فوری خطر جانی / حادثه'
        : isIdea
        ? '💡 ایده و پیشنهاد برای آبادی کازرون'
        : '📢 ثبت مطالبه یا گزارش محله';
      await this.hub.sendPlatformMessage(
        platform,
        chatId,
        this.ui.renderNeighborhoodPrompt(platform, 'set_hood', modeTitle),
      );
      return;
    }

    if (action === 'set_hood') {
      const selected = KAZERUN_NEIGHBORHOODS[Number(param)];
      if (selected === 'سایر محلات') {
        await this.hub.sendPlatformMessage(platform, chatId, {
          text: '✍️ لطفاً نام محله، شهرک یا روستای مورد نظر خود در شهرستان کازرون را تایپ و ارسال نمایید:',
        });
        return;
      }
      session.reportDraft.neighborhood = selected || 'کازرون';
      await this.prisma.user.update({
        where: { id: user.id },
        data: { neighborhood: session.reportDraft.neighborhood },
      }).catch(() => {});
      session.step = 'AWAITING_ORG_SELECTION';
      await this.sessionService.saveSession(platform, userId, session);
      await this.hub.sendPlatformMessage(
        platform,
        chatId,
        this.ui.renderOrganizationPrompt(platform, session.reportDraft.neighborhood),
      );
      return;
    }

    if (action === 'set_org') {
      const selectedOrg = KAZERUN_ORGANIZATIONS[Number(param)] || 'سایر دستگاه‌ها';
      session.reportDraft.targetOrganization = selectedOrg;
      session.step = 'AWAITING_CONTENT_AND_MEDIA';
      await this.sessionService.saveSession(platform, userId, session);

      // جستجوی مطالبات مشابه باز در همین محله جهت جلوگیری از تکرار و تجمیع امضاها (+۱)
      const hood = session.reportDraft.neighborhood || 'کازرون';
      const similar = await this.prisma.citizenReport.findMany({
        where: {
          neighborhood: hood,
          status: {
            in: [
              ReportStatus.SUBMITTED,
              ReportStatus.APPROVED_FOR_PUBLISH,
              ReportStatus.ASSIGNED_TO_REPORTER,
              ReportStatus.AWAITING_AUTHORITY,
            ],
          },
        },
        orderBy: { upvoteCount: 'desc' },
        take: 2,
        select: { id: true, trackingCode: true, rawText: true, upvoteCount: true },
      }).catch(() => []);

      await this.hub.sendPlatformMessage(
        platform,
        chatId,
        this.ui.renderContentIngestionPrompt(platform, hood, selectedOrg, similar),
      );
      return;
    }

    if (action === 'submit_final') {
      session.reportDraft.isAnonymous = param === 'anon';
      session.reportDraft.showAuthorProfile = param === 'profile';
      await this.finalizeCitizenReport(platform, chatId, userId, session);
      return;
    }

    // ۲. آب‌وهوای زنده کازرون
    if (action === 'weather_hub') {
      await this.sessionService.incrementModuleHit('weather');
      const force = param === 'refresh';
      if (force) {
        await this.hub.answerCallbackQuery(platform, callbackQueryId || '', '🌤 در حال دریافت آخرین وضعیت هواشناسی کازرون...');
      }
      await this.showWeatherHub(platform, chatId, force);
      return;
    }

    // ۳. تقویم شطرنجی کازرون
    if (action === 'calendar_hub') {
      await this.sessionService.incrementModuleHit('calendar');
            if (param === 'random') {
        await this.showRandomCalendarEvent(platform, chatId);
      } else {
        await this.showCalendarHub(platform, chatId);
      }
      return;
    }

    if (action === 'calendar_month') {
      await this.sessionService.incrementModuleHit('calendar');
      const monthNum = Math.min(12, Math.max(1, Number(param) || getCurrentShamsiDate().month));
      await this.showCalendarMonthChessboard(platform, chatId, monthNum);
      return;
    }

    if (action === 'calendar_day') {
      await this.sessionService.incrementModuleHit('calendar');
            const parts = param.split('_');
      const m = Number(parts[0]) || getCurrentShamsiDate().month;
      const d = Number(parts[1]) ?? getCurrentShamsiDate().day;
      const page = Math.max(1, Number(parts[2]) || 1);
      await this.showCalendarSpecificDay(platform, chatId, m, d, page);
      return;
    }

    if (action === 'calendar_detail') {
            await this.showCalendarEventDetail(platform, chatId, param);
      return;
    }

    if (action === 'calendar_search') {
      session.step = 'AWAITING_CALENDAR_SEARCH_QUERY';
      await this.sessionService.saveSession(platform, userId, session);
      await this.hub.sendPlatformMessage(platform, chatId, {
        text: '🔍 نام شهید، شخصیت تاریخی، محله، روستا یا واقعه مورد نظر در کازرون را بنویسید (مثلاً: ناصر دیوان، بیشاپور، دوان، بلیانی، کربلا):',
      });
      return;
    }

    if (action === 'calendar_submit') {
      session.step = 'AWAITING_CALENDAR_CITIZEN_SUBMIT';
      await this.sessionService.saveSession(platform, userId, session);
      await this.hub.sendPlatformMessage(platform, chatId, {
        text:
          `✍️ *پیشنهاد ثبت مناسبت یا سالروز شهید در «تقویم کازرون»*\n` +
          `لطفاً تاریخ (روز و ماه و سال)، عنوان مناسبت و توضیح آن را در یک پیام بنویسید تا پس از بررسی تحریریه به تقویم اضافه شود:`,
      });
      return;
    }

    // ۶. نقشه زنده مشکلات محلات کازرون (Live Neighborhood Map)
    if (action === 'hood_map') {
      await this.sessionService.incrementModuleHit('hood_map');
      await this.showLiveNeighborhoodMap(platform, chatId);
      return;
    }

    // ۷. تالار مطالبات محلات
    if (action === 'wall_menu') {
      await this.sessionService.incrementModuleHit('demands_wall');
      await this.showCommunityWallMenu(platform, chatId);
      return;
    }

    if (action === 'wall_list') {
      await this.sessionService.incrementModuleHit('demands_wall');
      await this.showCommunityWall(platform, chatId, param);
      return;
    }

    if (action === 'wall_filter_hood') {
      const rows: Array<Array<{ text: string; callback_data: string }>> = [];
      for (let i = 0; i < KAZERUN_NEIGHBORHOODS.length - 1; i += 2) {
        const r = [{ text: `📍 ${KAZERUN_NEIGHBORHOODS[i]}`, callback_data: `v35|wall_hood|${i}` }];
        if (KAZERUN_NEIGHBORHOODS[i + 1] && KAZERUN_NEIGHBORHOODS[i + 1] !== 'سایر محلات') {
          r.push({ text: `📍 ${KAZERUN_NEIGHBORHOODS[i + 1]}`, callback_data: `v35|wall_hood|${i + 1}` });
        }
        rows.push(r);
      }
      rows.push([{ text: '🔙 بازگشت به تالار', callback_data: 'v35|wall_menu|all' }]);
      await this.hub.sendPlatformMessage(
        platform,
        chatId,
        this.ui.buildPlatformPayload(platform, '📍 لطفاً محله مورد نظر را برای مشاهده مطالبات انتخاب کنید:', rows),
      );
      return;
    }

    if (action === 'wall_hood') {
      const hood = KAZERUN_NEIGHBORHOODS[Number(param)] || 'کازرون';
      await this.showCommunityWall(platform, chatId, 'hood', hood);
      return;
    }

    if (action === 'wall_search') {
      session.step = 'AWAITING_WALL_SEARCH_QUERY';
      await this.sessionService.saveSession(platform, userId, session);
      await this.hub.sendPlatformMessage(platform, chatId, {
        text: '🔍 لطفاً کلیدواژه مورد نظر (مثلاً: آسفالت، روشنایی، آب، نطنج) را برای جستجو در تالار مطالبات تایپ کنید:',
      });
      return;
    }

    if (action === 'upvote') {
      await this.handleUpvoteToggle(platform, chatId, userId, param, callbackQueryId);
      return;
    }

    if (action === 'share_banner') {
      await this.sendShareableDemandBanner(platform, chatId, param);
      return;
    }

    if (action === 'verify_resolved') {
      await this.handleCitizenVerification(platform, chatId, userId, param, true);
      return;
    }

    if (action === 'dispute_resolved') {
      await this.handleCitizenVerification(platform, chatId, userId, param, false);
      return;
    }

    if (action === 'rate_org') {
      const [repId, starsStr] = param.split('_');
      const stars = Number(starsStr) || 5;
      await this.prisma.citizenReport.update({
        where: { id: repId },
        data: {
          satisfactionSum: { increment: stars },
          satisfactionVotes: { increment: 1 },
        },
      });
      await this.hub.sendPlatformMessage(platform, chatId, {
        text: `⭐ امتیاز شما (${toPersianDigits(stars)} از ۵ ستاره) به عملکرد دستگاه اجرایی ثبت شد. سپاس از همراهی شما!`,
      });
      return;
    }

    // ۸. تالار جامع جذب خبرنگار، تدوین‌گر، آزمون مهارت خبری و پروژه‌های باز تحریریه
    if (action === 'reporter_hub') {
      await this.sessionService.incrementModuleHit('reporter_hub');
      await this.showReporterRecruitmentHub(platform, chatId, user);
      return;
    }

    if (action === 'rep_spec_select') {
      const specKey = param as ReporterSpecialty;
      const specLabel = REPORTER_SPECIALTIES.find((s) => s.key === specKey)?.label || 'همکار رسانه‌ای';
      session.step = 'AWAITING_SIMPLE_REPORTER_APPLY';
      session.reporterDraft = { specialty: specKey, sampleMedia: [] };
      await this.sessionService.saveSession(platform, userId, session);
      await this.hub.sendPlatformMessage(
        platform,
        chatId,
        this.ui.buildPlatformPayload(
          platform,
          `🎯 *حوزه انتخابی شما:* *${specLabel}*\n` +
            `━━━━━━━━━━━━━━━━━━━━\n` +
            `✍️ اکنون لطفاً در *یک پیام* موارد زیر را بنویسید و ارسال کنید:\n` +
            `۱. نام و نام خانوادگی\n` +
            `۲. محله یا روستا\n` +
            `۳. شماره تماس در دسترس\n` +
            `۴. خلاصه مهارت‌ها، نرم‌افزارهای مسلط یا تجربه کاری\n` +
            `📎 *(اگر نمونه عکس، ویدیو یا ادیت دارید می‌توانید همراه پیام بفرستید)*`,
          [[{ text: '❌ انصراف و بازگشت', callback_data: 'v35|cancel|now' }]],
        ),
      );
      return;
    }

    if (action === 'rep_quiz') {
      await this.startJournalismSkillTest(platform, chatId, user, session);
      return;
    }

    if (action === 'rep_quiz_ans') {
      await this.handleJournalismSkillTestAnswer(platform, chatId, user, session, Number(param));
      return;
    }

    if (action === 'open_projects') {
      await this.sessionService.incrementModuleHit('open_projects');
      if (param === 'list') {
        await this.showOpenEditorialProjects(platform, chatId);
      } else {
        await this.volunteerForOpenProject(platform, chatId, user, param, callbackQueryId);
      }
      return;
    }

    if (action === 'vip_express') {
      await this.sessionService.saveSession(platform, userId, {
        step: 'AWAITING_EXPRESS_REPORT_CONTENT',
        reportDraft: {
          neighborhood: user.neighborhood || 'کازرون',
          targetOrganization: 'میز ویژه همکاران افتخاری',
          showAuthorProfile: true,
          attachments: [],
        },
      });
      await this.hub.sendPlatformMessage(platform, chatId, {
        text:
          `⚡ *خط مستقیم ارسال خبر، عکس و ویدیوی همکاران افتخاری*\n` +
          `لطفاً متن خبر، عکس، ویدیو یا گزارش میدانی خود را ارسال نمایید:`,
      });
      return;
    }

    // ۹. پروفایل شهروندی، مدال‌های مفاخر و لیدربورد
    if (action === 'my_profile') {
      await this.showCitizenProfile(platform, chatId, userId);
      return;
    }

    if (action === 'edit_bio') {
      session.step = 'AWAITING_PROFILE_BIO';
      await this.sessionService.saveSession(platform, userId, session);
      await this.hub.sendPlatformMessage(platform, chatId, {
        text: '✍️ لطفاً یک جمله کوتاه درباره محله یا دغدغه شهری خود بنویسید:',
      });
      return;
    }

    if (action === 'contact_hub') {
      await this.hub.sendPlatformMessage(
        platform,
        chatId,
        this.ui.buildPlatformPayload(
          platform,
          `✉️ *بخش ارتباط مستقیم با «کازرون‌خبر» و پیگیری*\n` +
            `━━━━━━━━━━━━━━━━━━━━\n` +
            `از گزینه‌های زیر استفاده کنید:`,
          [
            [{ text: '✉️ ارسال پیام یا سوژه به سردبیر', callback_data: 'v35|chief_msg|start' }],
            [{ text: '📮 صندوق انتقادات از کازرون‌خبر', callback_data: 'v35|feedback_box|start' }],
            [{ text: '🔍 رهگیری گزارش با کد', callback_data: 'v35|track_menu|init' }],
            [{ text: '🏠 بازگشت به منوی اصلی', callback_data: 'v35|cancel|now' }],
          ],
        ),
      );
      return;
    }

    if (action === 'feedback_box') {
      await this.sessionService.incrementModuleHit('feedback_box');
      session.step = 'AWAITING_MEDIA_FEEDBACK';
      await this.sessionService.saveSession(platform, userId, session);
      await this.hub.sendPlatformMessage(
        platform,
        chatId,
        this.ui.buildPlatformPayload(
          platform,
          `📮 *صندوق انتقادات و پیشنهادات مستقیم از عملکرد «کازرون‌خبر»*
` +
            `━━━━━━━━━━━━━━━━━━━━
` +
            `هدف ما رشد کیفی مستمر رسانه مردم کازرون است. هرگونه نقد، گلایه یا پیشنهاد درباره نحوه پوشش اخبار، عملکرد ربات یا تیم تحریریه دارید بدون تعارف بنویسید (+۵ امتیاز شهروندی):`,
          [[{ text: '❌ انصراف و بازگشت', callback_data: 'v35|cancel|now' }]],
        ),
      );
      return;
    }

    if (action === 'monthly_report') {
      await this.showMonthlyMediaPerformanceReport(platform, chatId);
      return;
    }

    if (action === 'cal_story') {
      await this.sendCalendarStoryReadyCard(platform, chatId, param);
      return;
    }

    if (action === 'chief_msg') {
      session.step = 'AWAITING_CHIEF_EDITOR_MESSAGE';
      await this.sessionService.saveSession(platform, userId, session);
      await this.hub.sendPlatformMessage(platform, chatId, {
        text: '✉️ لطفاً پیام، پیشنهاد، انتقاد یا سوژه خود را برای ارسال مستقیم به سردبیر «کازرون‌خبر» بنویسید:',
      });
      return;
    }

    if (action === 'track_menu') {
      session.step = 'AWAITING_TRACKING_CODE';
      await this.sessionService.saveSession(platform, userId, session);
      await this.hub.sendPlatformMessage(platform, chatId, {
        text: '🔍 لطفاً کد رهگیری گزارش خود (مانند KZ-1234-ABCD) را وارد نمایید:',
      });
      return;
    }

    if (action === 'cancel') {
      await this.sessionService.clearSession(platform, userId);
      const topCitizen = await this.getCitizenOfMonthName();
      await this.hub.sendPlatformMessage(
        platform,
        chatId,
        this.ui.renderWelcomeMenu(platform, user, this.crisisMode, topCitizen),
      );
      return;
    }

    if (
      action.startsWith('ed_') ||
      action.startsWith('rep_') ||
      action.startsWith('cal_')
    ) {
      await this.handleEditorialAction(
        platform,
        chatId,
        messageId,
        userId,
        actorName,
        action,
        param,
        callbackQueryId,
      );
    }
  }


  // =========================================================================
  // بخش ۱: ایستگاه آب‌وهوای زنده کازرون
  // =========================================================================
  private async showWeatherHub(platform: Platform, chatId: string, forceRefresh = false) {
    const snap = await this.weatherService.getKazerunWeather(forceRefresh);
    const text = this.weatherService.formatFullWeatherCard(snap);

    const rows = [
      [{ text: '🔄 بروزرسانی لحظه‌ای آب‌وهوا', callback_data: 'v35|weather_hub|refresh' }],
      [
        { text: '📅 تقویم شطرنجی امروز کازرون', callback_data: 'v35|calendar_hub|today' },
        { text: '📢 گزارش حادثه یا مشکل جوی', callback_data: 'v35|start_report|init' },
      ],
      [{ text: '🏠 بازگشت به منوی اصلی', callback_data: 'v35|cancel|now' }],
    ];

    await this.hub.sendPlatformMessage(
      platform,
      chatId,
      this.ui.buildPlatformPayload(platform, text, rows),
    );
  }

  // =========================================================================
  // بخش ۲: «تقویم شطرنجی کازرون» (۲,۳۱۳ واقعه مستند)
  // =========================================================================
  private async showCalendarHub(platform: Platform, chatId: string) {
    const shamsi = getCurrentShamsiDate();
    const totalCount = await this.prisma.kazerunCalendarEvent.count({ where: { isApproved: true } });
    const todayEvents = await this.prisma.kazerunCalendarEvent.findMany({
      where: { month: shamsi.month, day: shamsi.day, isApproved: true },
      orderBy: { yearShamsi: 'asc' },
    });

    const previewCount = 4;
    let todaySection = '';
    if (todayEvents.length > 0) {
      todaySection = todayEvents
        .slice(0, previewCount)
        .map((e, i) => {
          const yStr = e.yearShamsi ? ` (سال ${toPersianDigits(e.yearShamsi)} ${e.typeYear || 'شمسی'})` : '';
          return `${toPersianDigits(i + 1)}. 📌 *${e.title}*${yStr}`;
        })
        .join('\n');
      if (todayEvents.length > previewCount) {
        todaySection += `\n➕ *و ${toPersianDigits(todayEvents.length - previewCount)} واقعه دیگر در امروز...*`;
      }
    } else {
      todaySection = `در تاریخ ${toPersianDigits(shamsi.day)} ${shamsi.monthName} واقعه خاصی ثبت نشده است.`;
    }

    const text =
      `┏━━━━━━━━━━━━━━━━━━━━━━━━┓\n` +
      `   📅 *تقویم شطرنجی تاریخ و فرهنگ کازرون*\n` +
      `   🏛 *دانشنامه جامع تاریخ و فرهنگ دیار کازرون*\n` +
      `┗━━━━━━━━━━━━━━━━━━━━━━━━┛\n` +
      `📊 *مجموع وقایع ثبت‌شده:* *${toPersianDigits(totalCount)} واقعه مستند*\n` +
      `☀️ *امروز (${shamsi.formatted}):*\n` +
      `━━━━━━━━━━━━━━━━━━━━\n` +
      `${todaySection}\n` +
      `━━━━━━━━━━━━━━━━━━━━\n` +
      `👇 *ماه مورد نظر خود را انتخاب کنید تا «جدول شطرنجی روزهای ماه» باز شود:*`;

    const monthRows: Array<Array<{ text: string; callback_data: string }>> = [];
    for (let m = 1; m <= 12; m += 3) {
      monthRows.push([
        { text: `${SHAMSI_MONTH_EMOJIS[m]} ${SHAMSI_MONTH_NAMES[m]}`, callback_data: `v35|calendar_month|${m}` },
        { text: `${SHAMSI_MONTH_EMOJIS[m + 1]} ${SHAMSI_MONTH_NAMES[m + 1]}`, callback_data: `v35|calendar_month|${m + 1}` },
        { text: `${SHAMSI_MONTH_EMOJIS[m + 2]} ${SHAMSI_MONTH_NAMES[m + 2]}`, callback_data: `v35|calendar_month|${m + 2}` },
      ]);
    }

    const rows: Array<Array<{ text: string; callback_data: string }>> = [
      [
        {
          text: `☀️ مشاهده کامل مناسبت‌های امروز (${toPersianDigits(todayEvents.length)} مورد)`,
          callback_data: `v35|calendar_day|${shamsi.month}_${shamsi.day}_1`,
        },
      ],
      [
        {
          text: `🗓 جدول شطرنجی ماه جاری (${shamsi.monthName})`,
          callback_data: `v35|calendar_month|${shamsi.month}`,
        },
      ],
      ...monthRows,
      [
        { text: '🔍 جستجوی نام شهید، شخصیت یا واقعه', callback_data: 'v35|calendar_search|init' },
        { text: '🎲 برگ تصادفی تاریخ', callback_data: 'v35|calendar_hub|random' },
      ],
      [
        { text: '✍️ پیشنهاد ثبت مناسبت جدید', callback_data: 'v35|calendar_submit|init' },
        { text: '🏠 منوی اصلی', callback_data: 'v35|cancel|now' },
      ],
    ];

    await this.hub.sendPlatformMessage(
      platform,
      chatId,
      this.ui.buildPlatformPayload(platform, text, rows),
    );
  }

  private async showCalendarMonthChessboard(platform: Platform, chatId: string, month: number) {
    const mName = SHAMSI_MONTH_NAMES[month] || 'فروردین';
    const mEmoji = SHAMSI_MONTH_EMOJIS[month] || '📅';
    const maxDays = SHAMSI_MONTH_DAYS[month] || 30;

    const grouped = await this.prisma.kazerunCalendarEvent.groupBy({
      by: ['day'],
      where: { month, isApproved: true },
      _count: { id: true },
    });

    const countByDay = new Map<number, number>();
    let monthTotal = 0;
    for (const g of grouped) {
      countByDay.set(g.day, g._count.id);
      monthTotal += g._count.id;
    }

    const activeDaysCount = Array.from(countByDay.keys()).filter((d) => d >= 1 && d <= 31).length;

    const gridRows: Array<Array<{ text: string; callback_data: string }>> = [];
    let currentRow: Array<{ text: string; callback_data: string }> = [];

    for (let d = 1; d <= maxDays; d++) {
      const evCount = countByDay.get(d) || 0;
      const dayLabel = evCount > 0 ? `${toPersianDigits(d)} •` : toPersianDigits(d);
      currentRow.push({
        text: dayLabel,
        callback_data: `v35|calendar_day|${month}_${d}_1`,
      });

      if (currentRow.length === 6) {
        gridRows.push(currentRow);
        currentRow = [];
      }
    }
    if (currentRow.length > 0) {
      gridRows.push(currentRow);
    }

    if ((countByDay.get(0) || 0) > 0) {
      gridRows.push([
        {
          text: `📌 سایر وقایع ثبت‌شده ماه ${mName} (${toPersianDigits(countByDay.get(0) || 0)} مورد)`,
          callback_data: `v35|calendar_day|${month}_0_1`,
        },
      ]);
    }

    const prevMonth = month === 1 ? 12 : month - 1;
    const nextMonth = month === 12 ? 1 : month + 1;

    gridRows.push([
      { text: `⏮ ${SHAMSI_MONTH_NAMES[prevMonth]}`, callback_data: `v35|calendar_month|${prevMonth}` },
      { text: '📅 لیست ۱۲ ماه', callback_data: 'v35|calendar_hub|today' },
      { text: `${SHAMSI_MONTH_NAMES[nextMonth]} ⏭`, callback_data: `v35|calendar_month|${nextMonth}` },
    ]);
    gridRows.push([
      { text: '🔍 جستجو در تقویم', callback_data: 'v35|calendar_search|init' },
      { text: '🏠 منوی اصلی', callback_data: 'v35|cancel|now' },
    ]);

    const text =
      `┏━━━━━━━━━━━━━━━━━━━━━━━━┓\n` +
      `   ${mEmoji} *جدول شطرنجی تقویم کازرون — ماه «${mName}»*\n` +
      `┗━━━━━━━━━━━━━━━━━━━━━━━━┛\n` +
      `📊 *مجموع وقایع ماه ${mName}:* *${toPersianDigits(monthTotal)} واقعه* در *${toPersianDigits(activeDaysCount)} روز*\n` +
      `💡 روزهای دارای علامت «•» دارای مناسبت ثبت‌شده هستند.\n` +
      `━━━━━━━━━━━━━━━━━━━━\n` +
      `👇 *روی شماره هر روز بزنید تا وقایع و شهدای آن روز نمایش داده شود:*`;

    await this.hub.sendPlatformMessage(
      platform,
      chatId,
      this.ui.buildPlatformPayload(platform, text, gridRows),
    );
  }

  private async showCalendarSpecificDay(
    platform: Platform,
    chatId: string,
    month: number,
    day: number,
    page = 1,
  ) {
    const shamsi = getCurrentShamsiDate();
    const mName = SHAMSI_MONTH_NAMES[month] || 'فروردین';
    const PAGE_SIZE = 8;

    const allDayEvents = await this.prisma.kazerunCalendarEvent.findMany({
      where: { month, day, isApproved: true },
      orderBy: [{ yearShamsi: 'asc' }, { title: 'asc' }],
    });

    const totalEvents = allDayEvents.length;
    const totalPages = Math.max(1, Math.ceil(totalEvents / PAGE_SIZE));
    const safePage = Math.min(totalPages, Math.max(1, page));
    const pageEvents = allDayEvents.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);

    const dateTitle = day === 0 ? `وقایع کلی ماه ${mName}` : `${toPersianDigits(day)} ${mName}`;
    const longEventButtons: Array<Array<{ text: string; callback_data: string }>> = [];

    let bodyList = '';
    if (pageEvents.length > 0) {
      bodyList = pageEvents
        .map((e, idx) => {
          const itemNum = (safePage - 1) * PAGE_SIZE + idx + 1;
          const yearBadge = e.yearShamsi
            ? `🗓 سال ${toPersianDigits(e.yearShamsi)} ${e.typeYear || 'شمسی'}`
            : `🗓 تقویم ${e.typeYear || 'شمسی'}`;

          let extraDesc = '';
          const cleanDesc = (e.description || '').trim();
          if (cleanDesc && cleanDesc !== e.title.trim()) {
            if (cleanDesc.length > 360 && pageEvents.length > 1) {
              extraDesc = `\n📝 ${cleanDesc.slice(0, 320)}...`;
              longEventButtons.push([
                {
                  text: `📖 مطالعه شرح کامل: ${e.title.slice(0, 28)}...`,
                  callback_data: `v35|calendar_detail|${e.id}`,
                },
              ]);
            } else {
              extraDesc = `\n📝 ${cleanDesc}`;
            }
          }

          return `${toPersianDigits(itemNum)}. 📌 *${e.title}*\n   └ ${yearBadge}${extraDesc}`;
        })
        .join('\n\n');
    } else {
      bodyList = `در تاریخ *${dateTitle}* واقعه ثبت‌شده‌ای وجود ندارد.`;
    }

    let prevDay = day <= 1 ? (SHAMSI_MONTH_DAYS[month === 1 ? 12 : month - 1] || 30) : day - 1;
    let prevMonth = day <= 1 ? (month === 1 ? 12 : month - 1) : month;
    const maxDaysInMonth = SHAMSI_MONTH_DAYS[month] || 30;
    let nextDay = day >= maxDaysInMonth ? 1 : day + 1;
    let nextMonth = day >= maxDaysInMonth ? (month === 12 ? 1 : month + 1) : month;

    const rows: Array<Array<{ text: string; callback_data: string }>> = [...longEventButtons];

    if (totalPages > 1) {
      const pagRow: Array<{ text: string; callback_data: string }> = [];
      if (safePage > 1) {
        pagRow.push({
          text: `➡️ صفحه قبل (${toPersianDigits(safePage - 1)})`,
          callback_data: `v35|calendar_day|${month}_${day}_${safePage - 1}`,
        });
      }
      if (safePage < totalPages) {
        pagRow.push({
          text: `⬅️ صفحه بعد (${toPersianDigits(safePage + 1)} از ${toPersianDigits(totalPages)})`,
          callback_data: `v35|calendar_day|${month}_${day}_${safePage + 1}`,
        });
      }
      if (pagRow.length > 0) rows.push(pagRow);
    }

    rows.push([
      {
        text: `⏮ ${toPersianDigits(prevDay)} ${SHAMSI_MONTH_NAMES[prevMonth]}`,
        callback_data: `v35|calendar_day|${prevMonth}_${prevDay}_1`,
      },
      {
        text: `☀️ امروز (${toPersianDigits(shamsi.day)} ${shamsi.monthName})`,
        callback_data: `v35|calendar_day|${shamsi.month}_${shamsi.day}_1`,
      },
      {
        text: `${toPersianDigits(nextDay)} ${SHAMSI_MONTH_NAMES[nextMonth]} ⏭`,
        callback_data: `v35|calendar_day|${nextMonth}_${nextDay}_1`,
      },
    ]);

    rows.push([
      { text: `🗓 جدول شطرنجی ماه ${mName}`, callback_data: `v35|calendar_month|${month}` },
      { text: '📅 لیست ۱۲ ماه سال', callback_data: 'v35|calendar_hub|today' },
    ]);

    rows.push([
      { text: '🔍 جستجو در تقویم', callback_data: 'v35|calendar_search|init' },
      { text: '🏠 منوی اصلی', callback_data: 'v35|cancel|now' },
    ]);

    const pageHeader =
      totalPages > 1
        ? ` | 📄 صفحه ${toPersianDigits(safePage)} از ${toPersianDigits(totalPages)}`
        : '';

    const fullText =
      `┏━━━━━━━━━━━━━━━━━━━━━━━━┓\n` +
      `   📅 *وقایع ${dateTitle} در تقویم کازرون*\n` +
      `   📊 *تعداد وقایع این روز: ${toPersianDigits(totalEvents)} مورد${pageHeader}*\n` +
      `┗━━━━━━━━━━━━━━━━━━━━━━━━┛\n` +
      `${bodyList}\n` +
      `━━━━━━━━━━━━━━━━━━━━\n` +
      `📚 *منبع:* ${DEFAULT_CALENDAR_SOURCE}`;

    await this.hub.sendPlatformMessage(
      platform,
      chatId,
      this.ui.buildPlatformPayload(platform, fullText, rows),
    );
  }

  private async showCalendarEventDetail(platform: Platform, chatId: string, eventId: string) {
    const ev = await this.prisma.kazerunCalendarEvent.findUnique({ where: { id: eventId } });
    if (!ev) return;

    const mName = SHAMSI_MONTH_NAMES[ev.month] || '';
    const dateStr = ev.day > 0 ? `${toPersianDigits(ev.day)} ${mName}` : `ماه ${mName}`;
    const yStr = ev.yearShamsi ? `سال ${toPersianDigits(ev.yearShamsi)} ${ev.typeYear || 'شمسی'}` : '';

    const text =
      `📖 *شرح کامل واقعه در تقویم کازرون*\n` +
      `📅 *تاریخ:* ${dateStr} ${yStr ? `(${yStr})` : ''}\n` +
      `📌 *عنوان:* *${ev.title}*\n` +
      `━━━━━━━━━━━━━━━━━━━━\n` +
      `${ev.description}\n` +
      `━━━━━━━━━━━━━━━━━━━━\n` +
      `📚 *منبع:* ${DEFAULT_CALENDAR_SOURCE}`;

    await this.hub.sendPlatformMessage(
      platform,
      chatId,
      this.ui.buildPlatformPayload(platform, text, [
        [{ text: '📲 آماده‌سازی متن برای استوری/وضعیت', callback_data: `v35|cal_story|${ev.id}` }],
        [{ text: `🔙 بازگشت به وقایع ${dateStr}`, callback_data: `v35|calendar_day|${ev.month}_${ev.day}_1` }],
        [{ text: `🗓 جدول شطرنجی ماه ${mName}`, callback_data: `v35|calendar_month|${ev.month}` }],
        [{ text: '🏠 منوی اصلی', callback_data: 'v35|cancel|now' }],
      ]),
    );
  }

  private async showRandomCalendarEvent(platform: Platform, chatId: string) {
    const total = await this.prisma.kazerunCalendarEvent.count({ where: { isApproved: true } });
    if (total === 0) return;
    const skip = Math.floor(Math.random() * total);
    const ev = await this.prisma.kazerunCalendarEvent.findFirst({
      where: { isApproved: true },
      skip,
    });
    if (!ev) return;

    const mName = SHAMSI_MONTH_NAMES[ev.month] || '';
    const dateStr = ev.day > 0 ? `${toPersianDigits(ev.day)} ${mName}` : `ماه ${mName}`;
    const yStr = ev.yearShamsi ? `سال ${toPersianDigits(ev.yearShamsi)} ${ev.typeYear || 'شمسی'}` : '';

    const text =
      `🎲 *ورق زدن تصادفی تاریخ و فرهنگ کازرون*\n` +
      `━━━━━━━━━━━━━━━━━━━━\n` +
      `📅 *تاریخ:* ${dateStr} ${yStr ? `(${yStr})` : ''}\n` +
      `📌 *عنوان:* *${ev.title}*\n` +
      (ev.description && ev.description !== ev.title ? `\n📝 ${ev.description.slice(0, 1200)}\n` : '\n') +
      `━━━━━━━━━━━━━━━━━━━━\n` +
      `📚 *منبع:* ${DEFAULT_CALENDAR_SOURCE}`;

    await this.hub.sendPlatformMessage(
      platform,
      chatId,
      this.ui.buildPlatformPayload(platform, text, [
        [
          { text: '🎲 واقعه تصادفی دیگر', callback_data: 'v35|calendar_hub|random' },
          { text: `📅 مشاهده روز ${dateStr}`, callback_data: `v35|calendar_day|${ev.month}_${ev.day}_1` },
        ],
        [{ text: '📅 بازگشت به تقویم شطرنجی کازرون', callback_data: 'v35|calendar_hub|today' }],
        [{ text: '🏠 منوی اصلی', callback_data: 'v35|cancel|now' }],
      ]),
    );
  }

  private async searchCalendarEvents(platform: Platform, chatId: string, query: string) {
    const cleanQ = toEnglishDigits(query.trim());

    // پشتیبانی از جستجوی مستقیم ماه و روز (مثلاً "20 8" یا "20 آبان" یا فقط نام ماه)
    const monthNamesEntries = Object.entries(SHAMSI_MONTH_NAMES);
    for (const [mNumStr, mName] of monthNamesEntries) {
      const mNum = Number(mNumStr);
      if (cleanQ === mName) {
        await this.showCalendarMonthChessboard(platform, chatId, mNum);
        return;
      }
      const dayMonthRegex = new RegExp(`^(\\d{1,2})\\s+${mName}$`);
      const mMatch = cleanQ.match(dayMonthRegex);
      if (mMatch) {
        await this.showCalendarSpecificDay(platform, chatId, mNum, Number(mMatch[1]), 1);
        return;
      }
    }

    const numPair = cleanQ.match(/^(\d{1,2})[\s\/\-]+(\d{1,2})$/);
    if (numPair) {
      const d = Number(numPair[1]);
      const m = Number(numPair[2]);
      if (m >= 1 && m <= 12 && d >= 1 && d <= 31) {
        await this.showCalendarSpecificDay(platform, chatId, m, d, 1);
        return;
      }
    }

    const events = await this.prisma.kazerunCalendarEvent.findMany({
      where: {
        isApproved: true,
        OR: [
          { title: { contains: query.trim() } },
          { description: { contains: query.trim() } },
          { title: { contains: cleanQ } },
        ],
      },
      orderBy: [{ month: 'asc' }, { day: 'asc' }, { yearShamsi: 'asc' }],
      take: 12,
    });

    const text =
      events.length > 0
        ? `🔍 *نتایج جستجوی «${query}» در تقویم کازرون (نمایش ${toPersianDigits(events.length)} مورد):*\n━━━━━━━━━━━━━━━━━━━━\n` +
          events
            .map((e, i) => {
              const mName = SHAMSI_MONTH_NAMES[e.month] || '';
              const dLabel = e.day > 0 ? `${toPersianDigits(e.day)} ${mName}` : mName;
              const yLabel = e.yearShamsi ? ` (سال ${toPersianDigits(e.yearShamsi)} ${e.typeYear || 'شمسی'})` : '';
              const shortDesc =
                e.description && e.description !== e.title
                  ? `\n   └ ${e.description.slice(0, 180)}${e.description.length > 180 ? '...' : ''}`
                  : '';
              return `${toPersianDigits(i + 1)}. 📅 *${dLabel}${yLabel}:* *${e.title}*${shortDesc}`;
            })
            .join('\n\n')
        : `❌ موردی با عبارت «${query}» در تقویم کازرون یافت نشد.`;

    await this.hub.sendPlatformMessage(
      platform,
      chatId,
      this.ui.buildPlatformPayload(platform, text, [
        [
          { text: '🔍 جستجوی عبارت دیگر', callback_data: 'v35|calendar_search|init' },
          { text: '📅 تقویم شطرنجی کازرون', callback_data: 'v35|calendar_hub|today' },
        ],
        [{ text: '🏠 منوی اصلی', callback_data: 'v35|cancel|now' }],
      ]),
    );
  }

  private async handleCitizenCalendarSubmission(platform: Platform, chatId: string, user: any, rawText: string) {
    const shamsi = getCurrentShamsiDate();
    const parts = rawText.split('|').map((s) => s.trim());
    const title = (parts[1] || parts[0] || 'مناسبت پیشنهادی شهروند').slice(0, 200);
    const desc = parts[2] || rawText;

    const created = await this.prisma.kazerunCalendarEvent.create({
      data: {
        day: shamsi.day,
        month: shamsi.month,
        title: `${title} (${Date.now().toString().slice(-3)})`,
        description: desc,
        category: 'پیشنهاد شهروندان',
        source: `ارسالی توسط ${user.fullName || 'شهروند'}`,
        isApproved: false,
        submittedBy: user.fullName || user.platformUserId,
      },
    });

    await this.hub.sendPlatformMessage(platform, chatId, {
      text: '✅ واقعه پیشنهادی شما دریافت شد و جهت بررسی و تایید به گروه هیئت تحریریه «کازرون‌خبر» ارسال گردید.',
    });

    if (this.hub.baleEditorialChatId) {
      await this.hub.sendPlatformMessage(Platform.BALE, this.hub.baleEditorialChatId, {
        text:
          `📅 *پیشنهاد ثبت مناسبت جدید در «تقویم کازرون»*\n` +
          `👤 فرستنده: ${user.fullName} (${platform})\n` +
          `━━━━━━━━━━━━━━━━━━━━\n` +
          `📌 عنوان: ${created.title}\n` +
          `📝 شرح ارسالی:\n${rawText}`,
        replyMarkup: {
          inline_keyboard: [
            [
              { text: '✅ تایید و ثبت در تقویم کازرون', callback_data: `v35|cal_approve|${created.id}` },
              { text: '❌ رد و حذف', callback_data: `v35|cal_reject|${created.id}` },
            ],
          ],
        },
      });
    }
  }

  // =========================================================================
  // بخش ۴: نقشه زنده مشکلات محلات کازرون (Live Neighborhood Issues Map)
  // =========================================================================
  private async showLiveNeighborhoodMap(platform: Platform, chatId: string) {
    const allReports = await this.prisma.citizenReport.findMany({
      select: { neighborhood: true, status: true, upvoteCount: true },
    });

    const stats: Record<string, { active: number; resolved: number; votes: number }> = {};
    for (const h of KAZERUN_NEIGHBORHOODS.slice(0, 12)) {
      stats[h] = { active: 0, resolved: 0, votes: 0 };
    }

    for (const r of allReports) {
      const h = r.neighborhood || 'سایر محلات';
      if (!stats[h]) stats[h] = { active: 0, resolved: 0, votes: 0 };
      if (r.status === ReportStatus.RESOLVED) {
        stats[h].resolved += 1;
      } else if (r.status !== ReportStatus.REJECTED) {
        stats[h].active += 1;
      }
      stats[h].votes += r.upvoteCount || 1;
    }

    const sorted = Object.entries(stats).sort((a, b) => b[1].active + b[1].resolved - (a[1].active + a[1].resolved));
    const lines = sorted
      .slice(0, 12)
      .map(
        ([name, st], idx) =>
          `${toPersianDigits(idx + 1)}. 📍 *${name}:* 🟡 ${toPersianDigits(st.active)} پیگیری | 🟢 ${toPersianDigits(st.resolved)} حل‌شده (👥 ${toPersianDigits(st.votes)} امضا)`,
      )
      .join('\n');

    const rows: Array<Array<{ text: string; callback_data: string }>> = [];
    for (let i = 0; i < Math.min(8, KAZERUN_NEIGHBORHOODS.length - 1); i += 2) {
      const row = [{ text: `📍 ${KAZERUN_NEIGHBORHOODS[i]}`, callback_data: `v35|wall_hood|${i}` }];
      if (KAZERUN_NEIGHBORHOODS[i + 1]) {
        row.push({ text: `📍 ${KAZERUN_NEIGHBORHOODS[i + 1]}`, callback_data: `v35|wall_hood|${i + 1}` });
      }
      rows.push(row);
    }
    rows.push([
      { text: '📢 ثبت مطالبه جدید در محله', callback_data: 'v35|start_report|init' },
      { text: '🏠 منوی اصلی', callback_data: 'v35|cancel|now' },
    ]);

    const text =
      `┏━━━━━━━━━━━━━━━━━━━━━━━━┓\n` +
      `   🗺 *نقشه زنده مطالبات محلات کازرون*\n` +
      `┗━━━━━━━━━━━━━━━━━━━━━━━━┛\n` +
      `📊 وضعیت لحظه‌ای مطالبات ثبت‌شده و حل‌شده به تفکیک محلات و بخش‌های شهرستان کازرون:\n` +
      `━━━━━━━━━━━━━━━━━━━━\n` +
      `${lines}\n` +
      `━━━━━━━━━━━━━━━━━━━━\n` +
      `👇 برای مشاهده مطالبات هر محله، روی نام آن کلیک کنید:`;

    await this.hub.sendPlatformMessage(platform, chatId, this.ui.buildPlatformPayload(platform, text, rows));
  }

  // =========================================================================
  // بخش ۶: ثبت گزارش مردمی با ضرب‌الاجل قانونی ۷ روزه (SLA) و بیانیه ۲۵ امضا
  // =========================================================================
  private async finalizeCitizenReport(platform: Platform, chatId: string, userId: string, session: any) {
    const d = session.reportDraft;
    if (!d.rawText && d.attachments.length === 0) {
      await this.hub.sendPlatformMessage(platform, chatId, { text: '⚠️ اطلاعات گزارش خالی است.' });
      return;
    }

    const trackingCode = generateTrackingCode('KZ');
    const user = await this.prisma.user.update({
      where: { platform_platformUserId: { platform, platformUserId: userId } },
      data: {
        reputationScore: { increment: 10 },
        dailyReportCount: { increment: 1 },
        lastReportAt: new Date(),
      },
    });


    const finalRawText = d.rawText || '🎙 [مستندات چندرسانه‌ای ارسال‌شده توسط شهروند]';
    const slaDeadlineAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

    const report = await this.prisma.citizenReport.create({
      data: {
        trackingCode,
        authorId: user.id,
        isAnonymous: Boolean(d.isAnonymous),
        showAuthorProfile: Boolean(d.showAuthorProfile),
        isExpressReporter: user.role === UserRole.REPORTER,
        neighborhood: d.neighborhood || 'کازرون',
        targetOrganization: d.targetOrganization || 'سایر دستگاه‌ها',
        rawText: finalRawText,
        slaDeadlineAt,
        urgency: (this.crisisMode || d.isUrgentHazard) ? UrgencyLevel.CRITICAL : UrgencyLevel.NORMAL,
        status: ReportStatus.SUBMITTED,
        attachments: {
          create: d.attachments.map((att: MediaItem) => ({
            mediaType: att.type,
            s3Key: att.fileId,
            s3Bucket: `${att.sourcePlatform.toLowerCase()}-cloud`,
            mimeType: att.mimeType || null,
            fileSizeBytes: att.fileSize || null,
          })),
        },
        auditLogs: {
          create: {
            actorId: user.id,
            toStatus: ReportStatus.SUBMITTED,
            action: 'CITIZEN_SUBMITTED',
            note: `ثبت در درگاه ${platform} با ضرب‌الاجل ۷ روزه SLA`,
          },
        },
      },
    });

    await this.sessionService.clearSession(platform, userId);

    await this.hub.sendPlatformMessage(
      platform,
      chatId,
      this.ui.renderCitizenReceipt(
        platform,
        trackingCode,
        report.neighborhood || 'کازرون',
        report.targetOrganization || 'عمومی',
        d.attachments.length,
        user.reputationScore,
      ),
    );

    const badge =
      user.role === UserRole.REPORTER
        ? `⚡ گزارش مستقیم همکار افتخاری`
        : '🟡 جدید — در صف بررسی تحریریه';

    const renderedCards = this.ui.renderEditorialDossierCard(
      report,
      user,
      d.attachments.length,
      badge,
    );

    const dispatched = await this.hub.dispatchToEditorialGroups({
      baleCardText: renderedCards.baleText,
      eitaaCardText: renderedCards.eitaaText,
      baleKeyboard: renderedCards.baleKeyboard,
      attachments: d.attachments,
      trackingCode,
      neighborhood: report.neighborhood || 'کازرون',
    });

    if (dispatched.baleMessageId || dispatched.eitaaMessageId) {
      await this.prisma.citizenReport.update({
        where: { id: report.id },
        data: { editorialMessageIds: dispatched },
      });
    }
  }

  /**
   * راهنمای جامع دستورات ادمین در گروه هیئت تحریریه (/help یا /راهنما)
   */
  private async sendEditorialHelpGuide(platform: Platform, chatId: string) {
    const helpText =
      `┏━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓\n` +
      `   📖 *مرجع کامل دستورات مدیریت «کازرون‌خبر» (v7.0)*\n` +
      `┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛\n` +
      `همکاران گرامی هیئت تحریریه (در بله و تلگرام)؛ فهرست تمامی دستورات مدیریتی ربات به شرح زیر است:\n\n` +
      `۱. 🎛 *پیشخوان، مانیتورینگ و خروجی اکسل:*\n` +
      `• \`/panel\` یا \`پنل\` — باز کردن پیشخوان دکمه‌ای مدیریت تحریریه\n` +
      `• \`/stats\` یا \`آمار\` — دریافت گزارش تحلیلی مانیتورینگ ۵ ساعته + دکمه اکسل\n` +
      `• \`/pending\` یا \`صف بررسی\` — فراخوانی ۵ گزارش بررسی‌نشده آخر\n\n` +
      `۲. 🤖 *هوش مصنوعی، انتشار همزمان و صف زمان‌بندی:*\n` +
      `• \`/ai متن طولانی روابط عمومی\` — تلخیص خودکار متن به ۳ بولت خبری استاندارد\n` +
      `• \`/queue متن خبر آماده\` — افزودن خبر به صف انتشار زمان‌بندی‌شده خودکار\n` +
      `• \`/queues\` — مشاهده لیست اخبار منتظر در صف انتشار\n` +
      `• \`/broadcast متن اطلاعیه مهم\` — پیش‌نمایش و ارسال همگانی با تایید دومرحله‌ای\n\n` +
      `۳. 📝 *دفترچه یادداشت دبیران و مدیریت لیست سیاه:*\n` +
      `• \`/note یادداشت هماهنگی سوژه فردا\` — ثبت در دفترچه یادداشت مشترک دبیران\n` +
      `• \`/notes\` — مشاهده یادداشت‌های اخیر دبیران\n` +
      `• \`/ban USER_ID\` و \`/unban USER_ID\` — مسدود/رفع مسدودیت کاربر مزاحم در کل پیام‌رسان‌ها\n\n` +
      `۴. 🌅 *پیک صبحگاهی، تقویم و خبرنگاران:*\n` +
      `• \`/morning\` یا \`پیک صبحگاهی\` — ارسال فوری پیک هوشمند ۶ صبح به همه مخاطبان\n` +
      `• \`/event 20 8 عنوان مناسبت | توضیحات\` — افزودن واقعه جدید به تقویم کازرون\n` +
      `• \`/project عنوان | نقش | پاداش\` — تعریف سوژه جدید در بازارچه خبرنگاران افتخاری\n` +
      `• \`/invite موضوع نشست و ساعت\` — ارسال کارت دعوت پوشش نشست خبری برای خبرنگاران\n` +
      `• ریپلای با \`/clean\` — پاکسازی آیدی کانال مبدا و درج واترمارک \`@kazerun_khabar\`\n` +
      `• \`/letter KZ-1234-ABCD\` — صدور بیانیه و نامه رسمی اداری\n` +
      `• \`/crisis\` — روشن/خاموش کردن حالت بحران شهری`;

    await this.hub.sendPlatformMessage(platform, chatId, {
      text: helpText,
      replyMarkup: {
        inline_keyboard: [
          [
            { text: '📊 مشاهده گزارش مانیتورینگ', callback_data: 'v35|ed_refresh_monitor|0' },
            { text: '🎛 باز کردن پیشخوان (/panel)', callback_data: 'v35|ed_open_panel|0' },
          ],
        ],
      },
    });
  }

  private async handleEditorialGroupMessages(platform: Platform, msg: any) {
    const text = (msg.text || msg.caption || '').trim();
    const chatId = String(msg.chat.id);
    const userId = String(msg.from?.id || '');
    const editorName = `${msg.from?.first_name || ''} ${msg.from?.last_name || ''}`.trim() || 'دبیر تحریریه';
    const media = this.extractMedia(platform, msg);

    const session = await this.sessionService.getSession(platform, userId);

    if (session.step === 'AWAITING_EDITORIAL_CUSTOM_REPLY' && session.editorialTargetReportId) {
      if (text === '/cancel' || text === 'انصراف') {
        await this.sessionService.clearSession(platform, userId);
        await this.hub.sendPlatformMessage(platform, chatId, { text: '❌ ارسال پاسخ به شهروند لغو شد.' });
        return;
      }

      const report = await this.prisma.citizenReport.findUnique({
        where: { id: session.editorialTargetReportId },
        include: { author: true, attachments: true },
      });

      if (report && report.author?.platformUserId) {
        const directMsg =
          `📩 *پیام میز پیگیری تحریریه «کازرون‌خبر»*\n` +
          `📌 گزارش کد: \`${report.trackingCode}\` (${report.neighborhood})\n` +
          `━━━━━━━━━━━━━━━━━━━━\n` +
          `${text || '📎 فایل پیوست از سوی تحریریه ارسال گردید.'}\n` +
          `━━━━━━━━━━━━━━━━━━━━\n` +
          `✍️ پاسخگو: هیئت تحریریه کازرون‌خبر`;

        await this.hub.sendPlatformMessage(report.author.platform, report.author.platformUserId, {
          text: directMsg,
        });

        if (media && report.author.platform === Platform.BALE) {
          await this.hub.sendMediaToBale(
            report.author.platformUserId,
            media,
            `📎 پیوست تحریریه برای پرونده ${report.trackingCode}`,
          );
        }

        await this.prisma.reportAuditLog.create({
          data: {
            reportId: report.id,
            fromStatus: report.status,
            toStatus: report.status,
            action: 'EDITORIAL_CUSTOM_REPLY',
            note: `پاسخ دبیر (${editorName}): ${text || 'ارسال فایل'}`,
          },
        });

        if (session.editorialCardMessageId) {
          const cards = this.ui.renderEditorialDossierCard(
            report,
            report.author,
            report.attachments.length,
            '💬 پاسخ تحریریه برای شهروند ارسال شد',
            editorName,
            text || 'ارسال فایل پیوست',
          );
          await this.hub.editEditorialCard(
            platform,
            chatId,
            session.editorialCardMessageId,
            cards.baleText,
            cards.baleKeyboard,
          );
        }

        await this.hub.sendPlatformMessage(platform, chatId, {
          text: `⚡ پاسخ همکار گرامی «${editorName}» به شهروند (پرونده ${report.trackingCode}) ارسال گردید.`,
        });
      }

      await this.sessionService.clearSession(platform, userId);
      return;
    }

    if (session.step === 'AWAITING_EDITORIAL_WALL_EDIT' && session.editorialTargetReportId && text) {
      const updated = await this.prisma.citizenReport.update({
        where: { id: session.editorialTargetReportId },
        data: { editedWallText: text },
        include: { author: true, attachments: true },
      });

      if (session.editorialCardMessageId) {
        const cards = this.ui.renderEditorialDossierCard(
          updated,
          updated.author,
          updated.attachments.length,
          '✏️ متن تالار ویرایش شد',
          editorName,
        );
        await this.hub.editEditorialCard(
          platform,
          chatId,
          session.editorialCardMessageId,
          cards.baleText,
          cards.baleKeyboard,
        );
      }

      await this.sessionService.clearSession(platform, userId);
      await this.hub.sendPlatformMessage(platform, chatId, {
        text: `⚡ متن نمایشی پرونده [${updated.trackingCode}] در تالار مطالبات توسط «${editorName}» ویرایش گردید.`,
      });
      return;
    }

    if (session.step === 'AWAITING_EDITORIAL_SECRET_NOTE' && session.editorialTargetReportId && text) {
      const updated = await this.prisma.citizenReport.update({
        where: { id: session.editorialTargetReportId },
        data: { editorialNotes: `${editorName}: ${text}` },
        include: { author: true, attachments: true },
      });

      if (session.editorialCardMessageId) {
        const cards = this.ui.renderEditorialDossierCard(
          updated,
          updated.author,
          updated.attachments.length,
          '🏛 پاسخ رسمی / یادداشت ثبت شد',
          editorName,
        );
        await this.hub.editEditorialCard(
          platform,
          chatId,
          session.editorialCardMessageId,
          cards.baleText,
          cards.baleKeyboard,
        );
      }

      await this.sessionService.clearSession(platform, userId);
      await this.hub.sendPlatformMessage(platform, chatId, {
        text: `🏛 پاسخ رسمی دستگاه / یادداشت تحریریه روی پرونده [${updated.trackingCode}] ثبت شد و در تالار مطالبات قابل مشاهده است.`,
      });
      return;
    }

    if (session.step === 'AWAITING_EDITORIAL_DOC_REQUEST' && session.editorialTargetAppId && text) {
      const app = await this.prisma.reporterApplication.update({
        where: { id: session.editorialTargetAppId },
        data: {
          requestedDocs: text,
          reviewedBy: editorName,
        },
        include: { user: true },
      });

      await this.sessionService.clearSession(platform, userId);

      if (app.user?.platformUserId) {
        await this.hub.sendPlatformMessage(
          app.user.platform,
          app.user.platformUserId,
          this.ui.buildPlatformPayload(
            app.user.platform,
            `📩 *پیام هیئت تحریریه «کازرون‌خبر» (بخش همکاری و خبرنگاری)*\n` +
              `━━━━━━━━━━━━━━━━━━━━\n` +
              `همشهری گرامی *${app.fullName}*؛\n` +
              `📌 «${text}»`,
            [[{ text: '✉️ ارسال پاسخ به سردبیر و تحریریه', callback_data: 'v35|chief_msg|start' }]],
          ),
        );
      }

      await this.hub.sendPlatformMessage(platform, chatId, {
        text: `⚡ پیام شما توسط ربات برای متقاضی همکاری (${app.fullName}) ارسال گردید.`,
      });
      return;
    }

    // دستور راهنمای کامل (/help یا /راهنما)
    if (text === '/help' || text === '/راهنما' || text === 'راهنما' || text === 'دستورات') {
      await this.sendEditorialHelpGuide(platform, chatId);
      return;
    }

    // دستور مانیتورینگ (/stats یا آمار)
    if (text === '/stats' || text === 'آمار' || text === 'مانیتورینگ') {
      await this.sendFiveHourMonitoringReport(chatId);
      return;
    }

    if (text === '/panel' || text === 'پنل' || text === 'پیشخوان') {
      await this.sendEditorialControlPanel(platform, chatId);
      return;
    }

    if (text.startsWith('/clean') || text.startsWith('پاکسازی')) {
      const targetText =
        text.replace(/^(\/clean|پاکسازی)\s*/i, '') ||
        msg.reply_to_message?.text ||
        msg.reply_to_message?.caption ||
        '';
      if (targetText) {
        const cleaned = rebrandChannelPost(targetText);
        await this.hub.sendPlatformMessage(platform, chatId, {
          text: `✨ *پست پاکسازی‌شده با امضای @kazerun_khabar:*\n\n${cleaned}`,
        });
        return;
      }
    }

    if (text === '/morning' || text === 'پیک صبحگاهی') {
      await this.hub.sendPlatformMessage(platform, chatId, {
        text: '🌅 در حال آماده‌سازی و ارسال «پیک صبحگاهی کازرون‌خبر» (آب‌وهوا + مناسبت‌های امروز) به تمامی مخاطبان...',
      });
      const res = await this.broadcastMorningDigestToAllUsers();
      await this.hub.sendPlatformMessage(platform, chatId, {
        text: `✅ پیک صبحگاهی امروز (${toPersianDigits(res.eventCount)} مناسبت + گزارش آب‌وهوا) با موفقیت برای *${toPersianDigits(res.sentCount)} مخاطب* در بله و روبیکا ارسال شد.`,
      });
      return;
    }

    // دستور تعریف پروژه جدید برای تالار پروژه‌های باز تحریریه: /project عنوان | نقش | پاداش
    if (text.startsWith('/project ')) {
      const raw = text.replace(/^\/project\s+/i, '').trim();
      const [titlePart, rolePart, rewardPart] = raw.split('|').map((s) => s.trim());
      if (titlePart) {
        const prjCode = `PRJ-${Math.floor(100 + Math.random() * 900)}`;
        await this.prisma.editorialOpenProject.create({
          data: {
            projectCode: prjCode,
            title: titlePart.slice(0, 240),
            description: titlePart,
            roleNeeded: rolePart || 'عکاس، تصویربردار یا تدوین‌گر',
            rewardPoints: Number(rewardPart) || 60,
            status: 'OPEN',
          },
        });
        await this.hub.sendPlatformMessage(platform, chatId, {
          text: `✅ پروژه جدید \`${prjCode}\` («${titlePart}») در تالار پروژه‌های باز تحریریه ثبت شد و داوطلبان می‌توانند اعلام آمادگی کنند.`,
        });
      }
      return;
    }

    // دستور ارسال کارت دعوت نشست خبری به تمام خبرنگاران افتخاری: /invite موضوع و زمان نشست
    if (text.startsWith('/invite ')) {
      const eventDetails = text.replace(/^\/invite\s+/i, '').trim();
      const reporters = await this.prisma.user.findMany({
        where: { role: UserRole.REPORTER, isActive: true },
      });
      let sent = 0;
      for (const rep of reporters) {
        if (!rep.platformUserId) continue;
        const inviteCard =
          `┏━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓\n` +
          `   🎫 *کارت دعوت رسمی پوشش رویداد خبری*\n` +
          `      *رسانه مردمی «کازرون‌خبر»*\n` +
          `┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛\n` +
          `👤 *همکار گرامی:* ${rep.fullName}\n` +
          `📌 *موضوع و زمان رویداد:*\n«${eventDetails}»\n` +
          `━━━━━━━━━━━━━━━━━━━━\n` +
          `بدین‌وسیله از شما دعوت می‌شود به عنوان نماینده و خبرنگار افتخاری «کازرون‌خبر» جهت پوشش خبری و تصویری در این رویداد حضور به عمل آورید.`;
        await this.hub.sendPlatformMessage(rep.platform, rep.platformUserId, { text: inviteCard });
        sent++;
      }
      await this.hub.sendPlatformMessage(platform, chatId, {
        text: `🎫 کارت دعوت رسمی پوشش رویداد برای *${toPersianDigits(sent)} خبرنگار افتخاری* ارسال گردید.`,
      });
      return;
    }

    if (text.startsWith('/event ')) {
      const raw = text.replace(/^\/event\s+/i, '').trim();
      const [leftPart, descPart] = raw.split('|').map((s) => s.trim());
      const tokens = leftPart.split(/\s+/);
      const day = Number(tokens[0]) || getCurrentShamsiDate().day;
      const month = Number(tokens[1]) || getCurrentShamsiDate().month;
      const title = tokens.slice(2).join(' ') || 'مناسبت تقویم کازرون';
      const description = descPart || title;

      await this.prisma.kazerunCalendarEvent.upsert({
        where: { month_day_title: { month, day, title } },
        update: { description, isApproved: true },
        create: { day, month, title, description, isApproved: true, submittedBy: editorName },
      });

      await this.hub.sendPlatformMessage(platform, chatId, {
        text:
          `✅ *مناسبت جدید در «تقویم شطرنجی کازرون» ثبت شد:*\n` +
          `📅 تاریخ: ${toPersianDigits(day)} ${SHAMSI_MONTH_NAMES[month] || month}\n` +
          `📌 عنوان: *${title}*`,
      });
      return;
    }

    if (text === '/crisis' || text === 'حالت بحران') {
      this.crisisMode = !this.crisisMode;
      await this.hub.sendPlatformMessage(platform, chatId, {
        text: this.crisisMode
          ? '🚨 *حالت بحران شهری و امداد فوری توسط سردبیر فعال شد!*'
          : '🟢 حالت بحران شهری غیرفعال شد و ربات به وضعیت عادی بازگشت.',
      });
      return;
    }

    if (text === '/pending' || text === 'صف بررسی' || text === '/today') {
      await this.sendQuickPendingReports(platform, chatId);
      return;
    }

    // تلخیص ۳ بولتی با هوش مصنوعی (/ai متن)
    if (text.startsWith('/ai ') || text.startsWith('تلخیص ')) {
      const raw = text.replace(/^(\/ai|تلخیص)\s+/i, '').trim() || msg.reply_to_message?.text || '';
      const summary = await this.aiService.summarizePRTextToThreeBullets(raw);
      await this.hub.sendPlatformMessage(platform, chatId, { text: summary });
      return;
    }

    // افزودن به صف انتشار زمان‌بندی‌شده (/queue متن)
    if (text.startsWith('/queue ')) {
      const postBody = text.replace(/^\/queue\s+/i, '').trim();
      if (postBody) {
        const count = await this.sessionService.enqueueScheduledPost(postBody);
        await this.hub.sendPlatformMessage(platform, chatId, {
          text: `⏰ خبر جدید به *صف انتشار زمان‌بندی‌شده* اضافه شد. (تعداد اخبار در صف: *${toPersianDigits(count)} مورد*)`,
        });
      }
      return;
    }

    if (text === '/queues' || text === 'صف انتشار') {
      const qList = await this.sessionService.getScheduledQueueList();
      const lines =
        qList.length > 0
          ? qList.map((item, idx) => `${toPersianDigits(idx + 1)}. [${item.id}] ${item.text.slice(0, 90)}...`).join('\n')
          : 'صف انتشار زمان‌بندی‌شده هم‌اکنون خالی است.';
      await this.hub.sendPlatformMessage(platform, chatId, {
        text: `🕒 *لیست اخبار موجود در صف انتشار خودکار:*\n━━━━━━━━━━━━━━━━━━━━\n${lines}`,
      });
      return;
    }

    // دفترچه یادداشت دبیران (/note و /notes)
    if (text.startsWith('/note ')) {
      const noteText = text.replace(/^\/note\s+/i, '').trim();
      if (noteText) {
        await this.sessionService.addEditorialNote(`${editorName}: ${noteText}`);
        await this.hub.sendPlatformMessage(platform, chatId, {
          text: `📝 یادداشت شما در *دفترچه هماهنگی دبیران* ثبت شد.`,
        });
      }
      return;
    }

    if (text === '/notes' || text === 'یادداشت ها') {
      const notes = await this.sessionService.getEditorialNotes();
      await this.hub.sendPlatformMessage(platform, chatId, {
        text:
          `📒 *دفترچه یادداشت و هماهنگی سوژه‌های دبیران تحریریه:*\n━━━━━━━━━━━━━━━━━━━━\n` +
          (notes.length > 0 ? notes.join('\n') : 'هنوز یادداشتی ثبت نشده است. با دستور /note ثبت کنید.'),
      });
      return;
    }

    // مدیریت لیست سیاه کاربران مزاحم (/ban و /unban)
    if (text.startsWith('/ban ')) {
      const targetId = text.replace(/^\/ban\s+/i, '').trim();
      if (targetId) {
        await this.sessionService.setUserBan(targetId, true);
        await this.hub.sendPlatformMessage(platform, chatId, {
          text: `🚫 کاربر با شناسه \`${targetId}\` در تمام درگاه‌های ربات مسدود (Ban) شد.`,
        });
      }
      return;
    }

    if (text.startsWith('/unban ')) {
      const targetId = text.replace(/^\/unban\s+/i, '').trim();
      if (targetId) {
        await this.sessionService.setUserBan(targetId, false);
        await this.hub.sendPlatformMessage(platform, chatId, {
          text: `🟢 مسدودیت کاربر \`${targetId}\` رفع گردید.`,
        });
      }
      return;
    }

    // ارسال اطلاعیه همگانی با پیش‌نمایش و تایید دومرحله‌ای (/broadcast متن)
    if (text.startsWith('/broadcast ')) {
      const bText = text.replace(/^\/broadcast\s+/i, '').trim();
      if (bText) {
        await this.sessionService.redis.set('kz:v7:pending_broadcast', bText, 'EX', 1800).catch(() => {});
        await this.hub.sendPlatformMessage(platform, chatId, {
          text:
            `📢 *پیش‌نمایش اطلاعیه همگانی (نیازمند تایید نهایی):*\n` +
            `━━━━━━━━━━━━━━━━━━━━\n` +
            `${bText}\n` +
            `━━━━━━━━━━━━━━━━━━━━\n` +
            `آیا از ارسال این اطلاعیه به تمامی اعضای ربات در بله و تلگرام اطمینان دارید؟`,
          replyMarkup: {
            inline_keyboard: [
              [{ text: '✅ بله، تایید و ارسال همگانی شود', callback_data: 'v35|ed_confirm_broadcast|now' }],
            ],
          },
        });
      }
      return;
    }

    if (text.startsWith('/letter ')) {
      const code = text.replace('/letter ', '').trim().toUpperCase();
      const report = await this.prisma.citizenReport.findUnique({ where: { trackingCode: code } });
      if (report) await this.sendOfficialLetter(platform, chatId, report);
    }
  }

  private async sendEditorialControlPanel(platform: Platform, chatId: string) {
    const total = await this.prisma.citizenReport.count();
    const pending = await this.prisma.citizenReport.count({ where: { status: ReportStatus.SUBMITTED } });
    const onWall = await this.prisma.citizenReport.count({ where: { status: ReportStatus.APPROVED_FOR_PUBLISH } });
    const resolved = await this.prisma.citizenReport.count({ where: { status: ReportStatus.RESOLVED } });
    const repApps = await this.prisma.reporterApplication.count({
      where: { status: ReporterApplicationStatus.PENDING },
    });
    const calCount = await this.prisma.kazerunCalendarEvent.count({ where: { isApproved: true } });
    const activeUsers = await this.prisma.user.count({ where: { isActive: true } });

    await this.hub.sendPlatformMessage(platform, chatId, {
      text:
        `🎛 *پیشخوان فرماندهی و مدیریت تحریریه «کازرون‌خبر» (نسخه v8.0 Clean)*\n` +
        `📅 تاریخ امروز: ${getCurrentShamsiDate().formatted}\n` +
        `━━━━━━━━━━━━━━━━━━━━\n` +
        `👥 مخاطبان عضو ربات (بله و روبیکا): *${toPersianDigits(activeUsers)} نفر*\n` +
        `📥 کل گزارش‌های دریافتی: *${toPersianDigits(total)}* (🟡 در صف: *${toPersianDigits(pending)}*)\n` +
        `🌐 فعال در تالار مطالبات: *${toPersianDigits(onWall)}* | 🎉 حل‌شده: *${toPersianDigits(resolved)}*\n` +
        `🎖 متقاضیان جدید خبرنگاری و تدوین: *${toPersianDigits(repApps)}*\n` +
        `📅 وقایع تقویم شطرنجی: *${toPersianDigits(calCount)} واقعه مستند*\n` +
        `🚨 وضعیت بحران شهری: *${this.crisisMode ? 'فعال 🔴' : 'عادی 🟢'}*`,
      replyMarkup: {
        inline_keyboard: [
          [
            { text: '📊 گزارش کامل مانیتورینگ ۵ ساعته', callback_data: 'v35|ed_refresh_monitor|0' },
            { text: '📥 خروجی اکسل (CSV) آمار', callback_data: 'v35|ed_export_csv|0' },
          ],
          [
            { text: '⚡ ۵ گزارش آخر صف بررسی', callback_data: 'v35|ed_quick_pending|0' },
            { text: '🏛 مدیریت و حذف مطالبات تالار', callback_data: 'v35|ed_wall_console|0' },
          ],
          [
            { text: '🌅 ارسال فوری پیک صبحگاهی', callback_data: 'v35|ed_send_morning|0' },
            { text: '📖 راهنمای کامل دستورات (/help)', callback_data: 'v35|ed_show_help|0' },
          ],
          [
            { text: '🏛 فیلتر شهرداری', callback_data: 'v35|ed_filter_org|0' },
            { text: '💧 فیلتر آبفا', callback_data: 'v35|ed_filter_org|1' },
            { text: '⚡ فیلتر برق', callback_data: 'v35|ed_filter_org|2' },
          ],
          [
            {
              text: this.crisisMode ? '🟢 خاموش کردن حالت بحران' : '🚨 فعال‌سازی حالت بحران شهری',
              callback_data: 'v35|ed_toggle_crisis|now',
            },
          ],
        ],
      },
    });
  }

  private async sendQuickPendingReports(platform: Platform, chatId: string) {
    const list = await this.prisma.citizenReport.findMany({
      where: { status: ReportStatus.SUBMITTED },
      include: { author: true, attachments: true },
      orderBy: { createdAt: 'desc' },
      take: 5,
    });

    if (list.length === 0) {
      await this.hub.sendPlatformMessage(platform, chatId, {
        text: '✅ هم‌اکنون هیچ گزارش بررسی‌نشده‌ای در صف انتظار وجود ندارد.',
      });
      return;
    }

    for (const r of list) {
      const card = this.ui.renderEditorialDossierCard(
        r,
        r.author,
        r.attachments.length,
        '🟡 در صف بررسی (فراخوانی آنی)',
      );
      await this.hub.sendPlatformMessage(platform, chatId, {
        text: card.baleText,
        replyMarkup: card.baleKeyboard,
      });
    }
  }

  private async sendEditorialWallManagementConsole(platform: Platform, chatId: string) {
    const wallItems = await this.prisma.citizenReport.findMany({
      where: {
        status: {
          in: [
            ReportStatus.APPROVED_FOR_PUBLISH,
            ReportStatus.ASSIGNED_TO_REPORTER,
            ReportStatus.AWAITING_AUTHORITY,
          ],
        },
      },
      orderBy: [{ isPinnedGolden: 'desc' }, { upvoteCount: 'desc' }, { createdAt: 'desc' }],
      take: 8,
    });

    if (wallItems.length === 0) {
      await this.hub.sendPlatformMessage(platform, chatId, {
        text: 'ℹ️ در حال حاضر هیچ مطالبه‌ای روی تالار عمومی فعال نیست.',
      });
      return;
    }

    const rows: Array<Array<{ text: string; callback_data: string }>> = [];
    for (const item of wallItems) {
      rows.push([
        {
          text: `🗑 حذف [${item.trackingCode}] (${item.neighborhood} - 👍${toPersianDigits(item.upvoteCount)})`,
          callback_data: `v35|ed_unwall|${item.id}`,
        },
        {
          text: `✏️ ویرایش متن`,
          callback_data: `v35|ed_edittext|${item.id}`,
        },
      ]);
    }

    await this.hub.sendPlatformMessage(platform, chatId, {
      text:
        `🏛 *پیشخوان مدیریت لحظه‌ای تالار مطالبات محلات*\n` +
        `برای حذف فوری هر مطالبه از تالار یا ویرایش متن آن، روی دکمه مربوطه کلیک کنید:`,
      replyMarkup: { inline_keyboard: rows },
    });
  }

  private async sendOfficialLetter(platform: Platform, chatId: string, report: any) {
    const letter =
      `┏━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓\n` +
      `   📄 *بیانیه و نامه رسمی پیگیری مطالبات مردمی*\n` +
      `      *رسانه مستقل «کازرون‌خبر»*\n` +
      `┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛\n` +
      `📅 تاریخ صدور: ${this.ui.getPersianTime()}\n` +
      `🔢 شماره ثبت دبیرخانه: \`${report.trackingCode}\`\n` +
      `━━━━━━━━━━━━━━━━━━━━\n` +
      `*بسمه تعالی*\n` +
      `*ریاست محترم ${report.targetOrganization || 'دستگاه اجرایی مربوطه'} شهرستان کازرون*\n` +
      `*موضوع:* ابلاغ رسمی مطالبه اهالی محترم «${report.neighborhood}»\n\n` +
      `با سلام و تحیت؛\n` +
      `احتراماً به استحضار می‌رساند جمعی از شهروندان ساکن محدوده «${report.neighborhood}» با ثبت پرونده مستند در سامانه مطالبات مردمی رسانه «کازرون‌خبر» (با همراهی و امضای دیجیتال *${toPersianDigits(report.upvoteCount)} نفر* از اهالی)، خواستار رسیدگی فوری به موضوع ذیل در مهلت قانونی شده‌اند:\n\n` +
      `📌 *«${report.editedWallText || report.rawText}»*\n\n` +
      `مستدعی است دستور فرمایید کارشناسان مربوطه ضمن بررسی میدانی و اقدام مقتضی، نتیجه و زمان‌بندی رفع مشکل را جهت تنویر افکار عمومی و درج در پرونده به این رسانه اعلام نمایند.\n\n` +
      `✍️ *با تجدید احترام — میز پیگیری و مطالبه‌گری «کازرون‌خبر»*\n` +
      `${KAZERUN_SLOGAN}`;

    await this.hub.sendPlatformMessage(platform, chatId, { text: letter });
  }

  private async handleEditorialAction(
    platform: Platform,
    chatId: string,
    messageId: string,
    actorUserId: string,
    actorName: string,
    action: string,
    param: string,
    callbackQueryId?: string,
  ) {
    if (action === 'ed_confirm_broadcast') {
      let bText = '';
      try {
        bText = (await this.sessionService.redis.get('kz:v7:pending_broadcast')) || '';
      } catch {}
      if (!bText) {
        await this.hub.answerCallbackQuery(platform, callbackQueryId || '', '⚠️ متن اطلاعیه منقضی شده است.');
        return;
      }
      await this.hub.answerCallbackQuery(platform, callbackQueryId || '', '🚀 در حال ارسال اطلاعیه همگانی...');
      const users = await this.prisma.user.findMany({
        where: { isActive: true, platform: { in: [Platform.BALE, Platform.TELEGRAM] } },
        select: { platform: true, platformUserId: true },
      });
      let sent = 0;
      for (const u of users) {
        if (!u.platformUserId) continue;
        const ok = await this.hub.sendPlatformMessage(u.platform, u.platformUserId, {
          text: `📢 *اطلاعیه مهم «کازرون‌خبر»*\n━━━━━━━━━━━━━━━━━━━━\n${bText}`,
        });
        if (ok) sent++;
      }
      await this.hub.sendPlatformMessage(platform, chatId, {
        text: `✅ اطلاعیه همگانی با تایید «${actorName}» برای *${toPersianDigits(sent)} مخاطب* در بله و تلگرام ارسال شد.`,
      });
      return;
    }

    if (action === 'ed_refresh_monitor') {
      await this.hub.answerCallbackQuery(platform, callbackQueryId || '', '📊 در حال بروزرسانی گزارش مانیتورینگ...');
      await this.sendFiveHourMonitoringReport(chatId);
      return;
    }

    if (action === 'ed_export_csv') {
      await this.hub.answerCallbackQuery(platform, callbackQueryId || '', '📥 در حال تولید فایل اکسل (CSV)...');
      await this.exportMonitoringCsvToEditorial(chatId);
      return;
    }

    if (action === 'ed_show_help') {
      await this.hub.answerCallbackQuery(platform, callbackQueryId || '', '📖 نمایش راهنمای کامل دستورات...');
      await this.sendEditorialHelpGuide(platform, chatId);
      return;
    }

    if (action === 'ed_open_panel') {
      await this.sendEditorialControlPanel(platform, chatId);
      return;
    }

    if (action === 'ed_quick_pending') {
      await this.hub.answerCallbackQuery(platform, callbackQueryId || '', '⚡ فراخوانی ۵ گزارش آخر صف...');
      await this.sendQuickPendingReports(platform, chatId);
      return;
    }

    if (action === 'ed_wall_console') {
      await this.hub.answerCallbackQuery(platform, callbackQueryId || '', '🏛 باز کردن پیشخوان مدیریت تالار...');
      await this.sendEditorialWallManagementConsole(platform, chatId);
      return;
    }

    if (action === 'ed_send_morning') {
      await this.hub.answerCallbackQuery(platform, callbackQueryId || '', '🌅 در حال ارسال پیک صبحگاهی به مخاطبان...');
      const res = await this.broadcastMorningDigestToAllUsers();
      await this.hub.sendPlatformMessage(platform, chatId, {
        text: `✅ پیک صبحگاهی (آب‌وهوای امروز + ${toPersianDigits(res.eventCount)} واقعه تقویم کازرون) توسط «${actorName}» برای *${toPersianDigits(res.sentCount)} مخاطب* ارسال شد.`,
      });
      return;
    }

    if (action === 'ed_toggle_crisis') {
      this.crisisMode = !this.crisisMode;
      await this.hub.answerCallbackQuery(platform, callbackQueryId || '', 'وضعیت بحران تغییر کرد');
      await this.sendEditorialControlPanel(platform, chatId);
      return;
    }

    if (action === 'cal_approve') {
      const ev = await this.prisma.kazerunCalendarEvent.update({
        where: { id: param },
        data: { isApproved: true },
      });
      await this.hub.answerCallbackQuery(platform, callbackQueryId || '', '✅ مناسبت در تقویم کازرون ثبت شد');
      await this.hub.sendPlatformMessage(platform, chatId, {
        text: `✅ واقعه «${ev.title}» توسط «${actorName}» تایید و به تقویم کازرون اضافه شد.`,
      });
      return;
    }

    if (action === 'cal_reject') {
      await this.prisma.kazerunCalendarEvent.delete({ where: { id: param } }).catch(() => {});
      await this.hub.answerCallbackQuery(platform, callbackQueryId || '', '❌ مناسبت حذف شد');
      return;
    }

    if (action === 'ed_filter_org') {
      const orgName = KAZERUN_ORGANIZATIONS[Number(param)] || '';
      const list = await this.prisma.citizenReport.findMany({
        where: { targetOrganization: orgName },
        orderBy: { createdAt: 'desc' },
        take: 6,
      });
      if (list.length === 0) {
        await this.hub.sendPlatformMessage(platform, chatId, {
          text: `ℹ️ گزارشی برای «${orgName}» یافت نشد.`,
        });
        return;
      }
      const lines = list.map((r, i) => `${toPersianDigits(i + 1)}. [${r.trackingCode}] 📍 ${r.neighborhood} (${r.status})`);
      await this.hub.sendPlatformMessage(platform, chatId, {
        text: `📂 *فیلتر پرونده‌های «${orgName}»:*\n\n${lines.join('\n')}`,
      });
      return;
    }

    // اکشن‌های مربوط به خبرنگاران، امتیازدهی کیفی و کارت دعوت نشست خبری
    if (action.startsWith('rep_')) {
      if (action === 'rep_rate') {
        const [uId, starsStr] = param.split('_');
        const stars = Number(starsStr) || 5;
        const targetUser = await this.prisma.user.update({
          where: { id: uId },
          data: {
            reporterRatingSum: { increment: stars },
            reporterRatingCount: { increment: 1 },
            reputationScore: { increment: 15 },
          },
        });
        await this.hub.answerCallbackQuery(platform, callbackQueryId || '', `⭐ امتیاز ۵ ستاره برای ${targetUser.fullName} ثبت شد!`);
        if (targetUser.platformUserId) {
          await this.hub.sendPlatformMessage(targetUser.platform, targetUser.platformUserId, {
            text: `🌟 *تقدیر سردبیر «کازرون‌خبر» از شما!*\nسردبیر تحریریه به کیفیت همکاری و تولید محتوای شما امتیاز کامل *۵ از ۵ ستاره (⭐⭐⭐⭐⭐)* و +۱۵ امتیاز تشویقی اعطا نمود.`,
          });
        }
        return;
      }

      if (action === 'rep_invite') {
        const targetUser = await this.prisma.user.findUnique({ where: { id: param } });
        if (!targetUser || !targetUser.platformUserId) return;
        await this.hub.answerCallbackQuery(platform, callbackQueryId || '', '🎫 کارت دعوت رسمی ارسال شد!');
        await this.hub.sendPlatformMessage(targetUser.platform, targetUser.platformUserId, {
          text:
            `┏━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓\n` +
            `   🎫 *کارت دعوت رسمی پوشش رویداد خبری*\n` +
            `      *رسانه مردمی «کازرون‌خبر»*\n` +
            `┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛\n` +
            `👤 *همکار گرامی:* ${targetUser.fullName}\n` +
            `🆔 *کد مجوز پوشش:* \`INV-${Date.now().toString().slice(-4)}\`\n` +
            `━━━━━━━━━━━━━━━━━━━━\n` +
            `از شما دعوت می‌شود به عنوان نماینده و همکار رسانه‌ای «کازرون‌خبر» جهت پوشش خبری و تصویری رویداد پیش رو با هماهنگی میز سردبیری حضور به عمل آورید.`,
        });
        await this.hub.sendPlatformMessage(platform, chatId, {
          text: `🎫 کارت دعوت پوشش رویداد توسط «${actorName}» برای «${targetUser.fullName}» ارسال گردید.`,
        });
        return;
      }

      const app = await this.prisma.reporterApplication.findUnique({
        where: { id: param },
        include: { user: true },
      });
      if (!app) return;

      if (action === 'rep_reqdocs') {
        await this.hub.answerCallbackQuery(platform, callbackQueryId || '', '💬 متن پیام به متقاضی را بنویسید');
        await this.sessionService.saveSession(platform, actorUserId, {
          step: 'AWAITING_EDITORIAL_DOC_REQUEST',
          editorialTargetAppId: app.id,
          editorialCardMessageId: messageId,
          reportDraft: { attachments: [] },
        });
        await this.hub.sendPlatformMessage(platform, chatId, {
          text: `💬 همکار گرامی «${actorName}»؛ لطفاً پیامی که مایلید برای «${app.fullName}» ارسال شود را بنویسید:`,
        });
        return;
      }

      if (action === 'rep_approve') {
        const updatedUser = await this.prisma.user.update({
          where: { id: app.userId },
          data: {
            role: UserRole.REPORTER,
            specialty: app.specialty,
            reputationScore: { increment: 40 },
          },
        });

        const updatedApp = await this.prisma.reporterApplication.update({
          where: { id: app.id },
          data: { status: ReporterApplicationStatus.APPROVED, reviewedBy: actorName },
        });

        await this.hub.answerCallbackQuery(
          platform,
          callbackQueryId || '',
          '✅ عضویت در تیم خبرنگاران و تولید محتوا تایید شد!',
        );
        const card = this.ui.renderReporterApplicationCard(
          updatedApp,
          updatedUser,
          `✅ تایید شده در تیم تحریریه و تولید محتوا`,
          actorName,
        );
        await this.hub.editEditorialCard(platform, chatId, messageId, card.text, card.keyboard);

        if (updatedUser.platformUserId) {
          await this.hub.sendPlatformMessage(
            updatedUser.platform,
            updatedUser.platformUserId,
            this.ui.buildPlatformPayload(
              updatedUser.platform,
              `🌺 *همشهری گرامی ${updatedUser.fullName || ''}؛ به خانواده بزرگ خبرنگاران و تولیدکنندگان محتوای «کازرون‌خبر» خوش آمدید!*\n` +
                `━━━━━━━━━━━━━━━━━━━━\n` +
                `درخواست همکاری شما توسط هیئت تحریریه تایید شد (+۴۰ امتیاز). اکنون می‌توانید به خط ویژه ارسال مستقیم خبر و تالار پروژه‌های باز تحریریه دسترسی داشته باشید:`,
              [
                [{ text: '⚡ ارسال مستقیم خبر و محتوا به سردبیر', callback_data: 'v35|vip_express|start' }],
                [{ text: '📂 مشاهده پروژه‌های باز تحریریه', callback_data: 'v35|open_projects|list' }],
                [{ text: '🏠 منوی اصلی', callback_data: 'v35|cancel|now' }],
              ],
            ),
          );
        }
        return;
      }

      if (action === 'rep_reject') {
        const updatedApp = await this.prisma.reporterApplication.update({
          where: { id: app.id },
          data: { status: ReporterApplicationStatus.REJECTED, reviewedBy: actorName },
        });
        await this.hub.answerCallbackQuery(platform, callbackQueryId || '', '❌ درخواست بسته شد');
        const card = this.ui.renderReporterApplicationCard(updatedApp, app.user, '❌ بسته شده', actorName);
        await this.hub.editEditorialCard(platform, chatId, messageId, card.text, card.keyboard);
        return;
      }
    }

    // اکشن‌های پرونده گزارش مردمی
    const reportId = param;
    const report = await this.prisma.citizenReport.findUnique({
      where: { id: reportId },
      include: { author: true, attachments: true, upvotes: { include: { user: true } } },
    });
    if (!report) return;

    const lockCheck = await this.sessionService.acquireEditorialLock(report.id, actorName);
    if (lockCheck.locked) {
      await this.hub.answerCallbackQuery(
        platform,
        callbackQueryId || '',
        `⏳ همکار گرامی «${lockCheck.holder}» هم‌اکنون در حال اقدام روی این پرونده است.`,
      );
      return;
    }

    if (action === 'ed_crosspost') {
      const bodyToPost =
        `📢 *گزارش و مطالبه مردمی | ${report.neighborhood}*\n` +
        `🏛 مسئول رسیدگی: *${report.targetOrganization}*\n` +
        `━━━━━━━━━━━━━━━━━━━━\n` +
        `📝 ${report.editedWallText || report.rawText}\n` +
        `━━━━━━━━━━━━━━━━━━━━\n` +
        `🔑 کد پیگیری در ربات: \`${report.trackingCode}\``;
      const cp = await this.hub.crossPostOfficialNews(bodyToPost);
      await this.hub.answerCallbackQuery(platform, callbackQueryId || '', '📢 در کانال‌ها منتشر شد!');
      await this.hub.sendPlatformMessage(platform, chatId, {
        text: `📢 پرونده [${report.trackingCode}] توسط «${actorName}» به صورت همزمان (Cross-Post) منتشر شد (بله: ${cp.bale ? '✅' : '⚪'} | تلگرام: ${cp.telegram ? '✅' : '⚪'} | ایتا: ${cp.eitaa ? '✅' : '⚪'}).`,
      });
      return;
    }

    if (action === 'ed_field_verify') {
      const updated = await this.prisma.citizenReport.update({
        where: { id: report.id },
        data: {
          editorialNotes: `✅ راستی‌آزمایی و تایید شده توسط خبرنگار میدانی کازرون‌خبر (${actorName})`,
          status: ReportStatus.APPROVED_FOR_PUBLISH,
        },
      });
      await this.hub.answerCallbackQuery(platform, callbackQueryId || '', '✅ مهر تایید خبرنگار میدانی درج شد!');
      const cards = this.ui.renderEditorialDossierCard(
        updated,
        report.author,
        report.attachments.length,
        '✅ تایید شده توسط خبرنگار میدانی — فعال در تالار',
        actorName,
      );
      await this.hub.editEditorialCard(platform, chatId, messageId, cards.baleText, cards.baleKeyboard);
      return;
    }

    if (action === 'ed_ai_sum') {
      await this.hub.answerCallbackQuery(platform, callbackQueryId || '', '🤖 در حال تلخیص ۳ بولتی با هوش مصنوعی...');
      const summary = await this.aiService.summarizePRTextToThreeBullets(report.editedWallText || report.rawText);
      await this.hub.sendPlatformMessage(platform, chatId, {
        text: `🤖 *تلخیص هوشمند ۳ بولتی برای پرونده [${report.trackingCode}]:*\n\n${summary}`,
      });
      return;
    }

    if (action === 'ed_letter') {
      await this.hub.answerCallbackQuery(platform, callbackQueryId || '', '📄 بیانیه و نامه اداری صادر شد');
      await this.sendOfficialLetter(platform, chatId, report);
      return;
    }

    if (action === 'ed_stats') {
      await this.hub.answerCallbackQuery(platform, callbackQueryId || '', '📊 نمایش آمار پرونده');
      const avgStars =
        report.satisfactionVotes > 0
          ? (report.satisfactionSum / report.satisfactionVotes).toFixed(1)
          : 'ثبت نشده';
      await this.hub.sendPlatformMessage(platform, chatId, {
        text:
          `📊 *آمار زنده پرونده [${report.trackingCode}]:*\n` +
          `👁 تعداد بازدید در تالار: *${toPersianDigits(report.viewCount)}* مرتبه\n` +
          `👍 تعداد امضاهای اهالی (+۱): *${toPersianDigits(report.upvoteCount)}* از ۲۵ امضا\n` +
          `⭐ امتیاز رضایت مردمی از اقدام اداره: *${avgStars}*`,
      });
      return;
    }

    if (action === 'ed_reply') {
      await this.hub.answerCallbackQuery(platform, callbackQueryId || '', '✍️ متن یا فایل پاسخ را ارسال کنید');
      await this.sessionService.saveSession(platform, actorUserId, {
        step: 'AWAITING_EDITORIAL_CUSTOM_REPLY',
        editorialTargetReportId: report.id,
        editorialCardMessageId: messageId,
        reportDraft: { attachments: [] },
      });
      await this.hub.sendPlatformMessage(platform, chatId, {
        text: `✍️ همکار گرامی «${actorName}»؛ لطفاً متن پاسخ، عکس نامه اداری یا ویس جوابیه برای پرونده [${report.trackingCode}] را ارسال کنید تا مستقیماً به شهروند فرستاده شود:`,
      });
      return;
    }

    if (action === 'ed_edittext') {
      await this.hub.answerCallbackQuery(platform, callbackQueryId || '', '✏️ متن جدید تالار را بنویسید');
      await this.sessionService.saveSession(platform, actorUserId, {
        step: 'AWAITING_EDITORIAL_WALL_EDIT',
        editorialTargetReportId: report.id,
        editorialCardMessageId: messageId,
        reportDraft: { attachments: [] },
      });
      await this.hub.sendPlatformMessage(platform, chatId, {
        text: `✏️ همکار گرامی «${actorName}»؛ لطفاً متن ویرایش‌شده برای نمایش پرونده [${report.trackingCode}] در تالار مطالبات را بنویسید:`,
      });
      return;
    }

    if (action === 'ed_note') {
      await this.hub.answerCallbackQuery(platform, callbackQueryId || '', '🏛 پاسخ رسمی دستگاه / یادداشت تحریریه را بنویسید');
      await this.sessionService.saveSession(platform, actorUserId, {
        step: 'AWAITING_EDITORIAL_SECRET_NOTE',
        editorialTargetReportId: report.id,
        editorialCardMessageId: messageId,
        reportDraft: { attachments: [] },
      });
      await this.hub.sendPlatformMessage(platform, chatId, {
        text: `🏛 همکار گرامی «${actorName}»؛ متن *پاسخ رسمی دستگاه اجرایی* یا *یادداشت تحریریه* برای درج در ذیل پرونده [${report.trackingCode}] در تالار مطالبات را بنویسید:`,
      });
      return;
    }

    if (action === 'ed_golden') {
      const updated = await this.prisma.citizenReport.update({
        where: { id: report.id },
        data: {
          isPinnedGolden: !report.isPinnedGolden,
          status: ReportStatus.APPROVED_FOR_PUBLISH,
        },
      });
      await this.hub.answerCallbackQuery(platform, callbackQueryId || '', '🌟 وضعیت مطالبه طلایی هفته تغییر کرد');
      const cards = this.ui.renderEditorialDossierCard(
        updated,
        report.author,
        report.attachments.length,
        updated.isPinnedGolden ? '🌟 سنجاق شده به عنوان مطالبه طلایی هفته' : '🌐 فعال در تالار مطالبات',
        actorName,
      );
      await this.hub.editEditorialCard(platform, chatId, messageId, cards.baleText, cards.baleKeyboard);
      return;
    }

    let newStatus: ReportStatus = report.status;
    let statusBadge = '';
    let citizenMessage = '';

    if (action === 'ed_wall') {
      newStatus = ReportStatus.APPROVED_FOR_PUBLISH;
      statusBadge = '🌐 تایید شده — فعال در تالار مطالبات محلات';
      citizenMessage = `🌐 مژده! گزارش شما [${report.trackingCode}] مربوط به «${report.neighborhood}» توسط تحریریه کازرون‌خبر تایید شد و جهت جمع‌آوری امضای اهالی در «تالار مطالبات محلات» قرار گرفت.`;
    } else if (action === 'ed_unwall') {
      newStatus = ReportStatus.SUBMITTED;
      statusBadge = '🗑 حذف شده از تالار عمومی';
    } else if (action === 'ed_assign') {
      newStatus = ReportStatus.ASSIGNED_TO_REPORTER;
      statusBadge = '🟠 خبرنگار در محل — در دست پیگیری میدانی';
      citizenMessage = `🕵️ گزارش شما [${report.trackingCode}] توسط دبیر تحریریه (${actorName}) جهت پیگیری میدانی به خبرنگار کازرون‌خبر ارجاع گردید.`;
    } else if (action === 'ed_gov') {
      newStatus = ReportStatus.AWAITING_AUTHORITY;
      statusBadge = `🏛 ابلاغ رسمی به ${report.targetOrganization} (شمارش معکوس ۷ روزه SLA)`;
      citizenMessage = `🏛 مطالبه شما [${report.trackingCode}] رسماً توسط تحریریه کازرون‌خبر به «${report.targetOrganization}» ابلاغ شد و شمارش معکوس ۷ روزه قانونی آغاز گردید.`;
    } else if (action === 'ed_moreinfo') {
      newStatus = ReportStatus.NEED_MORE_INFO;
      statusBadge = '❓ نیازمند مستندات بیشتر';
      citizenMessage = `❓ تحریریه کازرون‌خبر برای پیگیری دقیق‌تر پرونده [${report.trackingCode}] نیاز به عکس یا توضیحات تکمیلی دارد.`;
    } else if (action === 'ed_reject') {
      newStatus = ReportStatus.REJECTED;
      statusBadge = '❌ بسته شده';
      citizenMessage = `ℹ️ گزارش [${report.trackingCode}] پس از بررسی بسته شد.`;
    } else if (action === 'ed_resolve') {
      newStatus = ReportStatus.RESOLVED;
      statusBadge = '🟢 به نتیجه رسید (مشکل حل شد + صدور لوح سپاس دیجیتال)';
    }

    await this.hub.answerCallbackQuery(platform, callbackQueryId || '', `⚡ ثبت شد: ${statusBadge}`);

    const updated = await this.prisma.citizenReport.update({
      where: { id: reportId },
      data: {
        status: newStatus,
        isPinnedGolden: action === 'ed_unwall' ? false : report.isPinnedGolden,
        auditLogs: {
          create: {
            fromStatus: report.status,
            toStatus: newStatus,
            action: `EDITORIAL_${action.toUpperCase()}`,
            note: `اقدام توسط ${actorName}: ${statusBadge}`,
          },
        },
      },
    });

    const cards = this.ui.renderEditorialDossierCard(
      updated,
      report.author,
      report.attachments.length,
      statusBadge,
      actorName,
    );

    await this.hub.editEditorialCard(platform, chatId, messageId, cards.baleText, cards.baleKeyboard);

    if (action === 'ed_resolve') {
      // صدور خودکار لوح سپاس دیجیتال برای مسئول پاسخگو
      const commendationCard =
        `┏━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓\n` +
        `   📜 *لوح سپاس و تقدیر مردمی دیجیتال*\n` +
        `      *رسانه مستقل و مردمی «کازرون‌خبر»*\n` +
        `┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛\n` +
        `🏛 *دستگاه اجرایی پاسخگو:* *${report.targetOrganization || 'مدیریت محترم شهری'}*\n` +
        `📍 *محله:* ${report.neighborhood} | 🔑 *پرونده:* \`${report.trackingCode}\`\n` +
        `━━━━━━━━━━━━━━━━━━━━\n` +
        `بدین‌وسیله به پاس اقدام شایسته، مسئولیت‌پذیری و رسیدگی بهنگام به مطالبه اهالی محترم «${report.neighborhood}»، این *لوح سپاس دیجیتال* از سوی شهروندان و هیئت تحریریه «کازرون‌خبر» تقدیم می‌گردد.\n\n` +
        `${KAZERUN_SLOGAN}`;

      await this.hub.sendPlatformMessage(platform, chatId, { text: commendationCard });

      if (report.author?.platformUserId) {
        await this.hub.sendPlatformMessage(
          report.author.platform,
          report.author.platformUserId,
          this.ui.buildPlatformPayload(
            report.author.platform,
            `🎉 *مژده! پیگیری‌های «کازرون‌خبر» به ثمر نشست*\n` +
              `━━━━━━━━━━━━━━━━━━━━\n` +
              `بر اساس اعلام «${report.targetOrganization}» و بررسی تحریریه، مشکل گزارش‌شده شما در «${report.neighborhood}» (کد \`${report.trackingCode}\`) برطرف شده و *لوح سپاس دیجیتال* نیز صادر گردیده است.\n\n` +
              `🔍 *راستی‌آزمایی میدانی توسط شما:*\nآیا تایید می‌کنید که این مشکل در محل واقعاً حل شده است؟`,
            [
              [{ text: '✅ بله، مشکل واقعاً حل شده است (+۵ امتیاز)', callback_data: `v35|verify_resolved|${report.id}` }],
              [{ text: '❌ خیر، هنوز حل نشده! (درخواست بازگشایی فوری)', callback_data: `v35|dispute_resolved|${report.id}` }],
            ],
          ),
        );
      }
      return;
    }

    if (citizenMessage && report.author?.platformUserId) {
      await this.hub.sendPlatformMessage(report.author.platform, report.author.platformUserId, {
        text: citizenMessage,
      });
    }
  }

  private async handleCitizenVerification(
    platform: Platform,
    chatId: string,
    userId: string,
    reportId: string,
    isConfirmed: boolean,
  ) {
    const report = await this.prisma.citizenReport.findUnique({ where: { id: reportId } });
    if (!report) return;

    if (isConfirmed) {
      const updatedUser = await this.prisma.user.update({
        where: { platform_platformUserId: { platform, platformUserId: userId } },
        data: { reputationScore: { increment: 5 } },
      });

      await this.hub.sendPlatformMessage(
        platform,
        chatId,
        this.ui.buildPlatformPayload(
          platform,
          `🏅 *سپاس از همراهی و مطالبه‌گری شما همشهری گرامی*\n` +
            `━━━━━━━━━━━━━━━━━━━━\n` +
            `تایید میدانی شما برای پرونده \`${report.trackingCode}\` (${report.neighborhood}) ثبت شد و ۵ امتیاز تشویقی به کارنامه شما افزوده گردید.`,
          [
            [
              { text: '⭐ ۱', callback_data: `v35|rate_org|${report.id}_1` },
              { text: '⭐⭐⭐ ۳', callback_data: `v35|rate_org|${report.id}_3` },
              { text: '⭐⭐⭐⭐⭐ ۵', callback_data: `v35|rate_org|${report.id}_5` },
            ],
            [{ text: '🏠 بازگشت به منوی اصلی', callback_data: 'v35|cancel|now' }],
          ],
        ),
      );
    } else {
      await this.prisma.citizenReport.update({
        where: { id: reportId },
        data: { status: ReportStatus.ASSIGNED_TO_REPORTER, urgency: UrgencyLevel.CRITICAL },
      });
      await this.hub.sendPlatformMessage(platform, chatId, {
        text: `🚨 گزارش شما ثبت شد و پرونده [${report.trackingCode}] با اولویت فوری مجدداً در میز تحریریه بازگشایی گردید.`,
      });
      if (this.hub.baleEditorialChatId) {
        await this.hub.sendPlatformMessage(Platform.BALE, this.hub.baleEditorialChatId, {
          text: `🔴 هشدار بازگشایی فوری پرونده [${report.trackingCode}]! شهروند اعلام کرد مشکل در «${report.neighborhood}» هنوز برطرف نشده است.`,
        });
      }
    }
  }

  private async showCommunityWallMenu(platform: Platform, chatId: string) {
    const text =
      `🌐 *تالار مطالبات محلات و پویش‌های امضای دیجیتال «کازرون‌خبر»*\n` +
      `${KAZERUN_SLOGAN}\n` +
      `━━━━━━━━━━━━━━━━━━━━\n` +
      `• روی هر مطالبه زمان‌سنج قانونی ۷ روزه (SLA) پاسخگویی اداره نمایش داده می‌شود.\n` +
      `• با رسیدن امضاهای هر مطالبه به *۲۵ امضا*، بیانیه رسمی اهالی محله به صورت خودکار صادر می‌شود!`;

    const rows = [
      [{ text: '🔥 مشاهده مطالبات فعال و طلایی شهر', callback_data: 'v35|wall_list|active' }],
      [
        { text: '🗺 نقشه زنده مشکلات محلات', callback_data: 'v35|hood_map|main' },
        { text: '📍 فیلتر بر اساس محله من', callback_data: 'v35|wall_filter_hood|0' },
      ],
      [
        { text: '🔍 جستجوی کلیدواژه در تالار', callback_data: 'v35|wall_search|init' },
        { text: '🎉 ویترین مشکلات حل‌شده (+لوح سپاس)', callback_data: 'v35|wall_list|resolved' },
      ],
      [{ text: '🏠 بازگشت به منوی اصلی', callback_data: 'v35|cancel|now' }],
    ];

    await this.hub.sendPlatformMessage(platform, chatId, this.ui.buildPlatformPayload(platform, text, rows));
  }

  private async showCommunityWall(
    platform: Platform,
    chatId: string,
    mode: string,
    filterValue?: string,
  ) {
    const whereClause: any = {};

    if (mode === 'resolved') {
      whereClause.status = ReportStatus.RESOLVED;
    } else {
      whereClause.status = {
        in: [
          ReportStatus.APPROVED_FOR_PUBLISH,
          ReportStatus.ASSIGNED_TO_REPORTER,
          ReportStatus.AWAITING_AUTHORITY,
        ],
      };
    }

    if (mode === 'hood' && filterValue) {
      whereClause.neighborhood = filterValue;
    } else if (mode === 'search' && filterValue) {
      whereClause.OR = [
        { rawText: { contains: filterValue } },
        { editedWallText: { contains: filterValue } },
        { neighborhood: { contains: filterValue } },
      ];
    }

    const list = await this.prisma.citizenReport.findMany({
      where: whereClause,
      include: { author: true },
      orderBy: [{ isPinnedGolden: 'desc' }, { upvoteCount: 'desc' }, { createdAt: 'desc' }],
      take: 5,
    });

    if (list.length === 0) {
      await this.hub.sendPlatformMessage(
        platform,
        chatId,
        this.ui.buildPlatformPayload(
          platform,
          `📋 در حال حاضر موردی در این بخش یافت نشد. شما می‌توانید اولین مطالبه محله خود را ثبت کنید!`,
          [
            [{ text: '📢 ثبت گزارش جدید', callback_data: 'v35|start_report|init' }],
            [{ text: '🔙 بازگشت به منوی تالار', callback_data: 'v35|wall_menu|all' }],
          ],
        ),
      );
      return;
    }

    for (const item of list) {
      await this.prisma.citizenReport.update({
        where: { id: item.id },
        data: { viewCount: { increment: 1 } },
      });

      const slaLine = formatSlaCountdown(item.createdAt, item.slaDeadlineAt, item.status);
      const goldenBanner = item.isPinnedGolden ? `🌟 *【 مطالبه طلایی و اولویت‌دار هفته 】*\n` : '';
      const bodyText = item.editedWallText || item.rawText;
      const officialNoteLine = item.editorialNotes
        ? `\n🏛 *پاسخ رسمی دستگاه / پیگیری تحریریه:*\n«${item.editorialNotes}»\n`
        : '';

      const card =
        goldenBanner +
        `📍 *محله:* ${item.neighborhood} | 🏛 *${item.targetOrganization || 'عمومی'}*\n` +
        `${slaLine}\n` +
        `━━━━━━━━━━━━━━━━━━━━\n` +
        `📝 ${bodyText}\n` +
        officialNoteLine +
        `━━━━━━━━━━━━━━━━━━━━\n` +
        `🔑 کد: \`${item.trackingCode}\` | 👁 بازدید: ${toPersianDigits(item.viewCount + 1)} | ✍️ امضاهای اهالی: *${toPersianDigits(item.upvoteCount)} از ۲۵*`;

      await this.hub.sendPlatformMessage(
        platform,
        chatId,
        this.ui.buildPlatformPayload(platform, card, [
          [
            {
              text: `👍 امضا و ملحق شدن به مطالبه (+۱) [${toPersianDigits(item.upvoteCount)}]`,
              callback_data: `v35|upvote|${item.id}`,
            },
            {
              text: `📤 بنر اشتراک‌گذاری`,
              callback_data: `v35|share_banner|${item.id}`,
            },
          ],
        ]),
      );
    }

    await this.hub.sendPlatformMessage(
      platform,
      chatId,
      this.ui.buildPlatformPayload(platform, '⬆️ برای بازگشت یا فیلتر مجدد از دکمه‌های زیر استفاده کنید:', [
        [
          { text: '🗺 نقشه زنده محلات', callback_data: 'v35|hood_map|main' },
          { text: '📍 فیلتر محله', callback_data: 'v35|wall_filter_hood|0' },
        ],
        [{ text: '🏠 بازگشت به منوی اصلی', callback_data: 'v35|cancel|now' }],
      ]),
    );
  }

  private async handleUpvoteToggle(
    platform: Platform,
    chatId: string,
    platformUserId: string,
    reportId: string,
    callbackQueryId?: string,
  ) {
    const user = await this.prisma.user.findUnique({
      where: { platform_platformUserId: { platform, platformUserId } },
    });
    if (!user) return;

    const existing = await this.prisma.reportUpvote.findUnique({
      where: { reportId_userId: { reportId, userId: user.id } },
    });

    if (existing) {
      await this.prisma.reportUpvote.delete({ where: { id: existing.id } });
      const updated = await this.prisma.citizenReport.update({
        where: { id: reportId },
        data: { upvoteCount: { decrement: 1 } },
      });
      await this.hub.answerCallbackQuery(platform, callbackQueryId || '', 'امضای شما پس گرفته شد');
      await this.hub.sendPlatformMessage(platform, chatId, {
        text: `🔄 امضای شما از مطالبه محله «${updated.neighborhood}» لغو گردید. (تعداد فعلی: ${toPersianDigits(updated.upvoteCount)} نفر)`,
      });
      return;
    }

    await this.prisma.reportUpvote.create({ data: { reportId, userId: user.id } });

    const updated = await this.prisma.citizenReport.update({
      where: { id: reportId },
      data: { upvoteCount: { increment: 1 } },
    });

    await this.hub.answerCallbackQuery(platform, callbackQueryId || '', '👍 امضای شما در پویش ثبت شد!');
    await this.hub.sendPlatformMessage(platform, chatId, {
      text: `✅ امضای دیجیتال شما برای مطالبه محله «${updated.neighborhood}» ثبت شد!\n👥 مجموع امضاهای اهالی تا این لحظه: *${toPersianDigits(updated.upvoteCount)} از ۲۵ امضا*`,
    });

    // صدور خودکار بیانیه رسمی اهالی محله در نصاب ۲۵ امضا!
    if (updated.upvoteCount === 25 && this.hub.baleEditorialChatId) {
      await this.hub.sendPlatformMessage(Platform.BALE, this.hub.baleEditorialChatId, {
        text: `🔥 *تکمیل نصاب ۲۵ امضای مردمی در «${updated.neighborhood}»!*\nپرونده [${updated.trackingCode}] به نصاب ۲۵ امضای اهالی رسید و بیانیه رسمی آن به شرح زیر صادر گردید:`,
      });
      await this.sendOfficialLetter(Platform.BALE, this.hub.baleEditorialChatId, updated);
    }
  }

  private async sendShareableDemandBanner(platform: Platform, chatId: string, reportId: string) {
    const item = await this.prisma.citizenReport.findUnique({ where: { id: reportId } });
    if (!item) return;

    const banner =
      `📣 *پویش جمع‌آوری امضای اهالی محترم «${item.neighborhood}» در کازرون‌خبر*\n` +
      `━━━━━━━━━━━━━━━━━━━━\n` +
      `🏛 خطاب به: *${item.targetOrganization}*\n` +
      `📌 موضوع مطالبه:\n«${item.editedWallText || item.rawText}»\n` +
      `━━━━━━━━━━━━━━━━━━━━\n` +
      `🔑 کد پرونده: \`${item.trackingCode}\`\n` +
      `👥 امضاهای جمع‌شده تا این لحظه: *${toPersianDigits(item.upvoteCount)} از ۲۵ امضا*\n\n` +
      `👇 همشهریان عزیز؛ جهت ثبت امضا و حمایت (+۱) از این مطالبه، وارد ربات رسمی «کازرون‌خبر» شوید:\n` +
      `@kazerun_khabar`;

    await this.hub.sendPlatformMessage(platform, chatId, { text: banner });
  }

  // =========================================================================
  // بخش ۷: تالار جامع جذب خبرنگار، ادیتور، آزمون مهارت خبری و پروژه‌های باز تحریریه
  // =========================================================================
  private async showReporterRecruitmentHub(platform: Platform, chatId: string, user: any) {
    const isApproved = user.role === UserRole.REPORTER;
    const avgRating =
      user.reporterRatingCount > 0
        ? `${toPersianDigits((user.reporterRatingSum / user.reporterRatingCount).toFixed(1))} از ۵ ستاره ⭐`
        : 'در انتظار اولین ارزیابی سردبیر';

    const text =
      `┏━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓\n` +
      `   🎖 *درگاه جذب خبرنگار، ادیتور و تولید محتوا*\n` +
      `      *رسانه مردمی و مستقل «کازرون‌خبر»*\n` +
      `┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛\n` +
      (isApproved
        ? `✅ *وضعیت شما:* عضو رسمی تیم همکاران افتخاری کازرون‌خبر\n⭐ *رتبه کیفی شما نزد سردبیر:* ${avgRating}\n━━━━━━━━━━━━━━━━━━━━\n`
        : '') +
      `ما در «کازرون‌خبر» برای گسترش فعالیت‌های رسانه‌ای در شهر و روستاهای کازرون، در ۵ حوزه تخصصی زیر همکار و خبرنگار می‌پذیریم:\n\n` +
      `۱. 🎬 *تدوین ویدیو، ادیت ریلز و استوری*\n` +
      `۲. 📸 *عکاسی و تصویربرداری خبری و مستند*\n` +
      `۳. 🎤 *گویندگی، پادکست و نریشن صوتی*\n` +
      `۴. ✍️ *گزارشگری میدانی، خبرنویسی و پیگیری مطالبات*\n` +
      `۵. 🏘 *خبرنگار محلی و رابط روستاها و بخش‌ها*\n` +
      `━━━━━━━━━━━━━━━━━━━━\n` +
      `👇 حوزه تخصصی مورد علاقه خود را انتخاب کنید یا در آزمون ۵ سوالی سنجش مهارت خبری شرکت نمایید:`;

    const rows: Array<Array<{ text: string; callback_data: string }>> = [];
    if (isApproved) {
      rows.push([{ text: '⚡ ارسال مستقیم خبر و محتوا به سردبیر', callback_data: 'v35|vip_express|start' }]);
    }

    for (const s of REPORTER_SPECIALTIES) {
      rows.push([{ text: s.label, callback_data: `v35|rep_spec_select|${s.key}` }]);
    }

    rows.push([
      { text: '📝 آزمون آنلاین مهارت خبری (۵ سوال)', callback_data: 'v35|rep_quiz|start' },
      { text: '📂 تالار پروژه‌های باز تحریریه', callback_data: 'v35|open_projects|list' },
    ]);
    rows.push([{ text: '🏠 بازگشت به منوی اصلی', callback_data: 'v35|cancel|now' }]);

    await this.hub.sendPlatformMessage(platform, chatId, this.ui.buildPlatformPayload(platform, text, rows));
  }

  private async startJournalismSkillTest(platform: Platform, chatId: string, user: any, session: any) {
    session.step = 'IN_SKILL_TEST';
    session.skillTestStep = 0;
    session.skillTestScore = 0;
    await this.sessionService.saveSession(platform, user.platformUserId, session);
    await this.sendSkillTestQuestion(platform, chatId, session, 0);
  }

  private async sendSkillTestQuestion(platform: Platform, chatId: string, session: any, index: number) {
    const q = JOURNALISM_SKILL_TEST_QUESTIONS[index];
    if (!q) return;

    const rows = q.options.map((opt, idx) => [
      { text: `${toPersianDigits(idx + 1)}. ${opt}`, callback_data: `v35|rep_quiz_ans|${idx}` },
    ]);
    rows.push([{ text: '❌ انصراف از آزمون', callback_data: 'v35|cancel|now' }]);

    const text =
      `📝 *آزمون آنلاین سنجش مهارت خبری و تولید محتوا (سوال ${toPersianDigits(index + 1)} از ۵)*\n` +
      `━━━━━━━━━━━━━━━━━━━━\n` +
      `❓ *${q.q}*`;

    await this.hub.sendPlatformMessage(platform, chatId, this.ui.buildPlatformPayload(platform, text, rows));
  }

  private async handleJournalismSkillTestAnswer(
    platform: Platform,
    chatId: string,
    user: any,
    session: any,
    chosenIdx: number,
  ) {
    const step = session.skillTestStep ?? 0;
    const currentQ = JOURNALISM_SKILL_TEST_QUESTIONS[step];
    if (!currentQ) {
      await this.sessionService.clearSession(platform, user.platformUserId);
      return;
    }

    if (chosenIdx === currentQ.correctIndex) {
      session.skillTestScore = (session.skillTestScore || 0) + 20;
    }

    const nextStep = step + 1;
    if (nextStep < JOURNALISM_SKILL_TEST_QUESTIONS.length) {
      session.skillTestStep = nextStep;
      await this.sessionService.saveSession(platform, user.platformUserId, session);
      await this.sendSkillTestQuestion(platform, chatId, session, nextStep);
      return;
    }

    const finalScore = session.skillTestScore || 0;
    const passed = finalScore >= 60;
    await this.sessionService.clearSession(platform, user.platformUserId);

    await this.prisma.reporterSkillTest.create({
      data: {
        userId: user.id,
        score: finalScore,
        passed,
      },
    });

    if (passed) {
      await this.prisma.user.update({
        where: { id: user.id },
        data: { reputationScore: { increment: 25 } },
      });
    }

    const resultText =
      `📊 *کارنامه آزمون سنجش مهارت خبری «کازرون‌خبر»*\n` +
      `━━━━━━━━━━━━━━━━━━━━\n` +
      `👤 *شرکت‌کننده:* ${user.fullName}\n` +
      `🎯 *نمره کسب‌شده:* *${toPersianDigits(finalScore)} از ۱۰۰*\n` +
      `📌 *وضعیت:* ${passed ? '🟢 قبول با درجه عالی (+۲۵ امتیاز تشویقی!)' : '🟡 نیازمند مرور مجدد اصول خبرنویسی'}\n` +
      `━━━━━━━━━━━━━━━━━━━━\n` +
      `نتیجه آزمون شما برای سردبیر تحریریه ارسال گردید. هم‌اکنون می‌توانید حوزه همکاری خود را انتخاب کنید یا پروژه‌های باز را ببینید:`;

    await this.hub.sendPlatformMessage(
      platform,
      chatId,
      this.ui.buildPlatformPayload(platform, resultText, [
        [{ text: '🎖 انتخاب حوزه تخصصی همکاری (تدوین، عکاسی، خبر)', callback_data: 'v35|reporter_hub|main' }],
        [{ text: '📂 مشاهده تالار پروژه‌های باز تحریریه', callback_data: 'v35|open_projects|list' }],
        [{ text: '🏠 بازگشت به منوی اصلی', callback_data: 'v35|cancel|now' }],
      ]),
    );

    if (this.hub.baleEditorialChatId) {
      await this.hub.sendPlatformMessage(Platform.BALE, this.hub.baleEditorialChatId, {
        text:
          `📝 *کارنامه جدید آزمون مهارت خبری*\n` +
          `👤 متقاضی: *${user.fullName}* (${platform})\n` +
          `🎯 نمره: *${toPersianDigits(finalScore)} از ۱۰۰* (${passed ? '✅ قبول' : '❌ مردود'})`,
      });
    }
  }

  private async showOpenEditorialProjects(platform: Platform, chatId: string) {
    const projects = await this.prisma.editorialOpenProject.findMany({
      where: { status: 'OPEN' },
      orderBy: { createdAt: 'desc' },
      take: 6,
    });

    const lines =
      projects.length > 0
        ? projects
            .map(
              (p, idx) =>
                `${toPersianDigits(idx + 1)}. 📂 *کد پروژه: \`${p.projectCode}\` — ${p.title}*\n` +
                `   🎯 تخصص مورد نیاز: ${p.roleNeeded} | 🎁 پاداش: *+${toPersianDigits(p.rewardPoints)} امتیاز*\n` +
                `   📝 ${p.description}`,
            )
            .join('\n\n')
        : 'در حال حاضر پروژه بازی ثبت نشده است.';

    const rows: Array<Array<{ text: string; callback_data: string }>> = projects.map((p) => [
      {
        text: `✋ اعلام آمادگی برای پروژه [${p.projectCode}] (+${toPersianDigits(p.rewardPoints)} امتیاز)`,
        callback_data: `v35|open_projects|${p.id}`,
      },
    ]);
    rows.push([{ text: '🎖 بازگشت به بخش خبرنگاری و تدوین', callback_data: 'v35|reporter_hub|main' }]);
    rows.push([{ text: '🏠 منوی اصلی', callback_data: 'v35|cancel|now' }]);

    const text =
      `┏━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓\n` +
      `   📂 *تالار پروژه‌های باز تحریریه کازرون‌خبر*\n` +
      `┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛\n` +
      `پروژه‌های زیر نیازمند عکاس، تصویربردار، تدوین‌گر یا گزارشگر میدانی در کازرون هستند:\n` +
      `━━━━━━━━━━━━━━━━━━━━\n` +
      `${lines}`;

    await this.hub.sendPlatformMessage(platform, chatId, this.ui.buildPlatformPayload(platform, text, rows));
  }

  private async volunteerForOpenProject(
    platform: Platform,
    chatId: string,
    user: any,
    projectId: string,
    callbackQueryId?: string,
  ) {
    const prj = await this.prisma.editorialOpenProject.findUnique({ where: { id: projectId } });
    if (!prj) return;

    await this.prisma.editorialOpenProject.update({
      where: { id: prj.id },
      data: { volunteerCount: { increment: 1 } },
    });

    await this.hub.answerCallbackQuery(platform, callbackQueryId || '', '✋ اعلام آمادگی شما به تحریریه مخابره شد!');
    await this.hub.sendPlatformMessage(
      platform,
      chatId,
      this.ui.buildPlatformPayload(
        platform,
        `✅ *اعلام آمادگی شما برای پروژه \`${prj.projectCode}\` («${prj.title}») ثبت شد!*\n` +
          `می‌توانید فایل عکس، ویدیو یا گزارش آماده خود را از طریق دکمه زیر یا بخش ارسال خبر برای تحریریه بفرستید:`,
        [
          [{ text: '⚡ ارسال فایل و محتوای پروژه به تحریریه', callback_data: 'v35|vip_express|start' }],
          [{ text: '🏠 بازگشت به منوی اصلی', callback_data: 'v35|cancel|now' }],
        ],
      ),
    );

    if (this.hub.baleEditorialChatId) {
      await this.hub.sendPlatformMessage(Platform.BALE, this.hub.baleEditorialChatId, {
        text:
          `✋ *داوطلب جدید برای پروژه تحریریه [${prj.projectCode}]*\n` +
          `📌 عنوان پروژه: *${prj.title}*\n` +
          `👤 داوطلب: *${user.fullName}* (${platform} — ${user.username ? '@' + user.username : 'بدون آیدی'})`,
      });
    }
  }

  private async showCitizenProfile(platform: Platform, chatId: string, userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { platform_platformUserId: { platform, platformUserId: userId } },
      include: { reports: { orderBy: { createdAt: 'desc' } } },
    });
    if (!user) return;

    const higherUsersCount = await this.prisma.user.count({
      where: { isActive: true, reputationScore: { gt: user.reputationScore } },
    });
    const cityRank = higherUsersCount + 1;
    const totalActiveCitizens = await this.prisma.user.count({ where: { isActive: true } });

    const levelInfo = evaluateCitizenLevel(user.reputationScore, 0, 0, 0);
    const totalReports = user.reports.length;
    const solvedReports = user.reports.filter((r) => r.status === ReportStatus.RESOLVED).length;

    const recent =
      user.reports.length > 0
        ? user.reports
            .slice(0, 4)
            .map((r, i) => `${toPersianDigits(i + 1)}. \`${r.trackingCode}\` 📍 ${r.neighborhood}`)
            .join('\n')
        : 'هنوز گزارشی ثبت نکرده‌اید.';

    const text =
      `┏━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓\n` +
      `   🪪 *پروفایل جامع شهروندی یکپارچه کازرون‌خبر*\n` +
      `┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛\n` +
      `👤 *نام شهروند:* *${user.fullName}* (${user.neighborhood || 'کازرون'})\n` +
      (user.bio ? `💬 *دغدغه شهری:* «${user.bio}»\n` : '') +
      (user.role === UserRole.REPORTER ? `🎖 *سمت رسمی:* همکار و خبرنگار افتخاری کازرون‌خبر\n` : '') +
      `🏆 *رتبه مشارکت شما در کازرون:* *رتبه ${toPersianDigits(cityRank)} از ${toPersianDigits(totalActiveCitizens)} شهروند*\n` +
      `📈 *سطح شهروندی:* *${levelInfo.levelTitle}*\n` +
      `⭐ *امتیاز کل مشارکت:* *${toPersianDigits(user.reputationScore)} امتیاز*\n` +
      `━━━━━━━━━━━━━━━━━━━━\n` +
      `🎖 *ویترین مدال‌ها و نشان‌های مفاخر شما:*\n` +
      `${levelInfo.earnedMedals.map((m) => `• ${m}`).join('\n')}\n` +
      `━━━━━━━━━━━━━━━━━━━━\n` +
      `📊 *کارنامه گزارش‌گری شما:*\n` +
      `• گزارش‌های ثبت‌شده: *${toPersianDigits(totalReports)} پرونده*\n` +
      `• موارد حل‌شده و به نتیجه رسیده: *${toPersianDigits(solvedReports)} مورد* 🎉\n` +
      `━━━━━━━━━━━━━━━━━━━━\n` +
      `📂 *آخرین پرونده‌های شما:*\n${recent}`;

    const rows: Array<Array<{ text: string; callback_data: string }>> = [
      [{ text: '🎁 دریافت کارت دعوت اختصاصی (+۲۰ امتیاز)', callback_data: 'v35|referral_card|main' }],
      [
        { text: '🔍 رهگیری گزارش با کد', callback_data: 'v35|track_menu|init' },
        { text: '✍️ ثبت دغدغه و معرفی', callback_data: 'v35|edit_bio|init' },
      ],
      [{ text: '🏠 بازگشت به منوی اصلی', callback_data: 'v35|cancel|now' }],
    ];

    await this.hub.sendPlatformMessage(
      platform,
      chatId,
      this.ui.buildPlatformPayload(platform, text, rows),
    );
  }

  /**
   * کارت دعوت اختصاصی شهروند با لینک رفرال (Referral Card)
   */
  private async sendExclusiveReferralCard(platform: Platform, chatId: string, user: any) {
    const refCode = user.id;
    const botUsername = process.env.BOT_USERNAME || 'kazerun_khabar_bot';
    const tgLink = `https://t.me/${botUsername}?start=ref_${refCode}`;
    const baleLink = `https://ble.ir/${botUsername}?start=ref_${refCode}`;

    const card =
      `┏━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓\n` +
      `   🏛 *دعوت‌نامه رسمی همشهری «کازرون‌خبر»*\n` +
      `      ${KAZERUN_SLOGAN}\n` +
      `┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛\n` +
      `🌺 همشهری عزیز کازرونی؛\n` +
      `*«${user.fullName || 'یک همشهری دغدغه‌مند'}»* شما را به ابرسامانه هوشمند *«کازرون‌خبر»* دعوت کرده است:\n\n` +
      `✅ ثبت مطالبات محلات با روزشمار قانونی ۷ روزه مسئولان\n` +
      `✅ تقویم شطرنجی ۲,۳۱۳ واقعه تاریخی کازرون\n` +
      `` +
      `✅ هواشناسی زنده ۴ اقلیم کازرون، دشت‌برم، خشت و جره\n` +
      `━━━━━━━━━━━━━━━━━━━━\n` +
      `🔗 *لینک ورود مستقیم در تلگرام:*\n${tgLink}\n\n` +
      `🔗 *لینک ورود مستقیم در بله:*\n${baleLink}\n` +
      `━━━━━━━━━━━━━━━━━━━━\n` +
      `🎁 *(با ورود هر دوست از طریق این کارت، +۲۰ امتیاز طلایی به پروفایل دعوت‌کننده اضافه می‌شود!)*`;

    await this.hub.sendPlatformMessage(
      platform,
      chatId,
      this.ui.buildPlatformPayload(
        platform,
        card,
        [
          [{ text: '🪪 مشاهده پروفایل جامع من', callback_data: 'v35|my_profile|main' }],
          [{ text: '🏠 بازگشت به منوی اصلی', callback_data: 'v35|cancel|now' }],
        ],
      ),
    );
  }

  /**
   * گزارش عملکرد ماهانه کازرون‌خبر برای شفافیت رسانه‌ای
   */
  private async showMonthlyMediaPerformanceReport(platform: Platform, chatId: string) {
    const totalReports = await this.prisma.citizenReport.count();
    const resolved = await this.prisma.citizenReport.count({ where: { status: ReportStatus.RESOLVED } });
    const inProgress = await this.prisma.citizenReport.count({
      where: {
        status: {
          in: [
            ReportStatus.SUBMITTED,
            ReportStatus.APPROVED_FOR_PUBLISH,
            ReportStatus.ASSIGNED_TO_REPORTER,
            ReportStatus.AWAITING_AUTHORITY,
          ],
        },
      },
    });
    const totalUpvotes = await this.prisma.reportUpvote.count();
    const totalCitizens = await this.prisma.user.count({ where: { isActive: true } });

    const text =
      `┏━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓\n` +
      `   📊 *کارنامه شفافیت و عملکرد ماهانه «کازرون‌خبر»*\n` +
      `┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛\n` +
      `در راستای اصل شفافیت با مردم شریف کازرون، خلاصه عملکرد سامانه مطالبات مردمی تا این لحظه:\n` +
      `━━━━━━━━━━━━━━━━━━━━\n` +
      `📌 *کل مطالبات و گزارش‌های ثبت‌شده:* *${toPersianDigits(totalReports)} پرونده*\n` +
      `🎉 *مشکلات برطرف‌شده و به نتیجه رسیده:* *${toPersianDigits(resolved)} مورد*\n` +
      `⏳ *پرونده‌های در دست پیگیری از ادارات:* *${toPersianDigits(inProgress)} مورد*\n` +
      `✍️ *مجموع امضاهای دیجیتال مردمی (+۱):* *${toPersianDigits(totalUpvotes + totalReports)} امضا*\n` +
      `👥 *خانواده شهروندان فعال سامانه:* *${toPersianDigits(totalCitizens)} نفر*\n` +
      `━━━━━━━━━━━━━━━━━━━━\n` +
      `${KAZERUN_SLOGAN}`;

    await this.hub.sendPlatformMessage(
      platform,
      chatId,
      this.ui.buildPlatformPayload(platform, text, [
        [
          { text: '🌐 مشاهده تالار مطالبات', callback_data: 'v35|wall_menu|all' },
          { text: '🗺 نقشه زنده محلات', callback_data: 'v35|hood_map|main' },
        ],
        [{ text: '🏠 بازگشت به منوی اصلی', callback_data: 'v35|cancel|now' }],
      ]),
    );
  }

  /**
   * آماده‌سازی کارت واقعه تقویم برای استوری و وضعیت
   */
  private async sendCalendarStoryReadyCard(platform: Platform, chatId: string, eventId: string) {
    const ev = await this.prisma.kazerunCalendarEvent.findUnique({ where: { id: eventId } });
    if (!ev) return;
    const mName = SHAMSI_MONTH_NAMES[ev.month] || '';
    const dateStr = ev.day > 0 ? `${toPersianDigits(ev.day)} ${mName}` : `ماه ${mName}`;
    const yStr = ev.yearShamsi ? `سال ${toPersianDigits(ev.yearShamsi)} ${ev.typeYear || 'شمسی'}` : '';

    const storyCard =
      `✨ *#امروز_در_تاریخ_کازرون* ✨\n` +
      `📅 *${dateStr} ${yStr ? `(${yStr})` : ''}*\n` +
      `━━━━━━━━━━━━━━━━━━━━\n` +
      `📌 *${ev.title}*\n\n` +
      `${ev.description.slice(0, 600)}\n` +
      `━━━━━━━━━━━━━━━━━━━━\n` +
      `🏛 *تقویم تاریخ و فرهنگ کازرون | رسانه مردمی کازرون‌خبر*\n` +
      `🆔 @kazerun_khabar`;

    await this.hub.sendPlatformMessage(platform, chatId, { text: storyCard });
  }

  /**
   * تایمر یادآور خودکار برای پیگیری مجدد تحریریه سرِ روز چهارم و هفتم SLA
   */
  private async checkSlaDay4AndDay7Reminders() {
    const openReports = await this.prisma.citizenReport.findMany({
      where: {
        status: {
          in: [
            ReportStatus.APPROVED_FOR_PUBLISH,
            ReportStatus.ASSIGNED_TO_REPORTER,
            ReportStatus.AWAITING_AUTHORITY,
          ],
        },
      },
      take: 25,
    });

    const now = Date.now();
    for (const r of openReports) {
      const ageDays = Math.floor((now - new Date(r.createdAt).getTime()) / (24 * 60 * 60 * 1000));
      if (ageDays === 4 || ageDays >= 7) {
        const alertMsg =
          ageDays >= 7
            ? `🚨 *اخطار پایان مهلت قانونی ۷ روزه (SLA):* پرونده \`${r.trackingCode}\` مربوط به «${r.neighborhood}» (مسئول: ${r.targetOrganization}) بیش از ۷ روز است که در انتظار پاسخ نهایی است!`
            : `⏳ *یادآور روز چهارم SLA:* از ثبت پرونده \`${r.trackingCode}\` در «${r.neighborhood}» ۴ روز گذشته و ۳ روز تا پایان مهلت قانونی «${r.targetOrganization}» باقی مانده است.`;

        if (this.hub.baleEditorialChatId) {
          await this.hub.sendPlatformMessage(Platform.BALE, this.hub.baleEditorialChatId, { text: alertMsg });
        }
        if (this.hub.telegramEditorialChatId) {
          await this.hub.sendPlatformMessage(Platform.TELEGRAM, this.hub.telegramEditorialChatId, { text: alertMsg });
        }
      }
    }
  }

  private async handleTrackingLookup(platform: Platform, chatId: string, userId: string, codeInput: string) {
    const cleanCode = codeInput.toUpperCase().trim();
    const report = await this.prisma.citizenReport.findUnique({
      where: { trackingCode: cleanCode },
      include: { auditLogs: { orderBy: { createdAt: 'asc' } }, attachments: true },
    });
    await this.sessionService.clearSession(platform, userId);

    if (!report) {
      await this.hub.sendPlatformMessage(platform, chatId, {
        text: `❌ گزارشی با کد رهگیری «${cleanCode}» یافت نشد.`,
      });
      return;
    }

    const statusFa: Record<string, string> = {
      SUBMITTED: '🟡 ثبت شده و در صف بررسی تحریریه',
      APPROVED_FOR_PUBLISH: '🌐 فعال در تالار مطالبات محلات',
      ASSIGNED_TO_REPORTER: '🟠 در دست پیگیری میدانی خبرنگار',
      AWAITING_AUTHORITY: '🏛 ابلاغ شده به اداره مسئول و در جریان شمارش معکوس قانونی',
      RESOLVED: '🟢 به نتیجه رسید (مشکل حل شده + صدور لوح سپاس)',
      REJECTED: '❌ بسته شده',
      NEED_MORE_INFO: '❓ نیازمند مدارک بیشتر از شهروند',
    };

    const slaLine = formatSlaCountdown(report.createdAt, report.slaDeadlineAt, report.status);
    const logs = report.auditLogs.map((l, i) => `${toPersianDigits(i + 1)}. ${l.note || l.action}`).join('\n');

    await this.hub.sendPlatformMessage(
      platform,
      chatId,
      this.ui.buildPlatformPayload(
        platform,
        `🔍 *وضعیت پیگیری گزارش:* \`${report.trackingCode}\`\n` +
          `━━━━━━━━━━━━━━━━━━━━\n` +
          `📊 *وضعیت فعلی:* ${statusFa[report.status] || report.status}\n` +
          `${slaLine}\n` +
          `📍 *محله:* ${report.neighborhood} | 🏛 *دستگاه:* ${report.targetOrganization}\n` +
          `👍 *امضاهای اهالی:* ${toPersianDigits(report.upvoteCount)} از ۲۵ | 👁 بازدید: ${toPersianDigits(report.viewCount)}\n` +
          (report.editorialNotes ? `🏛 *پاسخ رسمی دستگاه / یادداشت تحریریه:* «${report.editorialNotes}»\n` : '') +
          `\n📜 *تاریخچه اقدامات:*\n${logs || '۱. ثبت اولیه در سامانه'}`,
        [[{ text: '🏠 بازگشت به منوی اصلی', callback_data: 'v35|cancel|now' }]],
      ),
    );
  }
}