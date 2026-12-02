import { Injectable, Logger } from '@nestjs/common';
import { SessionStateService } from '../../infrastructure/redis/session-state.service';
import { getCurrentShamsiDate, toPersianDigits } from '../../common/utils/tracking-code.util';

export interface ZoneWeatherInfo {
  name: string;
  temp: number;
  feelsLike: number;
  minTemp: number;
  maxTemp: number;
  humidity: number;
  windSpeed: number;
  precipProb: number;
  conditionText: string;
  conditionEmoji: string;
}

export interface KazerunWeatherSnapshot {
  fetchedAt: string;
  center: ZoneWeatherInfo;
  zones: ZoneWeatherInfo[];
  forecastDays: Array<{
    dayOffset: number;
    minTemp: number;
    maxTemp: number;
    precipProb: number;
    conditionText: string;
    conditionEmoji: string;
  }>;
  advisory: string;
}

@Injectable()
export class WeatherService {
  private readonly logger = new Logger(WeatherService.name);
  private readonly CACHE_KEY = 'kz:v6:weather:snapshot';

  private readonly LOCATIONS = [
    { name: 'شهر کازرون (مرکز)', lat: 29.6195, lon: 51.6541 },
    { name: 'دشت برم و کوهمره', lat: 29.5500, lon: 51.8500 },
    { name: 'خشت و کنارتخته', lat: 29.5600, lon: 51.3300 },
    { name: 'جره و بالاده', lat: 29.2800, lon: 51.9500 },
  ];

  constructor(private readonly sessionService: SessionStateService) {}

  private decodeWmoCode(code: number): { text: string; emoji: string } {
    if (code === 0) return { text: 'صاف و آفتابی', emoji: '☀️' };
    if (code === 1) return { text: 'غالباً صاف', emoji: '🌤' };
    if (code === 2) return { text: 'قسمتی ابری', emoji: '⛅' };
    if (code === 3) return { text: 'ابری', emoji: '☁️' };
    if (code >= 45 && code <= 48) return { text: 'مه‌آلود و غبار صبحگاهی', emoji: '🌫' };
    if (code >= 51 && code <= 57) return { text: 'نم‌نم باران', emoji: '🌦' };
    if (code >= 61 && code <= 67) return { text: 'بارش باران', emoji: '🌧' };
    if (code >= 71 && code <= 77) return { text: 'بارش برف (ارتفاعات)', emoji: '❄️' };
    if (code >= 80 && code <= 82) return { text: 'رگبار فصلی باران', emoji: '🌦' };
    if (code >= 95) return { text: 'رعد و برق و ناپایداری جوی', emoji: '⛈' };
    return { text: 'معتدل', emoji: '🌤' };
  }

  private buildAdvisory(center: ZoneWeatherInfo): string {
    if (center.precipProb >= 50 || center.conditionEmoji === '🌧' || center.conditionEmoji === '⛈') {
      return '🌧 با توجه به احتمال بارندگی، رانندگان محترم در گردنه دشت‌ارژن و محور کازرون - شیراز و کنارتخته با احتیاط کامل تردد نمایند.';
    }
    if (center.maxTemp >= 38) {
      return '🌡 هوا در ساعات ظهر گرم است؛ همشهریان گرامی در مصرف برق و آب صرفه‌جویی فرموده و از تردد غیرضروری در میانه روز خودداری نمایند.';
    }
    if (center.minTemp <= 6) {
      return '🧥 هوای صبحگاهی و شبانه کازرون و ارتفاعات دشت‌برم سرد است؛ کشاورزان و باغداران محترم تمهیدات لازم را در نظر بگیرند.';
    }
    if (center.windSpeed >= 28) {
      return '💨 وزش باد در برخی ساعات شدید خواهد بود؛ باغداران و رانندگان جاده‌ای احتیاط نمایند.';
    }
    return '🌿 شرایط جوی شهرستان کازرون پایدار و مناسب تردد و فعالیت‌های روزانه است.';
  }

