import { SHAMSI_MONTH_NAMES } from '../constants/kazerun-glossary.constant';

const PERSIAN_DIGITS = ['۰', '۱', '۲', '۳', '۴', '۵', '۶', '۷', '۸', '۹'];

export function toPersianDigits(input: string | number): string {
  return String(input).replace(/\d/g, (d) => PERSIAN_DIGITS[Number(d)] || d);
}

export function toEnglishDigits(input: string): string {
  return String(input)
    .replace(/[۰-۹]/g, (d) => String(PERSIAN_DIGITS.indexOf(d)))
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));
}

export function generateTrackingCode(prefix = 'KZ'): string {
  const num = Math.floor(1000 + Math.random() * 9000);
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let suffix = '';
  for (let i = 0; i < 4; i++) {
    suffix += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return `${prefix}-${num}-${suffix}`;
}

export function getCurrentShamsiDate(): {
  year: number;
  month: number;
  day: number;
  monthName: string;
  formatted: string;
  numericSlash: string;
  weekKey: string;
} {
  try {
    const now = new Date();
    const parts = new Intl.DateTimeFormat('en-US-u-ca-persian', {
      timeZone: 'Asia/Tehran',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
    }).formatToParts(now);

    const year = Number(parts.find((p) => p.type === 'year')?.value || 1405);
    const month = Number(parts.find((p) => p.type === 'month')?.value || 8);
    const day = Number(parts.find((p) => p.type === 'day')?.value || 20);
    const monthName = SHAMSI_MONTH_NAMES[month] || 'آبان';
    const weekNum = Math.ceil(((month - 1) * 30 + day) / 7);

    return {
      year,
      month,
      day,
      monthName,
      formatted: `${toPersianDigits(day)} ${monthName} ${toPersianDigits(year)}`,
      numericSlash: `${year}/${month}/${day}`,
      weekKey: `${year}-W${weekNum}`,
    };
  } catch {
    return {
      year: 1405,
      month: 8,
      day: 20,
      monthName: 'آبان',
      formatted: '۲۰ آبان ۱۴۰۵',
      numericSlash: '1405/8/20',
      weekKey: '1405-W33',
    };
  }
}

/**
 * محاسبه زمان‌سنج مهلت قانونی ۷ روزه پاسخگویی دستگاه‌های اجرایی (SLA Countdown Timer)
 */
export function formatSlaCountdown(createdAt: Date | string, slaDeadlineAt?: Date | string | null, status?: string): string {
  if (status === 'RESOLVED') {
    return '🟢 تعیین تکلیف شده و برطرف گردید';
  }
  const baseTime = slaDeadlineAt
    ? new Date(slaDeadlineAt).getTime()
    : new Date(createdAt).getTime() + 7 * 24 * 60 * 60 * 1000;
  const diffMs = baseTime - Date.now();

  if (diffMs <= 0) {
    const overdueDays = Math.max(1, Math.floor(Math.abs(diffMs) / (24 * 60 * 60 * 1000)));
    return `🚨 اخطار معوق قانونی (${toPersianDigits(overdueDays)} روز از مهلت ۷ روزه اداره گذشته است!)`;
  }

  const days = Math.floor(diffMs / (24 * 60 * 60 * 1000));
  const hours = Math.floor((diffMs % (24 * 60 * 60 * 1000)) / (60 * 60 * 1000));
  return `⏳ مهلت قانونی پاسخگویی اداره: ${toPersianDigits(days)} روز و ${toPersianDigits(hours)} ساعت باقیمانده`;
}

/**
 * ارزیابی سطح شهروندی و مدال‌های اختصاصی مفاخر کازرون
 */
export function evaluateCitizenLevel(
  reputationScore: number,
  quizScore = 0,
  quizWins = 0,
  maxSurvivalStreak = 0,
): {
  levelTitle: string;
  nextThreshold: number;
  earnedMedals: string[];
} {
  const total = reputationScore + Math.floor(quizScore / 2);
  const medals: string[] = ['🌱 شهروند مسئول کازرون'];

  if (reputationScore >= 40) medals.push('🔥 پیگیر دغدغه‌مند محله');
  if (reputationScore >= 200) medals.push('🌿 نشان افتخار سلمان فارسی');
  if (quizWins >= 3 || reputationScore >= 100) medals.push('🎖 مدال شجاعت ناصر دیوان کازرونی');
  if (quizScore >= 100 || maxSurvivalStreak >= 5) medals.push('🏛 سفیر تاریخ بیشاپور');
  if (quizScore >= 250 || maxSurvivalStreak >= 10) medals.push('🍇 یار فرهیخته دیار دوان و نرگس‌زار');

  if (total >= 350) {
    return { levelTitle: '💎 سفیر طلایی کازرون‌خبر', nextThreshold: 600, earnedMedals: medals };
  }
  if (total >= 150) {
    return { levelTitle: '🦅 دیده‌بان افتخاری شهر', nextThreshold: 350, earnedMedals: medals };
  }
  if (total >= 50) {
    return { levelTitle: '🔥 همشهری پیگیر محله', nextThreshold: 150, earnedMedals: medals };
  }
  return { levelTitle: '🌱 شهروند دغدغه‌مند', nextThreshold: 50, earnedMedals: medals };
}

export function rebrandChannelPost(rawText: string): string {
  if (!rawText) return '';
  const cleanedLines = rawText
    .split('\n')
    .map((line) =>
      line
        .replace(/@[a-zA-Z0-9_]{3,}/g, '@kazerun_khabar')
        .replace(/https?:\/\/(t\.me|ble\.ir|eitaa\.com|rubika\.ir)\/[^\s]+/gi, '')
        .trim(),
    )
    .filter((line, idx, arr) => {
      if (!line && idx > 0 && !arr[idx - 1]) return false;
      if (/^(کانال|عضویت|لینک|جهت تبلیغات|تبلیغات)/i.test(line)) return false;
      return true;
    });

  let body = cleanedLines.join('\n').replace(/(@kazerun_khabar\s*){2,}/g, '@kazerun_khabar').trim();
  if (!body.includes('@kazerun_khabar')) {
    body += `\n\n🏛 رسانه مردمی «کازرون‌خبر»\n🆔 @kazerun_khabar`;
  }
  return body;
}