import { Injectable, Logger } from '@nestjs/common';
import { Platform } from '@prisma/client';
import { RenderedMessagePayload } from '../ui-renderer/platform-ui.renderer';
import { MediaItem } from '../../infrastructure/redis/session-state.service';

@Injectable()
export class MultiPlatformHub {
  private readonly logger = new Logger(MultiPlatformHub.name);
  private readonly MAX_SAFE_TEXT_LEN = 3850;

  readonly baleToken = process.env.BALE_BOT_TOKEN || '';
  readonly baleEditorialChatId = process.env.BALE_EDITORIAL_CHAT_ID || '5195229364';
  readonly baleChannelId = process.env.BALE_CHANNEL_ID || '4461831981';

  readonly telegramToken = process.env.TELEGRAM_BOT_TOKEN || '';
  readonly telegramEditorialChatId = process.env.TELEGRAM_EDITORIAL_CHAT_ID || '';
  readonly telegramChannelId = process.env.TELEGRAM_CHANNEL_ID || '';

  readonly eitaaToken = process.env.EITAA_BOT_TOKEN || '';
  readonly eitaaEditorialChatId = process.env.EITAA_EDITORIAL_CHAT_ID || '';

  // روبیکا به درخواست مدیر کاملاً غیرفعال شده است
  readonly rubikaToken = '';

  private enforceSafeLength(text: string): string {
    if (!text || text.length <= this.MAX_SAFE_TEXT_LEN) return text;
    const sliced = text.slice(0, this.MAX_SAFE_TEXT_LEN);
    const lastNewline = sliced.lastIndexOf('\n');
    return (lastNewline > 2500 ? sliced.slice(0, lastNewline) : sliced) + '\n... (ادامه در صفحه بعد)';
  }

