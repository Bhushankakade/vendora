import { RedisCacheService } from './redis-cache.service';

describe('RedisCacheService', () => {
  it('returns null and falls back to loader when REDIS_ENABLED is false', async () => {
    const config = {
      get: jest.fn((key: string) => {
        if (key === 'REDIS_ENABLED') return 'false';
        return undefined;
      }),
    } as any;

    const service = new RedisCacheService(config);
    expect(service.isEnabled()).toBe(false);
    expect(await service.getJson('vendora:test')).toBeNull();

    const loader = jest.fn().mockResolvedValue({ ok: true });
    const value = await service.remember('vendora:test', 60, loader);
    expect(value).toEqual({ ok: true });
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it('returns cached JSON on hit and writes TTL on miss', async () => {
    const config = {
      get: jest.fn((key: string) => {
        if (key === 'REDIS_ENABLED') return 'true';
        if (key === 'NODE_ENV') return 'development';
        if (key === 'REDIS_HOST') return 'localhost';
        if (key === 'REDIS_PORT') return '6379';
        return undefined;
      }),
    } as any;

    const service = new RedisCacheService(config);
    const mockClient = {
      get: jest.fn(),
      set: jest.fn().mockResolvedValue('OK'),
      del: jest.fn().mockResolvedValue(1),
      scan: jest.fn(),
      quit: jest.fn().mockResolvedValue('OK'),
      on: jest.fn(),
    };
    (service as any).client = mockClient;

    mockClient.get.mockResolvedValueOnce(null);
    const loader = jest.fn().mockResolvedValue([{ id: 'cat-1' }]);
    const first = await service.remember('vendora:catalog:categories', 600, loader);
    expect(first).toEqual([{ id: 'cat-1' }]);
    expect(loader).toHaveBeenCalledTimes(1);
    expect(mockClient.set).toHaveBeenCalledWith(
      'vendora:catalog:categories',
      JSON.stringify([{ id: 'cat-1' }]),
      'EX',
      600,
    );

    mockClient.get.mockResolvedValueOnce(JSON.stringify([{ id: 'cat-1' }]));
    const second = await service.remember('vendora:catalog:categories', 600, loader);
    expect(second).toEqual([{ id: 'cat-1' }]);
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it('deletes matching keys by prefix using SCAN and falls back cleanly on Redis error', async () => {
    const config = {
      get: jest.fn((key: string) => {
        if (key === 'REDIS_ENABLED') return 'true';
        if (key === 'NODE_ENV') return 'development';
        return undefined;
      }),
    } as any;

    const service = new RedisCacheService(config);
    const mockClient = {
      get: jest.fn().mockRejectedValue(new Error('ECONNREFUSED')),
      set: jest.fn().mockRejectedValue(new Error('ECONNREFUSED')),
      del: jest.fn().mockResolvedValue(2),
      scan: jest
        .fn()
        .mockResolvedValueOnce(['0', ['vendora:shops:list:1:20:', 'vendora:shops:list:2:20:']]),
      quit: jest.fn().mockResolvedValue('OK'),
    };
    (service as any).client = mockClient;

    await service.delByPrefix('vendora:shops:list:');
    expect(mockClient.scan).toHaveBeenCalledWith(
      '0',
      'MATCH',
      'vendora:shops:list:*',
      'COUNT',
      100,
    );
    expect(mockClient.del).toHaveBeenCalledWith(
      'vendora:shops:list:1:20:',
      'vendora:shops:list:2:20:',
    );

    const loader = jest.fn().mockResolvedValue({ fallback: true });
    const result = await service.remember('vendora:settings:cod_config', 600, loader);
    expect(result).toEqual({ fallback: true });
    expect(loader).toHaveBeenCalledTimes(1);
  });
});
