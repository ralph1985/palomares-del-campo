/** Checks the client's access, without operator credentials, logging or off-origin redirects. */
export async function previewAccessible(
  url: string,
  request: typeof fetch = fetch,
): Promise<boolean> {
  const start = new URL(url);
  if (
    start.protocol !== 'https:' ||
    !/^[a-z0-9-]+\.vercel\.app$/.test(start.hostname) ||
    start.port ||
    start.username ||
    start.password
  )
    return false;
  let current = start;
  const cookies = new Map<string, string>();
  for (let redirects = 0; redirects < 5; redirects += 1) {
    const response = await request(current, {
      redirect: 'manual',
      signal: AbortSignal.timeout(15000),
      headers: { cookie: [...cookies.values()].join('; ') },
    });
    for (const cookie of response.headers.getSetCookie()) {
      const pair = cookie.split(';')[0];
      const key = pair?.split('=')[0];
      if (pair && key) cookies.set(key, pair);
    }
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location');
      await response.body?.cancel();
      if (!location) return false;
      const next = new URL(location, current);
      if (next.origin !== start.origin) return false;
      current = next;
      continue;
    }
    if (response.status !== 200 || !response.headers.get('content-type')?.includes('text/html')) {
      await response.body?.cancel();
      return false;
    }
    const reader = response.body?.getReader();
    if (!reader) return false;
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    try {
      while (true) {
        const part = await reader.read();
        if (part.done) break;
        bytes += part.value.byteLength;
        if (bytes > 2_000_000) return false;
        chunks.push(part.value);
      }
    } finally {
      await reader.cancel();
    }
    const html = Buffer.concat(chunks).toString('utf8');
    return (
      /<html\b[^>]*lang=["']es["']/i.test(html) && /<title>[^<]*Palomares del Campo/i.test(html)
    );
  }
  return false;
}
