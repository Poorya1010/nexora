import { Injectable } from '@nestjs/common';
import { Platform, UserRole } from '@prisma/client';
import {
  KAZERUN_NEIGHBORHOODS,
  KAZERUN_ORGANIZATIONS,
  KAZERUN_SLOGAN,
  REPORTER_SPECIALTIES,
} from '../../common/constants/kazerun-glossary.constant';
import {
  evaluateCitizenLevel,
  formatSlaCountdown,
  getCurrentShamsiDate,
  toPersianDigits,
} from '../../common/utils/tracking-code.util';

export interface RenderedMessagePayload {
  text: string;
  parseMode?: 'HTML' | 'Markdown';
  replyMarkup?: any;
}

@Injectable()
export class PlatformUiRenderer {
  getPersianTime(): string {
    try {
      return new Intl.DateTimeFormat('fa-IR', {
        dateStyle: 'short',
        timeStyle: 'short',
        timeZone: 'Asia/Tehran',
      }).format(new Date());
    } catch {
      return new Date().toISOString().slice(0, 16).replace('T', ' ');
    }
  }

  buildPlatformPayload(
    platform: Platform,
    text: string,
    rows: Array<Array<{ text: string; callback_data: string }>>,
  ): RenderedMessagePayload {
    return {
      text: text.replace(/<[^>]*>/g, ''),
      replyMarkup: { inline_keyboard: rows },
    };
  }

  renderWelcomeMenu(
    platform: Platform,
    user: any,
    crisisMode = false,
    citizenOfMonthName?: string,
  ): RenderedMessagePayload {
    const fullName = user?.fullName || 'همشهری گرامی';
    const isApprovedReporter = user?.role === UserRole.REPORTER;
    const shamsi = getCurrentShamsiDate();
    const platName = platform === Platform.TELEGRAM ? 'تلگرام 🔵' : 'بله 🟢';

    const crisisBanner = crisisMode
      ? `🚨 *وضعیت ویژه امدادی و بحران شهری کازرون فعال است!* گزارش‌های حادثه‌ای و اورژانسی با اولویت فوری بررسی می‌شوند.\n━━━━━━━━━━━━━━━━━━━━\n`
      : '';

    const topCitizenLine = citizenOfMonthName
      ? `🌟 *شهروند پیگیر ماه کازرون:* «${citizenOfMonthName}»\n`
      : '';

    const text =
      `┏━━━━━━━━━━━━━━━━━━━━━━━━┓\n` +
      `   🏛 *رسانه مردمی و مستقل «کازرون‌خبر»*\n` +
      `   ${KAZERUN_SLOGAN}\n` +
      `┗━━━━━━━━━━━━━━━━━━━━━━━━┛\n` +
      crisisBanner +
      `📅 *امروز:* ${shamsi.formatted} | 📲 درگاه: ${platName}\n` +
      topCitizenLine +
      `🌺 درود بر شما *${fullName}* عزیز؛ به ابرسامانه هوشمند شهرستان کازرون (نسخه v8.0 Clean) خوش آمدید.` +
      (isApprovedReporter ? `\n🎖 *میز ویژه همکاران و خبرنگاران افتخاری برای شما فعال است.*` : '');

    const rows: Array<Array<{ text: string; callback_data: string }>> = [
      [
        { text: '📢 ثبت گزارش مردمی', callback_data: 'v35|start_report|init' },
        { text: '🚨 گزارش فوری خطر', callback_data: 'v35|start_report|urgent' },
      ],
      [
        { text: '📅 تقویم شطرنجی', callback_data: 'v35|calendar_hub|today' },
        { text: '🌤 آب‌وهوای کازرون', callback_data: 'v35|weather_hub|main' },
      ],
      [
        { text: '🪪 پروفایل شهروندی من', callback_data: 'v35|my_profile|main' },
        { text: '🎖 همکاری و خبرنگاری', callback_data: 'v35|reporter_hub|main' },
      ],
      [
        { text: '✉️ پیام و انتقادات', callback_data: 'v35|contact_hub|main' },
        { text: '🔍 رهگیری پرونده', callback_data: 'v35|track_menu|init' },
      ],
    ];

    if (isApprovedReporter) {
      rows.push([
        { text: '⚡ ارسال خبر مستقیم', callback_data: 'v35|vip_express|start' },
        { text: '📂 سوژه‌های باز', callback_data: 'v35|open_projects|list' },
      ]);
    }

    return this.buildPlatformPayload(platform, text, rows);
  }

