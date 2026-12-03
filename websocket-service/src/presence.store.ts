// Local development runs a single process, so presence can live in memory.
export class MemoryPresenceStore {
  private readonly entries = new Map<string, number>();

  set(key: string, _value: string, options: { EX: number }) {
    this.entries.set(key, Date.now() + options.EX * 1000);
    return Promise.resolve();
  }

  exists(key: string): Promise<number> {
    if ((this.entries.get(key) ?? 0) > Date.now()) return Promise.resolve(1);
    this.entries.delete(key);
    return Promise.resolve(0);
  }

  async expire(key: string, seconds: number) {
    if (!(await this.exists(key))) return 0;
    this.entries.set(key, Date.now() + seconds * 1000);
    return 1;
  }

  del(key: string) {
    return Promise.resolve(Number(this.entries.delete(key)));
  }
}