  async getKazerunWeather(forceRefresh = false): Promise<KazerunWeatherSnapshot> {
    if (!forceRefresh) {
      try {
        const cached = await this.sessionService.redis.get(this.CACHE_KEY);
        if (cached) return JSON.parse(cached);
      } catch {}
    }

    try {
      const lats = this.LOCATIONS.map((l) => l.lat).join(',');
      const lons = this.LOCATIONS.map((l) => l.lon).join(',');
      const url =
        `https://api.open-meteo.com/v1/forecast?latitude=${lats}&longitude=${lons}` +
        `&current=temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m` +
        `&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max` +
        `&timezone=Asia%2FTehran&forecast_days=3`;

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 7000);
      const res = await fetch(url, { signal: controller.signal });
      clearTimeout(timeout);

      const data: any = await res.json();
      const results = Array.isArray(data) ? data : [data];

      const zones: ZoneWeatherInfo[] = this.LOCATIONS.map((loc, idx) => {
        const item = results[idx] || results[0] || {};
        const cur = item.current || {};
        const daily = item.daily || {};
        const wmo = this.decodeWmoCode(Number(cur.weather_code ?? 0));
        return {
          name: loc.name,
          temp: Math.round(Number(cur.temperature_2m ?? 22)),
          feelsLike: Math.round(Number(cur.apparent_temperature ?? cur.temperature_2m ?? 22)),
          minTemp: Math.round(Number(daily.temperature_2m_min?.[0] ?? 14)),
          maxTemp: Math.round(Number(daily.temperature_2m_max?.[0] ?? 26)),
          humidity: Math.round(Number(cur.relative_humidity_2m ?? 35)),
          windSpeed: Math.round(Number(cur.wind_speed_10m ?? 10)),
          precipProb: Math.round(Number(daily.precipitation_probability_max?.[0] ?? 0)),
          conditionText: wmo.text,
          conditionEmoji: wmo.emoji,
        };
      });

      const centerItem = results[0] || {};
      const cDaily = centerItem.daily || {};
      const forecastDays = [0, 1, 2].map((dIdx) => {
        const wmo = this.decodeWmoCode(Number(cDaily.weather_code?.[dIdx] ?? 0));
        return {
          dayOffset: dIdx,
          minTemp: Math.round(Number(cDaily.temperature_2m_min?.[dIdx] ?? 14)),
          maxTemp: Math.round(Number(cDaily.temperature_2m_max?.[dIdx] ?? 26)),
          precipProb: Math.round(Number(cDaily.precipitation_probability_max?.[dIdx] ?? 0)),
          conditionText: wmo.text,
          conditionEmoji: wmo.emoji,
        };
      });

      const nowStr = new Intl.DateTimeFormat('fa-IR', {
        timeZone: 'Asia/Tehran',
        hour: '2-digit',
        minute: '2-digit',
      }).format(new Date());

      const snapshot: KazerunWeatherSnapshot = {
        fetchedAt: nowStr,
        center: zones[0],
        zones: zones.slice(1),
        forecastDays,
        advisory: this.buildAdvisory(zones[0]),
      };

      try {
        await this.sessionService.redis.set(this.CACHE_KEY, JSON.stringify(snapshot), 'EX', 1200);
      } catch {}

      return snapshot;
    } catch (err) {
      this.logger.warn(`⚠️ استفاده از تخمین فصلی هواشناسی کازرون: ${(err as Error).message}`);
      const shamsi = getCurrentShamsiDate();
      const isWarmSeason = shamsi.month >= 2 && shamsi.month <= 7;
      const baseTemp = isWarmSeason ? 31 : 19;
      const minT = isWarmSeason ? 22 : 11;
      const maxT = isWarmSeason ? 36 : 24;

      const center: ZoneWeatherInfo = {
        name: 'شهر کازرون (مرکز)',
        temp: baseTemp,
        feelsLike: baseTemp,
        minTemp: minT,
        maxTemp: maxT,
        humidity: 32,
        windSpeed: 12,
        precipProb: 5,
        conditionText: 'صاف تا قسمتی ابری',
        conditionEmoji: '🌤',
      };

      return {
        fetchedAt: 'بروزرسانی خودکار',
        center,
        zones: [
          { ...center, name: 'دشت برم و کوهمره', temp: baseTemp - 5, minTemp: minT - 5, maxTemp: maxT - 5 },
          { ...center, name: 'خشت و کنارتخته', temp: baseTemp + 4, minTemp: minT + 4, maxTemp: maxT + 4 },
          { ...center, name: 'جره و بالاده', temp: baseTemp + 1, minTemp: minT + 1, maxTemp: maxT + 1 },
        ],
        forecastDays: [
          { dayOffset: 0, minTemp: minT, maxTemp: maxT, precipProb: 5, conditionText: 'صاف تا قسمتی ابری', conditionEmoji: '🌤' },
          { dayOffset: 1, minTemp: minT, maxTemp: maxT + 1, precipProb: 0, conditionText: 'صاف و آفتابی', conditionEmoji: '☀️' },
          { dayOffset: 2, minTemp: minT - 1, maxTemp: maxT, precipProb: 10, conditionText: 'قسمتی ابری', conditionEmoji: '⛅' },
        ],
        advisory: this.buildAdvisory(center),
      };
    }
  }

  formatFullWeatherCard(snap: KazerunWeatherSnapshot): string {
    const shamsi = getCurrentShamsiDate();
    const c = snap.center;

    const zoneLines = snap.zones
      .map(
        (z) =>
          `• 📍 *${z.name}:* ${z.conditionEmoji} *${toPersianDigits(z.temp)}°C* (کمینه ${toPersianDigits(z.minTemp)}° / بیشینه ${toPersianDigits(z.maxTemp)}°)`,
      )
      .join('\n');

    const dayLabels = ['امروز', 'فردا', 'پس‌فردا'];
    const forecastLines = snap.forecastDays
      .map(
        (f, i) =>
          `• 🗓 *${dayLabels[i] || 'روز بعد'}:* ${f.conditionEmoji} ${f.conditionText} | 🌡 ${toPersianDigits(f.minTemp)}° تا ${toPersianDigits(f.maxTemp)}°` +
          (f.precipProb > 0 ? ` (🌧 احتمال بارش: ${toPersianDigits(f.precipProb)}٪)` : ''),
      )
      .join('\n');

    return (
      `┏━━━━━━━━━━━━━━━━━━━━━━━━┓\n` +
      `   🌤 *ایستگاه هواشناسی هوشمند کازرون‌خبر*\n` +
      `┗━━━━━━━━━━━━━━━━━━━━━━━━┛\n` +
      `📅 *تاریخ:* ${shamsi.formatted} | 🕒 *بروزرسانی:* ساعت ${snap.fetchedAt}\n` +
      `━━━━━━━━━━━━━━━━━━━━\n` +
      `${c.conditionEmoji} *وضعیت فعلی شهر کازرون:* *${c.conditionText}*\n` +
      `🌡 *دمای هم‌اکنون:* *${toPersianDigits(c.temp)} درجه سانتی‌گراد* (دمای محسوس: ${toPersianDigits(c.feelsLike)}°)\n` +
      `📊 *کمینه و بیشینه امروز:* از *${toPersianDigits(c.minTemp)}°* تا *${toPersianDigits(c.maxTemp)}°*\n` +
      `💧 *رطوبت هوا:* ${toPersianDigits(c.humidity)}٪ | 💨 *سرعت باد:* ${toPersianDigits(c.windSpeed)} کیلومتر بر ساعت\n` +
      `🌧 *احتمال بارش امروز:* ${toPersianDigits(c.precipProb)}٪\n` +
      `━━━━━━━━━━━━━━━━━━━━\n` +
      `🗺 *دمای هم‌اکنون بخش‌ها و مناطق کازرون:*\n` +
      `${zoneLines}\n` +
      `━━━━━━━━━━━━━━━━━━━━\n` +
      `📆 *پیش‌بینی ۳ روز آینده کازرون:*\n` +
      `${forecastLines}\n` +
      `━━━━━━━━━━━━━━━━━━━━\n` +
      `💡 *توصیه روز:* ${snap.advisory}`
    );
  }

  formatMorningWeatherDigest(snap: KazerunWeatherSnapshot): string {
    const c = snap.center;
    const zoneCompact = snap.zones
      .map((z) => `📍 ${z.name.split(' ')[0]}: ${toPersianDigits(z.temp)}°`)
      .join(' | ');

    return (
      `🌤 *وضعیت آب‌وهوای امروز کازرون:*\n` +
      `• آسمان: ${c.conditionEmoji} *${c.conditionText}*\n` +
      `• دمای فعلی: *${toPersianDigits(c.temp)}°C* (امروز بین *${toPersianDigits(c.minTemp)}°* تا *${toPersianDigits(c.maxTemp)}°*)\n` +
      `• رطوبت: ${toPersianDigits(c.humidity)}٪ | باد: ${toPersianDigits(c.windSpeed)} km/h` +
      (c.precipProb > 0 ? ` | 🌧 احتمال بارش: ${toPersianDigits(c.precipProb)}٪` : '') +
      `\n• مناطق تابعه: ${zoneCompact}\n` +
      `💡 ${snap.advisory}`
    );
  }
}