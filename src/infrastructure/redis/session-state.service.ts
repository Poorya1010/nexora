import { Injectable, OnModuleDestroy, Logger } from '@nestjs/common';
import Redis from 'ioredis';
import { Platform, ReporterSpecialty } from '@prisma/client';

export interface MediaItem {
  type: 'IMAGE' | 'VIDEO' | 'VOICE' | 'DOCUMENT';
  fileId: string;
  sourcePlatform: string;
  mimeType?: string;
  fileSize?: number;
}

export interface UserSessionData {
  step: string;
  reportDraft: {
    neighborhood?: string;
    targetOrganization?: string;
    rawText?: string;
    isAnonymous?: boolean;
    showAuthorProfile?: boolean;
    isUrgentHazard?: boolean;
    isDevelopmentIdea?: boolean;
    attachments: MediaItem[];
  };
  reporterDraft?: {
    specialty?: ReporterSpecialty;
    fullName?: string;
    phoneNumber?: string;
    neighborhood?: string;
    resumeText?: string;
    sampleMedia: MediaItem[];
  };
  skillTestStep?: number;
  skillTestScore?: number;
  editorialTargetReportId?: string;
  editorialTargetAppId?: string;
  editorialCardMessageId?: string;
}

@Injectable()
export class SessionStateService implements OnModuleDestroy {
  private readonly logger = new Logger(SessionStateService.name);
  readonly redis: Redis;
  private readonly memoryFallback = new Map<string, string>();
  private readonly rateLimitMemory = new Map<string, { count: number; expiresAt: number }>();
  private readonly bannedUsersMemory = new Set<string>();
  private readonly editorialNotesMemory: string[] = [];
  private readonly scheduledQueueMemory: Array<{ id: string; text: string; createdAt: string }> = [];
  private readonly moduleHitsMemory: Record<string, number> = {
    calendar: 0,
    weather: 0,
    report_submit: 0,
    reporter_hub: 0,
    open_projects: 0,
    feedback_box: 0,
    referral_card: 0,
  };

  constructor() {
    const redisUrl = process.env.REDIS_URL || 'redis://127.0.0.1:6379';
    this.redis = new Redis(redisUrl, {
      maxRetriesPerRequest: 2,
      enableOfflineQueue: false,
      lazyConnect: true,
    });
    this.redis.connect().catch(() => {
      this.logger.warn('⚠️ استفاده از حافظه داخلی پشتیبان برای نشست‌ها و آمار.');
    });
  }

  private getKey(platform: Platform, userId: string): string {
    return `kz:v8:sess:${platform}:${userId}`;
  }

  async checkRateLimit(
    platform: Platform,
    userId: string,
    maxRequests = 12,
    windowSeconds = 5,
  ): Promise<{ allowed: boolean; retryAfterSec: number }> {
    const key = `kz:v8:rl:${platform}:${userId}`;
    const now = Date.now();
    try {
      const current = await this.redis.incr(key);
      if (current === 1) {
        await this.redis.expire(key, windowSeconds);
      }
      if (current > maxRequests) {
        const ttl = await this.redis.ttl(key);
        return { allowed: false, retryAfterSec: Math.max(1, ttl > 0 ? ttl : windowSeconds) };
      }
      return { allowed: true, retryAfterSec: 0 };
    } catch {
      const mem = this.rateLimitMemory.get(key);
      if (!mem || now > mem.expiresAt) {
        this.rateLimitMemory.set(key, { count: 1, expiresAt: now + windowSeconds * 1000 });
        return { allowed: true, retryAfterSec: 0 };
      }
      mem.count += 1;
      if (mem.count > maxRequests) {
        return { allowed: false, retryAfterSec: Math.ceil((mem.expiresAt - now) / 1000) };
      }
      return { allowed: true, retryAfterSec: 0 };
    }
  }

  async isUserBanned(userId: string): Promise<boolean> {
    if (this.bannedUsersMemory.has(userId)) return true;
    try {
      const isMem = await this.redis.sismember('kz:v8:banned_users', userId);
      return Boolean(isMem);
    } catch {
      return false;
    }
  }

  async setUserBan(userId: string, banned: boolean): Promise<void> {
    if (banned) {
      this.bannedUsersMemory.add(userId);
      try {
        await this.redis.sadd('kz:v8:banned_users', userId);
      } catch {}
    } else {
      this.bannedUsersMemory.delete(userId);
      try {
        await this.redis.srem('kz:v8:banned_users', userId);
      } catch {}
    }
  }

