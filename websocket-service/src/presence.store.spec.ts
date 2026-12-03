import { MemoryPresenceStore } from './presence.store';

describe('development presence', () => {
  let store: MemoryPresenceStore;

  beforeEach(() => {
    jest.useFakeTimers();
    store = new MemoryPresenceStore();
  });

  afterEach(() => jest.useRealTimers());

  it('expires online status without a heartbeat', async () => {
    await store.set('online:1', 'true', { EX: 60 });
    expect(await store.exists('online:1')).toBe(1);
    jest.advanceTimersByTime(60000);
    expect(await store.exists('online:1')).toBe(0);
  });

  it('refreshes active status but does not revive expired entries', async () => {
    await store.set('online:1', 'true', { EX: 60 });
    jest.advanceTimersByTime(30000);
    await store.expire('online:1', 60);
    jest.advanceTimersByTime(30000);
    expect(await store.exists('online:1')).toBe(1);
    jest.advanceTimersByTime(30000);
    expect(await store.expire('online:1', 60)).toBe(0);
    expect(await store.exists('online:1')).toBe(0);
  });

  it('removes disconnected users without affecting others', async () => {
    await store.set('online:1', 'true', { EX: 60 });
    await store.set('online:2', 'true', { EX: 60 });
    await store.del('online:1');
    expect(await store.exists('online:1')).toBe(0);
    expect(await store.exists('online:2')).toBe(1);
  });
});
