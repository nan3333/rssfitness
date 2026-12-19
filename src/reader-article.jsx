import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { youtubeVideoId } from "./core.js";
import {
  isPatreonPost,
  isPatreonPrompt,
  renderStory,
  renderMedia,
} from "./article.js";

function YouTubePlayer({ id, title, onDemand }) {
  const [requested, setRequested] = useState(false);
  return (
    <div className="storyMedia">
      {onDemand && !requested ? (
        <button onClick={() => setRequested(true)}>Load YouTube video</button>
      ) : (
        <iframe
          title={title || "YouTube video"}
          referrerPolicy="strict-origin-when-cross-origin"
          allow="encrypted-media; picture-in-picture; fullscreen"
          allowFullScreen
          src={"https://www.youtube-nocookie.com/embed/" + id}
        />
      )}
      <a href={"https://www.youtube.com/watch?v=" + id} target="_blank" rel="noopener noreferrer">
        Watch on YouTube ↗
      </a>
    </div>
  );
}

export function ReaderArticle({ row, host, preferences, toggle }) {
  const { feed, i } = row;
  const [content, setContent] = useState(null);
  const [requested, setRequested] = useState(false);
  const [reveal, setReveal] = useState(false);
  const [count, setCount] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const text = useRef(null);
  const media = useRef(null);
  const attempted = useRef(false);
  const privateFeed = feed.pro?.kind === "private";
  const videoId = youtubeVideoId(i.link);
  const embed = videoId && host.cloud && !host.readOnly;
  const patreon = isPatreonPost(i.link) || isPatreonPrompt(content?.full);
  const reading = feed.reading || preferences.reading;
  const articleAllowed = !privateFeed && !patreon && !videoId && !host.readOnly;
  const choice = feed.photos || preferences.photos;
  const photos = choice === "mode" ? host.defaultPhotos() : choice;
  const full = articleAllowed && !!content?.full && (reading === "auto" || requested);
  const body = (content?.body || "").trim();
  const short = body.length < 1200;
  const truncated =
    /(?:…|\.{3}|\b(?:read more|continue reading|read the full article)\b[^\n]{0,12})$/i.test(
      body,
    );
  const canShow = articleAllowed && content && !full && !busy &&
    (content.full || (i.link && (reading === "ask" || (reading === "auto" && (short || truncated)))));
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
    if (content && !embed)
      renderMedia(
        media.current,
        content.markup,
        i.link || feed.sourceUrl || feed.url,
      );
  }, [content?.markup, i.link, feed.url, feed.sourceUrl, embed]);
  async function load(automatic) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await host.extract(feed, i, automatic);
      if (result.unavailable) {
        setError("Showing the feed entry. Use Open original to read the full article.");
        return;
      }
      setContent((prev) => ({ ...prev, ...result }));
      setRequested(true);
    } catch (e) {
      setError(e.message + " The feed entry is still available.");
    } finally {
      setBusy(false);
    }
  }
  useLayoutEffect(() => {
    if (!content) return;
    const hasMedia = embed || !!media.current?.childElementCount;
    setCount(
      renderStory(
        text.current,
        { ...i, ...content, ...(embed && { images: [] }) },
        feed,
        full,
        photos,
        reveal,
        hasMedia,
      ),
    );
    if (
      articleAllowed && reading === "auto" &&
      i.link &&
      !hasMedia &&
      !content.full &&
      !attempted.current &&
      short
    ) {
      attempted.current = true;
      load(true);
    }
  }, [content, i, feed, full, photos, reveal, reading, short, embed, articleAllowed]);
  return (
    <div className="body">
      <h2>{i.title}</h2>
      <div className="storyTools">
        {canShow && (
          <button className="extract" onClick={() => content.full ? setRequested(true) : load(false)}>
            {reading === "auto" ? "Load full article" : "Show article"}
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
      {embed && (
        <YouTubePlayer key={videoId} id={videoId} title={i.title} onDemand={privateFeed || photos !== "always"} />
      )}
      <div className="storyText" ref={text} />
      {!embed && <div className="storyMedia" ref={media} />}
      {i.link && !embed && (
        <a href={i.link} target="_blank" rel="noopener noreferrer">
          Open original ↗
        </a>
      )}
      {!host.readOnly && <button onClick={() => toggle(row, "read")}>
        {i.read ? "Mark unread" : "Mark read"}
      </button>}
      {!host.cloud && !host.readOnly && feed.pro && (
        <div className="offlineEntry">
          <button aria-pressed={i.star} onClick={() => toggle(row, "star")}>
            {i.star ? "Unstar offline entry" : "Star for offline reading"}
          </button>
          <p>Stars keep feed text in this extension while connected to your account.
            Images, video and audio may need a connection. Signing out clears the offline copy.</p>
        </div>
      )}
    </div>
  );
}