  async addEditorialNote(note: string): Promise<void> {
    const entry = `📌 [${new Date().toLocaleTimeString('fa-IR', { timeZone: 'Asia/Tehran' })}] ${note}`;
    this.editorialNotesMemory.unshift(entry);
    try {
      await this.redis.lpush('kz:v8:editorial_notebook', entry);
      await this.redis.ltrim('kz:v8:editorial_notebook', 0, 19);
    } catch {}
  }

  async getEditorialNotes(): Promise<string[]> {
    try {
      const list = await this.redis.lrange('kz:v8:editorial_notebook', 0, 15);
      if (list && list.length > 0) return list;
    } catch {}
    return this.editorialNotesMemory.slice(0, 15);
  }

  async enqueueScheduledPost(text: string): Promise<number> {
    const item = {
      id: `Q-${Date.now().toString().slice(-4)}`,
      text,
      createdAt: new Date().toISOString(),
    };
    this.scheduledQueueMemory.push(item);
    try {
      await this.redis.rpush('kz:v8:scheduled_queue', JSON.stringify(item));
      return await this.redis.llen('kz:v8:scheduled_queue');
    } catch {
      return this.scheduledQueueMemory.length;
    }
  }

  async popNextScheduledPost(): Promise<{ id: string; text: string } | null> {
    try {
      const raw = await this.redis.lpop('kz:v8:scheduled_queue');
      if (raw) return JSON.parse(raw);
    } catch {}
    return this.scheduledQueueMemory.shift() || null;
  }

  async getScheduledQueueList(): Promise<Array<{ id: string; text: string }>> {
    try {
      const rawList = await this.redis.lrange('kz:v8:scheduled_queue', 0, 10);
      if (rawList && rawList.length > 0) {
        return rawList.map((r) => JSON.parse(r));
      }
    } catch {}
    return this.scheduledQueueMemory.slice(0, 10);
  }

  async getSession(platform: Platform, userId: string): Promise<UserSessionData> {
    const key = this.getKey(platform, userId);
    try {
      const raw = await this.redis.get(key);
      if (raw) return JSON.parse(raw);
    } catch {
      const mem = this.memoryFallback.get(key);
      if (mem) return JSON.parse(mem);
    }
    return {
      step: 'IDLE',
      reportDraft: { attachments: [] },
    };
  }

  async saveSession(platform: Platform, userId: string, data: UserSessionData): Promise<void> {
    const key = this.getKey(platform, userId);
    const serialized = JSON.stringify(data);
    this.memoryFallback.set(key, serialized);
    try {
      await this.redis.set(key, serialized, 'EX', 3600 * 12);
    } catch {}
  }

  async clearSession(platform: Platform, userId: string): Promise<void> {
    const key = this.getKey(platform, userId);
    this.memoryFallback.delete(key);
    try {
      await this.redis.del(key);
    } catch {}
  }

  async incrementModuleHit(moduleKey: string): Promise<void> {
    if (!(moduleKey in this.moduleHitsMemory)) return;
    this.moduleHitsMemory[moduleKey] = (this.moduleHitsMemory[moduleKey] || 0) + 1;
    try {
      await this.redis.hincrby('kz:v8:analytics:hits', moduleKey, 1);
    } catch {}
  }

  async getModuleHitsSummary(): Promise<Record<string, number>> {
    try {
      const raw = await this.redis.hgetall('kz:v8:analytics:hits');
      if (raw && Object.keys(raw).length > 0) {
        const out: Record<string, number> = { ...this.moduleHitsMemory };
        for (const k of Object.keys(this.moduleHitsMemory)) {
          if (raw[k] !== undefined) out[k] = Number(raw[k]) || 0;
        }
        return out;
      }
    } catch {}
    return { ...this.moduleHitsMemory };
  }

  async acquireEditorialLock(reportId: string, actorName: string): Promise<{ locked: boolean; holder?: string }> {
    const key = `kz:v8:lock:rep:${reportId}`;
    try {
      const current = await this.redis.get(key);
      if (current && current !== actorName) {
        return { locked: true, holder: current };
      }
      await this.redis.set(key, actorName, 'EX', 12);
      return { locked: false };
    } catch {
      return { locked: false };
    }
  }

  async onModuleDestroy() {
    try {
      await this.redis.quit();
    } catch {}
  }
}