  renderNeighborhoodPrompt(
    platform: Platform,
    prefixAction = 'set_hood',
    modeLabel = 'ثبت مطالبه یا گزارش محله',
  ): RenderedMessagePayload {
    const rows: Array<Array<{ text: string; callback_data: string }>> = [];
    for (let i = 0; i < KAZERUN_NEIGHBORHOODS.length; i += 2) {
      const row = [{ text: `📍 ${KAZERUN_NEIGHBORHOODS[i]}`, callback_data: `v35|${prefixAction}|${i}` }];
      if (KAZERUN_NEIGHBORHOODS[i + 1]) {
        row.push({ text: `📍 ${KAZERUN_NEIGHBORHOODS[i + 1]}`, callback_data: `v35|${prefixAction}|${i + 1}` });
      }
      rows.push(row);
    }
    rows.push([{ text: '🏠 انصراف و بازگشت به منوی اصلی', callback_data: 'v35|cancel|now' }]);

    const text =
      `📍 *گام ۱ از ۳ — انتخاب محله، خیابان یا روستا (${modeLabel})*\n` +
      `━━━━━━━━━━━━━━━━━━━━\n` +
      `لطفاً محدوده مورد نظر در شهرستان کازرون را از بین محلات و روستاها انتخاب کنید:`;

    return this.buildPlatformPayload(platform, text, rows);
  }

  renderOrganizationPrompt(platform: Platform, neighborhood: string): RenderedMessagePayload {
    const rows: Array<Array<{ text: string; callback_data: string }>> = [];
    for (let i = 0; i < KAZERUN_ORGANIZATIONS.length; i += 2) {
      const row = [{ text: KAZERUN_ORGANIZATIONS[i], callback_data: `v35|set_org|${i}` }];
      if (KAZERUN_ORGANIZATIONS[i + 1]) {
        row.push({ text: KAZERUN_ORGANIZATIONS[i + 1], callback_data: `v35|set_org|${i + 1}` });
      }
      rows.push(row);
    }
    rows.push([{ text: '🏠 انصراف و بازگشت', callback_data: 'v35|cancel|now' }]);

    const text =
      `🏛 *گام ۲ از ۳ — انتخاب دستگاه اجرایی مسئول (فعالسازی زمان‌سنج ۷ روزه SLA)*\n` +
      `📍 محدوده انتخابی: *${neighborhood}*\n` +
      `━━━━━━━━━━━━━━━━━━━━\n` +
      `موضوع مطالبه یا گزارش شما مرتبط با کدام اداره یا نهاد در کازرون است؟`;

    return this.buildPlatformPayload(platform, text, rows);
  }

  renderContentIngestionPrompt(
    platform: Platform,
    neighborhood: string,
    org: string,
    similarDemands: Array<{ id: string; trackingCode: string; rawText: string; upvoteCount: number }> = [],
  ): RenderedMessagePayload {
    let similarBox = '';
    const rows: Array<Array<{ text: string; callback_data: string }>> = [];

    if (similarDemands.length > 0) {
      similarBox =
        `\n💡 *توجه هوشمند (جلوگیری از تکرار):* در همین محدوده «${neighborhood}» مطالبات باز زیر قبلاً ثبت شده است؛ اگر موضوع شما مشابه است می‌توانید با یک کلیک به آن بپیوندید (+۱ امضا):\n` +
        similarDemands
          .map(
            (s, idx) =>
              `${toPersianDigits(idx + 1)}. \`${s.trackingCode}\`: «${s.rawText.slice(0, 65)}...» (👍 ${toPersianDigits(s.upvoteCount)} امضا)`,
          )
          .join('\n') +
        `\n━━━━━━━━━━━━━━━━━━━━\n`;

      for (const s of similarDemands) {
        rows.push([
          {
            text: `👍 پیوستن و امضای مطالبه موجود [${s.trackingCode}] (+۱)`,
            callback_data: `v35|upvote|${s.id}`,
          },
        ]);
      }
    }

    rows.push([{ text: '❌ انصراف و بازگشت', callback_data: 'v35|cancel|now' }]);

    const text =
      `✍️ *گام پایانی (۳ از ۳) — ارسال شرح، عکس یا گزارش صوتی*\n` +
      `📍 محدوده: *${neighborhood}* | 🏛 دستگاه: *${org}*\n` +
      `━━━━━━━━━━━━━━━━━━━━` +
      similarBox +
      `اکنون لطفاً شرح کامل موضوع را تایپ کنید.\n` +
      `🎙 *ویژه سالمندان و همشهریان:* می‌توانید به جای تایپ، *پیام صوتی ۳۰ ثانیه‌ای (ویس)*، *عکس* یا *ویدیو* ارسال فرمایید:`;

    return this.buildPlatformPayload(platform, text, rows);
  }