  async answerCallbackQuery(platform: Platform, callbackQueryId: string, text: string): Promise<void> {
    if (!callbackQueryId) return;
    try {
      if (platform === Platform.BALE && this.baleToken) {
        await fetch(`https://tapi.bale.ai/bot${this.baleToken}/answerCallbackQuery`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            callback_query_id: callbackQueryId,
            text,
            show_alert: false,
          }),
        });
      } else if (platform === Platform.TELEGRAM && this.telegramToken) {
        await fetch(`https://api.telegram.org/bot${this.telegramToken}/answerCallbackQuery`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            callback_query_id: callbackQueryId,
            text,
            show_alert: false,
          }),
        });
      }
    } catch {}
  }

  async sendPlatformMessage(
    platform: Platform,
    chatId: string,
    payload: RenderedMessagePayload,
    allowChannelPost = false,
  ): Promise<string | null> {
    if (!allowChannelPost && String(chatId) === String(this.baleChannelId)) {
      this.logger.warn('⛔ قفل امنیتی: جلوگیری از ارسال پیام خودکار به کانال رسمی کازرون‌خبر.');
      return null;
    }

    const safeText = this.enforceSafeLength(payload.text);

    if (platform === Platform.BALE) {
      if (!this.baleToken || this.baleToken.includes('YOUR_')) return null;
      return this.sendBaleMessage(chatId, { ...payload, text: safeText });
    }

    if (platform === Platform.TELEGRAM) {
      if (!this.telegramToken || this.telegramToken.includes('YOUR_')) return null;
      return this.sendTelegramMessage(chatId, { ...payload, text: safeText });
    }

    if (platform === Platform.EITAA) {
      return this.sendEitaaMessage(chatId, safeText);
    }

    return null;
  }

  private async sendBaleMessage(
    chatId: string,
    payload: RenderedMessagePayload,
  ): Promise<string | null> {
    try {
      const body: Record<string, any> = {
        chat_id: chatId,
        text: payload.text,
      };
      if (payload.replyMarkup) body.reply_markup = payload.replyMarkup;

      const res = await fetch(`https://tapi.bale.ai/bot${this.baleToken}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data: any = await res.json();
      return data?.result?.message_id ? String(data.result.message_id) : null;
    } catch (err) {
      this.logger.error(`خطا در ارسال پیام به بله: ${(err as Error).message}`);
      return null;
    }
  }

  private toTelegramHtml(text: string): string {
    const escaped = text
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
    return escaped
      .replace(/\*([^\n*]+)\*/g, "<b>$1</b>")
      .replace(/`([^\n`]+)`/g, "<code>$1</code>");
  }

  private async sendTelegramMessage(
    chatId: string,
    payload: RenderedMessagePayload,
  ): Promise<string | null> {
    try {
      const body: Record<string, any> = {
        chat_id: chatId,
        text: this.toTelegramHtml(payload.text),
        parse_mode: "HTML",
      };
      if (payload.replyMarkup) body.reply_markup = payload.replyMarkup;

      const res = await fetch(`https://api.telegram.org/bot${this.telegramToken}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data: any = await res.json();
      return data?.result?.message_id ? String(data.result.message_id) : null;
    } catch (err) {
      this.logger.error(`خطا در ارسال پیام به تلگرام: ${(err as Error).message}`);
      return null;
    }
  }

  async sendEitaaMessage(chatId: string, text: string): Promise<string | null> {
    if (!this.eitaaToken || !chatId || this.eitaaToken.includes('YOUR_')) return null;
    try {
      const res = await fetch(`https://eitaayar.ir/api/${this.eitaaToken}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: chatId,
          text: this.enforceSafeLength(text),
        }),
      });
      const data: any = await res.json();
      return data?.result?.message_id ? String(data.result.message_id) : 'sent';
    } catch (err) {
      this.logger.error(`خطا در ارسال به گروه تحریریه ایتا: ${(err as Error).message}`);
      return null;
    }
  }

  async sendBufferDocument(
    platform: Platform,
    chatId: string,
    contentBuffer: Buffer,
    fileName: string,
    caption: string,
  ): Promise<void> {
    try {
      const form = new FormData();
      form.append('chat_id', chatId);
      form.append('caption', caption);
      const blob = new Blob([contentBuffer as any], { type: 'text/csv;charset=utf-8' });
      form.append('document', blob, fileName);

      if (platform === Platform.TELEGRAM && this.telegramToken) {
        await fetch(`https://api.telegram.org/bot${this.telegramToken}/sendDocument`, {
          method: 'POST',
          body: form,
        });
      } else if (this.baleToken) {
        await fetch(`https://tapi.bale.ai/bot${this.baleToken}/sendDocument`, {
          method: 'POST',
          body: form,
        });
      }
    } catch (err) {
      this.logger.error(`خطا در ارسال فایل مستند: ${(err as Error).message}`);
    }
  }

  async sendBufferDocumentToBale(
    chatId: string,
    contentBuffer: Buffer,
    fileName: string,
    caption: string,
  ): Promise<void> {
    return this.sendBufferDocument(Platform.BALE, chatId, contentBuffer, fileName, caption);
  }

  async editEditorialCard(
    platform: Platform,
    chatId: string,
    messageId: string,
    text: string,
    replyMarkup?: any,
  ): Promise<void> {
    if (!messageId) return;
    try {
      if (platform === Platform.TELEGRAM && this.telegramToken) {
        await fetch(`https://api.telegram.org/bot${this.telegramToken}/editMessageText`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            chat_id: chatId,
            message_id: Number(messageId),
            text: this.toTelegramHtml(this.enforceSafeLength(text)),
            parse_mode: "HTML",
            reply_markup: replyMarkup,
          }),
        });
      } else if (platform === Platform.BALE && this.baleToken) {
        await fetch(`https://tapi.bale.ai/bot${this.baleToken}/editMessageText`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            chat_id: chatId,
            message_id: Number(messageId),
            text: this.enforceSafeLength(text),
            reply_markup: replyMarkup,
          }),
        });
      }
    } catch {}
  }

  async downloadMediaBuffer(
    sourcePlatform: string,
    fileId: string,
  ): Promise<{ buffer: Buffer; fileName: string; mimeType: string } | null> {
    try {
      let apiBase = '';
      let fileBase = '';
      if (sourcePlatform === 'TELEGRAM' && this.telegramToken) {
        apiBase = `https://api.telegram.org/bot${this.telegramToken}`;
        fileBase = `https://api.telegram.org/file/bot${this.telegramToken}`;
      } else if (sourcePlatform === 'BALE' && this.baleToken) {
        apiBase = `https://tapi.bale.ai/bot${this.baleToken}`;
        fileBase = `https://tapi.bale.ai/file/bot${this.baleToken}`;
      } else {
        return null;
      }

      const metaRes = await fetch(`${apiBase}/getFile?file_id=${encodeURIComponent(fileId)}`);
      const metaData: any = await metaRes.json();
      const filePath = metaData?.result?.file_path;
      if (!filePath) return null;

      const fileRes = await fetch(`${fileBase}/${filePath}`);
      if (!fileRes.ok) return null;
      const arrayBuf = await fileRes.arrayBuffer();
      const fileName = filePath.split('/').pop() || `media_${Date.now()}`;
      const mimeType = fileRes.headers.get('content-type') || 'application/octet-stream';

      return { buffer: Buffer.from(arrayBuf), fileName, mimeType };
    } catch (err) {
      this.logger.error(`خطا در دانلود فایل از ${sourcePlatform}: ${(err as Error).message}`);
      return null;
    }
  }

  async sendMediaToBale(
    chatId: string,
    media: MediaItem,
    caption: string,
  ): Promise<void> {
    if (String(chatId) === String(this.baleChannelId) || !this.baleToken) return;
    const baseUrl = `https://tapi.bale.ai/bot${this.baleToken}`;
    const endpoint =
      media.type === 'IMAGE'
        ? 'sendPhoto'
        : media.type === 'VIDEO'
        ? 'sendVideo'
        : media.type === 'VOICE'
        ? 'sendAudio'
        : 'sendDocument';
    const field =
      media.type === 'IMAGE'
        ? 'photo'
        : media.type === 'VIDEO'
        ? 'video'
        : media.type === 'VOICE'
        ? 'audio'
        : 'document';

    try {
      if (media.sourcePlatform === 'BALE') {
        await fetch(`${baseUrl}/${endpoint}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ chat_id: chatId, [field]: media.fileId, caption }),
        });
        return;
      }

      const downloaded = await this.downloadMediaBuffer(media.sourcePlatform, media.fileId);
      if (downloaded) {
        const form = new FormData();
        form.append('chat_id', chatId);
        form.append('caption', caption);
        const blob = new Blob([downloaded.buffer as any], { type: downloaded.mimeType });
        form.append(field, blob, downloaded.fileName);
        await fetch(`${baseUrl}/${endpoint}`, { method: 'POST', body: form });
        return;
      }

      await this.sendPlatformMessage(Platform.BALE, chatId, {
        text: `${caption}\n📎 [فایل چندرسانه‌ای ارسال‌شده در ${media.sourcePlatform}]`,
      });
    } catch (err) {
      this.logger.error(`خطا در ارسال فایل چندرسانه‌ای به بله: ${(err as Error).message}`);
    }
  }

  async sendMediaToTelegram(
    chatId: string,
    media: MediaItem,
    caption: string,
  ): Promise<void> {
    if (!this.telegramToken || !chatId) return;
    const baseUrl = `https://api.telegram.org/bot${this.telegramToken}`;
    const endpoint =
      media.type === 'IMAGE'
        ? 'sendPhoto'
        : media.type === 'VIDEO'
        ? 'sendVideo'
        : media.type === 'VOICE'
        ? 'sendVoice'
        : 'sendDocument';
    const field =
      media.type === 'IMAGE'
        ? 'photo'
        : media.type === 'VIDEO'
        ? 'video'
        : media.type === 'VOICE'
        ? 'voice'
        : 'document';

    try {
      if (media.sourcePlatform === 'TELEGRAM') {
        await fetch(`${baseUrl}/${endpoint}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ chat_id: chatId, [field]: media.fileId, caption }),
        });
        return;
      }

      const downloaded = await this.downloadMediaBuffer(media.sourcePlatform, media.fileId);
      if (downloaded) {
        const form = new FormData();
        form.append('chat_id', chatId);
        form.append('caption', caption);
        const blob = new Blob([downloaded.buffer as any], { type: downloaded.mimeType });
        form.append(field, blob, downloaded.fileName);
        await fetch(`${baseUrl}/${endpoint}`, { method: 'POST', body: form });
      }
    } catch (err) {
      this.logger.error(`خطا در ارسال فایل به تلگرام: ${(err as Error).message}`);
    }
  }

  async sendMediaToEitaa(chatId: string, media: MediaItem, caption: string): Promise<void> {
    if (!this.eitaaToken || !chatId || this.eitaaToken.includes('YOUR_')) return;
    try {
      const downloaded = await this.downloadMediaBuffer(media.sourcePlatform, media.fileId);
      if (!downloaded) return;

      const form = new FormData();
      form.append('chat_id', chatId);
      form.append('caption', caption);
      const blob = new Blob([downloaded.buffer as any], { type: downloaded.mimeType });
      form.append('file', blob, downloaded.fileName);

      await fetch(`https://eitaayar.ir/api/${this.eitaaToken}/sendFile`, {
        method: 'POST',
        body: form,
      });
    } catch {}
  }

  /**
   * انتشار همزمان (Cross-Posting) یک متن تاییدشده در کانال‌ها و گروه‌های بله، تلگرام و ایتا با قالب‌بندی اختصاصی هر پلتفرم
   */
  async crossPostOfficialNews(rawText: string): Promise<{ bale: boolean; telegram: boolean; eitaa: boolean }> {
    const watermarkText = rawText.includes('@kazerun_khabar')
      ? rawText
      : `${rawText}\n\n🏛 رسانه مردمی «کازرون‌خبر»\n🆔 @kazerun_khabar`;

    const res = { bale: false, telegram: false, eitaa: false };

    if (this.baleChannelId && this.baleToken) {
      const id = await this.sendPlatformMessage(
        Platform.BALE,
        this.baleChannelId,
        { text: watermarkText },
        true,
      );
      res.bale = Boolean(id);
    }

    if (this.telegramChannelId && this.telegramToken) {
      const id = await this.sendPlatformMessage(
        Platform.TELEGRAM,
        this.telegramChannelId,
        { text: watermarkText },
        true,
      );
      res.telegram = Boolean(id);
    }

    if (this.eitaaEditorialChatId && this.eitaaToken) {
      const id = await this.sendEitaaMessage(
        this.eitaaEditorialChatId,
        watermarkText.replace(/\*/g, '').replace(/`/g, ''),
      );
      res.eitaa = Boolean(id);
    }

    return res;
  }

  async dispatchToEditorialGroups(params: {
    baleCardText: string;
    eitaaCardText: string;
    baleKeyboard: any;
    attachments: MediaItem[];
    trackingCode: string;
    neighborhood: string;
  }): Promise<{ baleMessageId?: string; telegramMessageId?: string; eitaaMessageId?: string }> {
    const result: { baleMessageId?: string; telegramMessageId?: string; eitaaMessageId?: string } = {};

    if (this.baleEditorialChatId && this.baleToken && !this.baleToken.includes('YOUR_')) {
      const baleMsgId = await this.sendPlatformMessage(Platform.BALE, this.baleEditorialChatId, {
        text: params.baleCardText,
        replyMarkup: params.baleKeyboard,
      });
      if (baleMsgId) result.baleMessageId = baleMsgId;

      for (let i = 0; i < params.attachments.length; i++) {
        await this.sendMediaToBale(
          this.baleEditorialChatId,
          params.attachments[i],
          `📎 پیوست ${i + 1} از ${params.attachments.length} | پرونده [${params.trackingCode}] — 📍 ${params.neighborhood} | 🏛 @kazerun_khabar`,
        );
      }
    }

    if (this.telegramEditorialChatId && this.telegramToken && !this.telegramToken.includes('YOUR_')) {
      const tgMsgId = await this.sendPlatformMessage(Platform.TELEGRAM, this.telegramEditorialChatId, {
        text: params.baleCardText,
        replyMarkup: params.baleKeyboard,
      });
      if (tgMsgId) result.telegramMessageId = tgMsgId;

      for (let i = 0; i < params.attachments.length; i++) {
        await this.sendMediaToTelegram(
          this.telegramEditorialChatId,
          params.attachments[i],
          `📎 پیوست ${i + 1} از ${params.attachments.length} | پرونده [${params.trackingCode}] — 📍 ${params.neighborhood} | 🏛 @kazerun_khabar`,
        );
      }
    }

    if (this.eitaaEditorialChatId && this.eitaaToken && !this.eitaaToken.includes('YOUR_')) {
      const eitaaMsgId = await this.sendEitaaMessage(this.eitaaEditorialChatId, params.eitaaCardText);
      if (eitaaMsgId) result.eitaaMessageId = eitaaMsgId;

      for (let i = 0; i < params.attachments.length; i++) {
        await this.sendMediaToEitaa(
          this.eitaaEditorialChatId,
          params.attachments[i],
          `📎 پیوست ${i + 1} | پرونده #${params.trackingCode.replace(/-/g, '_')} — 📍 ${params.neighborhood} | @kazerun_khabar`,
        );
      }
    }

    return result;
  }
}