import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';

export const CACHE_KEYS = {
  CATEGORIES: 'vendora:catalog:categories',
  TAX_CATEGORIES: 'vendora:catalog:tax-categories',
  SHOPS_LIST_PREFIX: 'vendora:shops:list:',
  SETTINGS_PREFIX: 'vendora:settings:',
} as const;

@Injectable()
export class RedisCacheService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RedisCacheService.name);
  private readonly client: Redis | null = null;
  private readonly host: string;
  private readonly port: number;

  constructor(private readonly configService: ConfigService) {
    const redisEnabled =
      this.configService.get<string>('REDIS_ENABLED') === 'true';
    const isTest = this.configService.get<string>('NODE_ENV') === 'test';

    this.host = this.configService.get<string>('REDIS_HOST') ?? 'localhost';
    this.port = Number(this.configService.get<string>('REDIS_PORT') ?? 6379);
    const password =
      this.configService.get<string>('REDIS_PASSWORD') || undefined;

    if (redisEnabled && !isTest) {
      this.client = new Redis({
        host: this.host,
        port: this.port,
        password,
        lazyConnect: true,
        maxRetriesPerRequest: 1,
        connectTimeout: 2000,
      });
      this.client.on('error', (err) => {
        this.logger.warn(`Redis cache error: ${err.message}`);
      });
    }
  }

  async onModuleInit() {
    if (!this.client) return;
    try {
      await this.client.connect();
      this.logger.log(`Redis cache connected (${this.host}:${this.port})`);
    } catch (err) {
      this.logger.warn(
        `Redis cache unavailable at startup, using PostgreSQL fallback: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  async onModuleDestroy() {
    if (!this.client) return;
    await this.client.quit().catch(() => {
      this.client?.disconnect();
    });
  }

  isEnabled(): boolean {
    return this.client !== null;
  }

  async getJson<T>(key: string): Promise<T | null> {
    if (!this.client) return null;
    try {
      const raw = await this.client.get(key);
      if (!raw) return null;
      return JSON.parse(raw) as T;
    } catch (err) {
      this.logger.warn(
        `Redis get failed for ${key}: ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }
  }

  async setJson(
    key: string,
    value: unknown,
    ttlSeconds: number,
  ): Promise<void> {
    if (!this.client) return;
    try {
      await this.client.set(key, JSON.stringify(value), 'EX', ttlSeconds);
    } catch (err) {
      this.logger.warn(
        `Redis set failed for ${key}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  async remember<T>(
    key: string,
    ttlSeconds: number,
    loader: () => Promise<T>,
  ): Promise<T> {
    const cached = await this.getJson<T>(key);
    if (cached !== null) {
      return cached;
    }
    const fresh = await loader();
    await this.setJson(key, fresh, ttlSeconds);
    return fresh;
  }

  async del(...keys: string[]): Promise<void> {
    if (!this.client || keys.length === 0) return;
    try {
      await this.client.del(...keys);
    } catch (err) {
      this.logger.warn(
        `Redis del failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  async delByPrefix(prefix: string): Promise<void> {
    if (!this.client) return;
    try {
      let cursor = '0';
      do {
        const [nextCursor, keys] = await this.client.scan(
          cursor,
          'MATCH',
          `${prefix}*`,
          'COUNT',
          100,
        );
        cursor = nextCursor;
        if (keys.length > 0) {
          await this.client.del(...keys);
        }
      } while (cursor !== '0');
    } catch (err) {
      this.logger.warn(
        `Redis scan/del failed for ${prefix}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}
