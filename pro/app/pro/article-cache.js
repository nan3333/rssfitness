// Only public articles are cached. Partition keys by account, entry and URL.
let opening;
function database() {
  if (!opening)
    opening = new Promise((resolve, reject) => {
      const request = indexedDB.open("rssfitness-web-articles", 1);
      request.onupgradeneeded = () => {
        request.result
          .createObjectStore("articles")
          .createIndex("saved", "saved");
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  return opening;
}

const key = (feed, item) => [feed.pro.accountId, feed.url, item.id, item.link];
export async function content(feed, item) {
  if (feed.pro.kind !== "public" || !item.link) return item;
  try {
    const db = await database();
    const cached = await new Promise((resolve, reject) => {
      const request = db
        .transaction("articles")
        .objectStore("articles")
        .get(key(feed, item));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    return cached ? { ...item, full: cached.html } : item;
  } catch {
    return item;
  }
}

export async function save(feed, item, html) {
  const db = await database();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("articles", "readwrite");
    const store = tx.objectStore("articles");
    store.put({ saved: Date.now(), html }, key(feed, item));
    const count = store.count();
    count.onsuccess = () => {
      let excess = count.result - 100;
      if (excess <= 0) return;
      const cursor = store.index("saved").openKeyCursor();
      cursor.onsuccess = () => {
        if (!cursor.result) return;
        store.delete(cursor.result.primaryKey);
        if (--excess > 0) cursor.result.continue();
      };
    };
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
  });
}
