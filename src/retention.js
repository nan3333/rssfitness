export const day = 86400000;
export const defaults = {
  read: 14,
  unread: 60,
  cache: 7,
  perFeed: 500,
  limit: 250,
};
export const choices = {
  read: [1, 7, 14, 30, 60, 90, 180, 365, 0],
  unread: [7, 14, 30, 60, 90, 180, 365, 0],
  cache: [1, 3, 7, 14, 30, 90, 0],
  perFeed: [100, 250, 500, 1000, 2000, 0],
  limit: [50, 100, 250, 500, 1000, 0],
};
export function policy(input = {}) {
  return Object.fromEntries(
    Object.entries(defaults).map(([key, value]) => [
      key,
      choices[key].includes(input[key]) ? input[key] : value,
    ]),
  );
}
const encoder = new TextEncoder();
export const size = (value) => encoder.encode(JSON.stringify(value)).length;
export function usage(feeds) {
  let bytes = 0,
    cache = 0,
    articles = 0,
    stars = 0;
  for (const f of feeds) {
    bytes += size(f);
    for (const i of f.items) {
      articles++;
      if (i.star) stars++;
      bytes += i.bytes + i.cacheBytes;
      cache += i.cacheBytes;
    }
  }
  return { bytes, cache, articles, stars };
}
// Plan using metadata only. A starred entry and its cached text are inseparable.
export function plan(feeds, settings, mode = "daily", now = Date.now()) {
  const clear = mode === "cache";
  const p = policy(settings);
  const stats = usage(feeds);
  let remaining = stats.bytes;
  const remove = new Set(),
    drop = new Set(),
    candidates = [];
  const evict = (i) => {
    if (remove.has(i)) return;
    remove.add(i);
    remaining -=
      i.bytes + size(i) - size([i.id, now]) + (drop.has(i) ? 0 : i.cacheBytes);
    drop.delete(i);
  };
  const discard = (i) => {
    if (drop.has(i) || remove.has(i) || !i.cacheBytes) return;
    drop.add(i);
    remaining -= i.cacheBytes;
  };
  const oldest = (a, b) => Number(b.read) - Number(a.read) || a.date - b.date;
  for (const f of feeds) {
    const eligible = f.items.filter((i) => !i.star);
    for (const i of eligible) {
      if (clear) {
        discard(i);
        continue;
      }
      const days = i.read ? p.read : p.unread;
      if (mode !== "limits") {
        if (days && now - Math.max(i.received, i.changed) >= days * day)
          evict(i);
        else if (p.cache && now - i.cached >= p.cache * day) discard(i);
      }
    }
    if (clear) continue;
    const kept = eligible.filter((i) => !remove.has(i));
    if (p.perFeed && kept.length > p.perFeed)
      for (const i of kept.sort(oldest).slice(0, kept.length - p.perFeed))
        evict(i);
    for (const i of kept) if (!remove.has(i)) candidates.push(i);
  }
  const limit = p.limit * 1000000;
  if (!clear && limit && remaining > limit) {
    for (const i of candidates
      .filter((i) => i.cacheBytes)
      .sort((a, b) => a.cached - b.cached)) {
      if (remaining <= limit) break;
      discard(i);
    }
    for (const i of candidates.sort(oldest)) {
      if (remaining <= limit) break;
      evict(i);
    }
  }
  return { remove, drop };
}
