/**
 * Pool de concurrencia acotada y manejo robusto de Set-Cookie para Bun fetch.
 */

export async function mapConcurrent<T, R>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];
  const limit = Math.max(1, Math.min(concurrency, items.length));
  const results = new Array<R>(items.length);
  let cursor = 0;

  async function worker() {
    while (true) {
      const idx = cursor++;
      if (idx >= items.length) return;
      results[idx] = await fn(items[idx]!, idx);
    }
  }

  await Promise.all(Array.from({ length: limit }, () => worker()));
  return results;
}

export class CookieJar {
  private cookies = new Map<string, string>();

  constructor(initial?: Record<string, string>) {
    if (initial) {
      for (const [k, v] of Object.entries(initial)) {
        if (k && v) this.cookies.set(k, v);
      }
    }
  }

  set(name: string, value: string): void {
    if (name && value) {
      this.cookies.set(name.trim(), value.trim());
    }
  }

  get(name: string): string | undefined {
    return this.cookies.get(name);
  }

  has(name: string): boolean {
    return this.cookies.has(name);
  }

  absorbHeaders(headers: Headers): void {
    const rawList =
      typeof headers.getSetCookie === 'function'
        ? headers.getSetCookie()
        : headers.get('set-cookie')
          ? [headers.get('set-cookie')!]
          : [];

    for (const raw of rawList) {
      const firstPart = raw.split(';', 1)[0] ?? '';
      const eqIdx = firstPart.indexOf('=');
      if (eqIdx > 0) {
        const name = firstPart.slice(0, eqIdx).trim();
        const val = firstPart.slice(eqIdx + 1).trim();
        if (name && val && val.toLowerCase() !== 'deleted') {
          this.cookies.set(name, val);
        }
      }
    }
  }

  absorbResponse(res: Response): void {
    this.absorbHeaders(res.headers);
  }

  toRecord(): Record<string, string> {
    return Object.fromEntries(this.cookies.entries());
  }

  toHeader(): string {
    return Array.from(this.cookies.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join('; ');
  }

  static fromHeader(header?: string | null): CookieJar {
    const jar = new CookieJar();
    if (!header) return jar;
    for (const part of header.split(';')) {
      const eqIdx = part.indexOf('=');
      if (eqIdx > 0) {
        const k = part.slice(0, eqIdx).trim();
        const v = part.slice(eqIdx + 1).trim();
        if (k && v) jar.set(k, v);
      }
    }
    return jar;
  }
}
