import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  isPatreonPost,
  isPatreonPrompt,
  renderStory,
  renderMedia,
} from "./article.js";

export function ReaderArticle({ row, host, preferences, toggle }) {
  const { feed, i } = row;
  const [content, setContent] = useState(null);
  const [summary, setSummary] = useState(false);
  const [reveal, setReveal] = useState(false);
  const [count, setCount] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const text = useRef(null);
  const media = useRef(null);
  const attempted = useRef(false);
  const privateFeed = feed.pro?.kind === "private";
  const patreon = isPatreonPost(i.link) || isPatreonPrompt(content?.full);
  const reading =
    privateFeed || patreon ? "feed" : feed.reading || preferences.reading;
  const choice = feed.photos || preferences.photos;
  const photos = choice === "mode" ? host.defaultPhotos() : choice;
  const full = !!content?.full && !summary && reading !== "feed";
  const body = (content?.body || "").trim();
  const short = body.length < 1200;
  const truncated =
    /(?:…|\.{3}|\b(?:read more|continue reading|read the full article)\b[^\n]{0,12})$/i.test(
      body,
    );
  const canLoad =
    content &&
    i.link &&
    reading !== "feed" &&
    !content.full &&
    !busy &&
    (short || truncated);
  useEffect(() => {
    let active = true;
    host
      .content(feed, i)
      .then((value) => {
        if (active && value) setContent(value);
        else if (active) setError("This entry is no longer stored.");
      })
      .catch((e) => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
    };
  }, [host, feed.url, i.id, i.link, i.body, i.markup, i.cached, i.bytes]);
  useLayoutEffect(() => {
    if (content)
      renderMedia(
        media.current,
        content.markup,
        i.link || feed.sourceUrl || feed.url,
      );
  }, [content?.markup, i.link, feed.url, feed.sourceUrl]);
  async function load(automatic) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await host.extract(feed, i, automatic);
      setContent((prev) => ({ ...prev, ...result }));
      setSummary(false);
    } catch (e) {
      setError(e.message + " The feed entry is still available.");
    } finally {
      setBusy(false);
    }
  }
  useLayoutEffect(() => {
    if (!content) return;
    const hasMedia = !!media.current.childElementCount;
    setCount(
      renderStory(
        text.current,
        { ...i, ...content },
        feed,
        full,
        photos,
        reveal,
        hasMedia,
      ),
    );
    if (
      reading === "auto" &&
      i.link &&
      !hasMedia &&
      !content.full &&
      !attempted.current &&
      short
    ) {
      attempted.current = true;
      load(true);
    }
  }, [content, i, feed, full, photos, reveal, reading, short]);
  return (
    <div className="body">
      <h2>{i.title}</h2>
      <div className="storyTools">
        {canLoad && (
          <button className="extract" onClick={() => load(false)}>
            Load full article
          </button>
        )}
        {content?.full && reading !== "feed" && (
          <button className="extract" onClick={() => setSummary(!summary)}>
            {full ? "Show feed entry" : "Show saved article"}
          </button>
        )}
        {count > 0 && photos === "ask" && (
          <button className="showImages" onClick={() => setReveal(!reveal)}>
            {reveal ? "Hide images" : "Load images (" + count + ")"}
          </button>
        )}
      </div>
      <div role="status" className="storyStatus">
        {busy
          ? "Loading article…"
          : error ||
            (full
              ? content.unsaved
                ? "Full article loaded. Local storage unavailable."
                : "Saved on this device"
              : patreon
                ? "Showing the feed entry. Open the original for member-only content."
                : privateFeed
                  ? "From your private feed"
                  : "")}
      </div>
      <div className="storyText" ref={text} />
      <div className="storyMedia" ref={media} />
      {i.link && (
        <a href={i.link} target="_blank" rel="noopener noreferrer">
          Open original ↗
        </a>
      )}
      <button onClick={() => toggle(row, "read")}>
        {i.read ? "Mark unread" : "Mark read"}
      </button>
    </div>
  );
}