  renderDraftReadyCard(platform: Platform, hasText: boolean, attachmentCount: number): RenderedMessagePayload {
    const text =
      `✅ *مستندات شما دریافت شد و آماده ثبت رسمی است!*\n` +
      `━━━━━━━━━━━━━━━━━━━━\n` +
      `📝 شرح: ${hasText ? 'متن ثبت شده ✔️' : '🎙 گزارش صوتی / چندرسانه‌ای ✔️'}\n` +
      `📎 تعداد پیوست‌ها: *${toPersianDigits(attachmentCount)} فایل*\n` +
      `⏳ *ضرب‌الاجل قانونی پاسخگویی اداره:* ۷ روز کاری از لحظه ثبت\n` +
      `━━━━━━━━━━━━━━━━━━━━\n` +
      `💡 نحوه نمایش هویت خود را انتخاب و ثبت نهایی کنید:`;

    const rows = [
      [{ text: '👤 ثبت با نمایش نام و مدال من در تالار (+۱۰ امتیاز)', callback_data: 'v35|submit_final|profile' }],
      [{ text: '🚀 ثبت با نام نزد تحریریه (بدون نمایش نام در تالار)', callback_data: 'v35|submit_final|user' }],
      [{ text: '🕵️ ثبت کاملاً ناشناس (حذف کامل آیدی حتی در پنل خبرنگاران)', callback_data: 'v35|submit_final|anon' }],
      [{ text: '❌ لغو و حذف پیش‌نویس', callback_data: 'v35|cancel|now' }],
    ];

    return this.buildPlatformPayload(platform, text, rows);
  }

  renderCitizenReceipt(
    platform: Platform,
    trackingCode: string,
    neighborhood: string,
    org: string,
    attachmentCount: number,
    reputationScore: number,
  ): RenderedMessagePayload {
    const levelInfo = evaluateCitizenLevel(reputationScore);
    const text =
      `┏━━━━━━━━━━━━━━━━━━━━━━━━┓\n` +
      `   🎉 *ثبت رسمی در میز تحریریه کازرون‌خبر*\n` +
      `┗━━━━━━━━━━━━━━━━━━━━━━━━┛\n\n` +
      `🔑 *کد رهگیری اختصاصی:* \`${trackingCode}\`\n` +
      `📍 *محدوده:* ${neighborhood}\n` +
      `🏛 *دستگاه مسئول:* ${org}\n` +
      `⏳ *شمارش معکوس پاسخگویی (SLA):* ۷ روز کاری (همراه با یادآور روز چهارم و هفتم)\n` +
      `📎 *مستندات پیوست:* ${toPersianDigits(attachmentCount)} فایل\n` +
      `🎖 *جایگاه شهروندی شما:* ${levelInfo.levelTitle} (${toPersianDigits(reputationScore)} امتیاز)\n\n` +
      `🔔 پرونده شما به همراه مستندات به *گروه هیئت تحریریه کازرون‌خبر* (بله، تلگرام و ایتا) مخابره گردید.`;

    return this.buildPlatformPayload(platform, text, [
      [
        { text: '🔍 رهگیری پرونده', callback_data: 'v35|track_menu|init' },
        { text: '🪪 پروفایل جامع من', callback_data: 'v35|my_profile|main' },
      ],
      [{ text: '🏠 بازگشت به منوی اصلی', callback_data: 'v35|cancel|now' }],
    ]);
  }

