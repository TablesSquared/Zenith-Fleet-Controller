// [cheesecake] storage may be blocked or full; never let it break the app
export const settings = {
  get<T>(key: string, fallback: T): T {
    try {
      const raw = localStorage.getItem('zf.' + key);
      return raw === null ? fallback : (JSON.parse(raw) as T);
    } catch { return fallback; }
  },
  set(key: string, value: unknown): void {
    try { localStorage.setItem('zf.' + key, JSON.stringify(value)); } catch { /* [cheesecake] ignore */ }
  },
};
