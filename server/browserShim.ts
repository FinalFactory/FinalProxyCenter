/**
 * CPAMC's API client dispatches window events (unauthorized, server version) and its auth
 * store persists the reported server version to localStorage. The server reuses that client,
 * so it gets an inert window and a process-local storage: nothing is emulated beyond that.
 */
class MemoryStorage implements Storage {
  readonly #items = new Map<string, string>();

  get length(): number {
    return this.#items.size;
  }

  clear(): void {
    this.#items.clear();
  }

  getItem(key: string): string | null {
    return this.#items.get(key) ?? null;
  }

  key(index: number): string | null {
    return [...this.#items.keys()][index] ?? null;
  }

  removeItem(key: string): void {
    this.#items.delete(key);
  }

  setItem(key: string, value: string): void {
    this.#items.set(key, String(value));
  }
}

const scope = globalThis as Record<string, unknown>;
if (!scope.localStorage) scope.localStorage = new MemoryStorage();
if (!scope.sessionStorage) scope.sessionStorage = new MemoryStorage();
if (!scope.window) {
  scope.window = Object.assign(new EventTarget(), {
    location: { origin: 'http://localhost', protocol: 'http:', hostname: 'localhost', port: '' },
    localStorage: scope.localStorage,
    sessionStorage: scope.sessionStorage,
  });
}

export {};