  renderEditorialDossierCard(
    report: any,
    author: any,
    attachmentCount: number,
    statusBadge: string,
    lastActorName?: string,
    lastReplyNote?: string,
  ): { baleText: string; eitaaText: string; baleKeyboard: any } {
    const platformBadgeMap: Record<string, string> = {
      BALE: '🟢 بله',
      TELEGRAM: '🔵 تلگرام',
      EITAA: '🟠 ایتا',
    };

    const isRep = author?.role === UserRole.REPORTER;
    // در حالت کاملاً ناشناس (isAnonymous) آیدی و نام فرستنده به طور کامل حتی در پنل خبرنگاران مخفی می‌شود
    const senderDisplay = report.isAnonymous
      ? '🕵️ کاملاً ناشناس (حریم خصوصی محافظت‌شده — بدون ثبت آیدی)'
      : `👤 ${author?.fullName || 'شهروند'} (${author?.username ? '@' + author.username : 'بدون آیدی'})` +
        (isRep ? ' [🎖 همکار افتخاری]' : '');

    const urgencyBadge =
      report.urgency === 'CRITICAL'
        ? '🚨 【فوری و اورژانسی — خطر جانی/حادثه】\n'
        : '';

    const timeNow = this.getPersianTime();
    const sourceBadge = platformBadgeMap[author?.platform || 'BALE'] || '🟢 بله';
    const displayBody = report.editedWallText || report.rawText;
    const slaLine = formatSlaCountdown(report.createdAt || new Date(), report.slaDeadlineAt, report.status);

    const baleText =
      `┏━━━━━━━━━━━━━━━━━━━━━━━━┓\n` +
      `   🚨 *پرونده مطالبه مردمی | میز تحریریه*\n` +
      `┗━━━━━━━━━━━━━━━━━━━━━━━━┛\n` +
      urgencyBadge +
      `📌 *کد رهگیری:* \`${report.trackingCode}\` ${report.isPinnedGolden ? '🌟 [مطالبه طلایی هفته]' : ''}\n` +
      `📊 *وضعیت:* 【 ${statusBadge} 】\n` +
      `${slaLine}\n` +
      `📲 *ورودی از:* ${sourceBadge} | 👁 بازدید تالار: ${toPersianDigits(report.viewCount || 1)}\n` +
      `📍 *محله/محدوده:* ${report.neighborhood || 'کازرون'}\n` +
      `🏛 *دستگاه مسئول:* ${report.targetOrganization || 'نامشخص'}\n` +
      `📎 *مستندات پیوست:* ${toPersianDigits(attachmentCount)} فایل\n` +
      `👍 *امضاهای پویش اهالی:* ${toPersianDigits(report.upvoteCount || 1)} از ۲۵ امضا\n` +
      `👥 *فرستنده:* ${senderDisplay}\n` +
      (lastActorName ? `⚡ *آخرین اقدام:* توسط «${lastActorName}» در ${timeNow}\n` : '') +
      (lastReplyNote ? `💬 *پاسخ ارسالی به شهروند:* «${lastReplyNote}»\n` : '') +
      (report.editorialNotes ? `🏛 *پاسخ رسمی دستگاه / یادداشت تحریریه:* «${report.editorialNotes}»\n` : '') +
      `━━━━━━━━━━━━━━━━━━━━\n` +
      `📝 *متن گزارش (قابل نمایش در تالار):*\n${displayBody}\n\n` +
      `🏛 @kazerun_khabar`;

    const eitaaText =
      `🚨 پرونده مطالبه مردمی | هیئت تحریریه کازرون‌خبر\n` +
      `────────────────────\n` +
      `📌 کد رهگیری: #${report.trackingCode.replace(/-/g, '_')}\n` +
      `📊 وضعیت: [ ${statusBadge} ]\n` +
      `${slaLine}\n` +
      `📲 ورودی از: ${sourceBadge}\n` +
      `📍 محله: ${report.neighborhood || 'کازرون'}\n` +
      `🏛 دستگاه مسئول: ${report.targetOrganization || 'نامشخص'}\n` +
      `👍 امضاهای اهالی: ${toPersianDigits(report.upvoteCount || 1)} نفر\n` +
      `────────────────────\n` +
      `📝 شرح گزارش:\n${displayBody}\n` +
      `────────────────────\n` +
      `#${(report.neighborhood || 'کازرون').replace(/\s+/g, '_')} #کازرون_خبر`;

    const baleKeyboard = {
      inline_keyboard: [
        [
          { text: '🌐 تایید و انتشار در تالار مطالبات', callback_data: `v35|ed_wall|${report.id}` },
          { text: '📢 انتشار همزمان در کانال‌ها (Cross-Post)', callback_data: `v35|ed_crosspost|${report.id}` },
        ],
        [
          { text: '✅ تاییدشده توسط خبرنگار میدانی', callback_data: `v35|ed_field_verify|${report.id}` },
          { text: '🌟 سنجاق مطالبه طلایی هفته', callback_data: `v35|ed_golden|${report.id}` },
        ],
        [
          { text: '✏️ ویرایش متن تالار', callback_data: `v35|ed_edittext|${report.id}` },
          { text: '🤖 تلخیص ۳ بولتی با هوش مصنوعی', callback_data: `v35|ed_ai_sum|${report.id}` },
        ],
        [
          { text: '🏛 ثبت پاسخ رسمی اداره / یادداشت', callback_data: `v35|ed_note|${report.id}` },
          { text: '✍️ ارسال پیام مستقیم به شهروند', callback_data: `v35|ed_reply|${report.id}` },
        ],
        [
          { text: '🕵️ ارجاع به خبرنگار', callback_data: `v35|ed_assign|${report.id}` },
          { text: '🏛 ابلاغ رسمی به اداره (شروع SLA)', callback_data: `v35|ed_gov|${report.id}` },
        ],
        [
          { text: '📄 صدور بیانیه / نامه اداری', callback_data: `v35|ed_letter|${report.id}` },
          { text: '📊 آمار لحظه‌ای پرونده', callback_data: `v35|ed_stats|${report.id}` },
        ],
        [{ text: '🎉 مشکل حل شد (نظرسنجی اهالی + صدور لوح سپاس)', callback_data: `v35|ed_resolve|${report.id}` }],
        [
          { text: '🗑 حذف از تالار', callback_data: `v35|ed_unwall|${report.id}` },
          { text: '❌ رد و بستن پرونده', callback_data: `v35|ed_reject|${report.id}` },
        ],
      ],
    };

    return { baleText, eitaaText, baleKeyboard };
  }

