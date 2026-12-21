// This function also runs in Firefox's isolated extension page.
export async function probe({ version, seed, wake, restarted = false }) {
  const api = globalThis.browser || chrome;
  const wait = async (predicate, message) => {
    for (let i = 0; i < 100; i++) {
      if (await predicate()) return;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw Error(message);
  };
  if (api.runtime.getManifest().version !== version)
    throw Error("Wrong version");
  if (seed) {
    await wait(
      () => document.querySelector("#welcome[open] #privateMode"),
      "No welcome",
    );
    document.querySelector("#privateMode").click();
  }
  await wait(
    () => document.querySelector("#welcome:not([open])"),
    "Onboarding lost",
  );
  await wait(
    async () =>
      (await api.alarms.get("poll"))?.periodInMinutes === 10 &&
      (await api.alarms.get("cleanup"))?.periodInMinutes === 1440,
    "Missing alarms",
  );
  const url = "https://news.invalid/feed",
    paused = url + "-paused",
    now = Date.now();
  const db = await new Promise((resolve, reject) => {
    const r = indexedDB.open("reader");
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
  function transaction(write) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction("feeds", write ? "readwrite" : "readonly");
      const store = tx.objectStore("feeds");
      if (write) write.forEach((row) => store.put(row));
      const active = store.get(url),
        other = store.get(paused);
      tx.oncomplete = () => resolve([active.result, other.result]);
      tx.onabort = () => reject(tx.error);
    });
  }
  try {
    const row = {
      url,
      title: "Notes",
      modified: now,
      due: now + 86400000,
      items: [
        {
          id: "story",
          title: "Saved",
          read: true,
          star: true,
          date: now,
          changed: now,
          received: now,
          link: url + "/1",
        },
      ],
    };
    const [active, other] = await transaction(
      seed
        ? [row, { ...row, url: paused, items: [], localPaused: true, due: 0 }]
        : null,
    );
    const article = active?.items[0];
    if (
      !article?.star ||
      !article.read ||
      article.title !== "Saved" ||
      !other?.localPaused
    )
      throw Error("Saved article or pause state lost");
    if (restarted) {
      if (
        active.failures !== 1 ||
        !active.error.startsWith("Site access needed") ||
        !(active.due > now) ||
        other.failures ||
        other.due !== 0
      )
        throw Error("Refresh state lost on restart");
      return;
    }
    if (active.failures || other.failures)
      throw Error("Unexpected early refresh");
    if (seed) return;
    if (wake) {
      await api.alarms.create("poll", {
        when: Date.now() + 3000,
        periodInMinutes: 10,
      });
      return;
    }
    await transaction([{ ...active, due: 0 }]);
    if (!(await api.runtime.sendMessage({ action: "refresh" }))?.ok)
      throw Error("Background did not respond");
    const [updated, skipped] = await transaction();
    if (
      updated.failures !== 1 ||
      !updated.error.startsWith("Site access needed") ||
      !(updated.due > now) ||
      skipped.failures ||
      skipped.due !== 0
    )
      throw Error("Background refresh did not respect access and paused feeds");
  } finally {
    db.close();
  }
}
