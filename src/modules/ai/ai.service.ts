import { Injectable, Logger } from '@nestjs/common';

@Injectable()
export class AiService {
  private readonly logger = new Logger(AiService.name);

  private getApiKey(): string {
    return (
      process.env.GEMINI_API_KEY ||
      process.env.AI_API_KEY ||
      process.env.GROQ_API_KEY ||
      ''
    ).trim();
  }

  /**
   * تلخیص متن طولانی روابط‌عمومی ادارات یا اخبار به ۳ بولت خبری استاندارد
   */
  async summarizePRTextToThreeBullets(rawText: string): Promise<string> {
    const clean = (rawText || '').trim();
    if (!clean) return '⚠️ متنی برای تلخیص ارسال نشده است.';

    const key = this.getApiKey();
    if (key && key.startsWith('AIza')) {
      try {
        const res = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${encodeURIComponent(key)}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              contents: [
                {
                  parts: [
                    {
                      text:
                        `تو سردبیر رسانه محلی «کازرون‌خبر» هستی. متن طولانی زیر را دقیقاً در ۳ بولت خبری کوتاه، رسمی و جذاب با تیتر و هشتگ #کازرون_خبر خلاصه کن:\n\n` +
                        clean,
                    },
                  ],
                },
              ],
            }),
          },
        );
        const data: any = await res.json();
        const out = data?.candidates?.[0]?.content?.parts?.[0]?.text;
        if (out) return out.trim();
      } catch (err) {
        this.logger.warn(`AI API fallback used: ${(err as Error).message}`);
      }
    }

    // موتور هوشمند بومی پشتیبان (بدون نیاز به اینترنت یا سهمیه خارجی)
    const sentences = clean
      .replace(/\n+/g, '. ')
      .split(/[.!؟?\n]+/)
      .map((s) => s.trim())
      .filter((s) => s.length > 20);

    const headline = sentences[0] ? sentences[0].slice(0, 95) : clean.slice(0, 80);
    const b1 = sentences[0] || clean.slice(0, 140);
    const b2 = sentences[1] || 'این موضوع در راستای پیگیری مطالبات شهروندان و بهبود خدمات‌رسانی در سطح شهرستان کازرون اعلام شده است.';
    const b3 = sentences[sentences.length - 1] && sentences.length > 2
      ? sentences[sentences.length - 1]
      : 'جزئیات تکمیلی و روند اجرایی این مصوبه از طریق رسانه مردمی «کازرون‌خبر» اطلاع‌رسانی خواهد شد.';

    return (
      `📰 *${headline}*\n` +
      `━━━━━━━━━━━━━━━━━━━━\n` +
      `🔹 *نکته اول:* ${b1}\n\n` +
      `🔹 *نکته دوم:* ${b2}\n\n` +
      `🔹 *نکته سوم:* ${b3}\n` +
      `━━━━━━━━━━━━━━━━━━━━\n` +
      `🏛 *رسانه مردمی «کازرون‌خبر»*\n` +
      `🆔 @kazerun_khabar #کازرون_خبر #کازرون`
    );
  }
}