  renderReporterApplicationCard(app: any, user: any, statusBadge: string, actorName?: string) {
    const platBadge = user?.platform === Platform.TELEGRAM ? '🔵 تلگرام' : '🟢 بله';
    const specLabel =
      REPORTER_SPECIALTIES.find((s) => s.key === app.specialty)?.label || 'همکار رسانه‌ای و خبرنگار افتخاری';
    const samplesCount = Array.isArray(app.sampleMediaIds) ? app.sampleMediaIds.length : 0;

    const text =
      `┏━━━━━━━━━━━━━━━━━━━━━━━━┓\n` +
      `   🎖 *پرونده متقاضی همکاری و خبرنگاری*\n` +
      `┗━━━━━━━━━━━━━━━━━━━━━━━━┛\n` +
      `🆔 *کد پرونده:* \`${app.applicationCode}\`\n` +
      `📊 *وضعیت:* 【 ${statusBadge} 】\n` +
      `📲 *پلتفرم:* ${platBadge}\n` +
      `🎯 *حوزه تخصصی انتخابی:* *${specLabel}*\n` +
      `👤 *فرستنده:* ${app.fullName || user?.fullName || 'همشهری'} (${user?.username ? '@' + user.username : 'بدون آیدی'})\n` +
      `📎 *نمونه‌کارهای پیوست:* ${toPersianDigits(samplesCount)} فایل\n` +
      (actorName ? `⚡ *بررسی توسط:* ${actorName} (${this.getPersianTime()})\n` : '') +
      `━━━━━━━━━━━━━━━━━━━━\n` +
      `📝 *متن معرفی، شماره تماس، مهارت‌ها و سوابق:*\n${app.resumeText || 'توضیحات متنی ثبت نشده'}`;

    const keyboard = {
      inline_keyboard: [
        [{ text: '✅ تایید عضویت در تیم خبرنگاران و تولید محتوا', callback_data: `v35|rep_approve|${app.id}` }],
        [
          { text: '⭐ امتیاز کیفی ۵ ستاره', callback_data: `v35|rep_rate|${app.userId}_5` },
          { text: '🎫 ارسال کارت دعوت نشست خبری', callback_data: `v35|rep_invite|${app.userId}` },
        ],
        [
          { text: '💬 ارسال پیام مستقیم به متقاضی', callback_data: `v35|rep_reqdocs|${app.id}` },
          { text: '❌ رد درخواست', callback_data: `v35|rep_reject|${app.id}` },
        ],
      ],
    };

    return { text, keyboard };
  }
}