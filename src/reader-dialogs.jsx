import { sections, move } from "./sidebar.js";
import { hasLoginCredentials, needsPrivacy } from "../packages/reader-core/privacy.js";
import { useState, useRef, useLayoutEffect } from "react";
import { ThemeSelect } from "./reader-theme.jsx";
import { outlines, restore, opml, url } from "./core.js";
import { exportable } from "./reader-model.js";

const preferences = {
  reading: [
    "Article text",
    {
      auto: "Automatic for short entries",
      ask: "On demand",
      feed: "Feed only",
    },
  ],
  photos: [
    "Images",
    {
      always: "Always load",
      mode: "Follow access mode",
      ask: "Load on demand",
      never: "Never load",
    },
  ],
};

function Preferences({ values, update }) {
  return Object.entries(preferences).map(([name, [label, choices]]) => (
    <label key={name}>
      {label}
      <select
        id={(update ? "default" : "override") + name}
        name={name}
        {...(update
          ? {
              value: values[name],
              onChange: (e) => update(name, e.target.value),
            }
          : { defaultValue: values[name] || "" })}
      >
        {!update && <option value="">Use global setting</option>}
        {Object.entries(choices).map(([value, text]) => (
          <option key={value} value={value}>
            {text}
          </option>
        ))}
      </select>
    </label>
  ));
}

function PrivateFields({ forced, cloud }) {
  const [kind, setKind] = useState("public");
  const [auth, setAuth] = useState("none");
  return (
    <>
      <label>
        Feed type
        <select
          name="kind"
          value={forced ? "private" : kind}
          onChange={(e) => setKind(e.target.value)}
        >
          <option disabled={forced} value="public">
            Public feed
          </option>
          <option value="private">Private feed</option>
        </select>
      </label>
      {forced && (
        <p role="status">
          This looks like a personal feed link. Its token is already in the URL.
          Use the feed link supplied by your publisher.
        </p>
      )}
      {!cloud ? (
        <p>
          Stored on this device. If you sync with Pro, choose Private for
          subscriber links. Private feeds are excluded from OPML.
        </p>
      ) : !forced && kind === "public" ? (
        <p>
          Public feed URLs and content go into a shared catalog. Choose Private
          for personal links and subscriber feeds.
        </p>
      ) : (
        <>
          <p>
            Pro encrypts private links and bearer tokens. Never enter a publisher password.
            Only add feeds you have permission to access.
          </p>
          <label>
            Authentication
            <select
              name="auth"
              value={auth}
              onChange={(e) => setAuth(e.target.value)}
            >
              <option value="none">Feed URL only</option>
              <option value="bearer">Bearer token</option>
            </select>
          </label>
          {auth === "bearer" && (
            <label>
              Token
              <input name="token" type="password" required />
            </label>
          )}
        </>
      )}
    </>
  );
}

function replacementError(error) {
  switch (error.code || error.message) {
    case "ACCOUNT_CHANGED":
    case "SUBSCRIPTION_CHANGED":
    case "FEED_NOT_FOUND":
      return "The account or subscription changed. Close the editor and reload the reader.";
    case "PRIVATE_FEED_DUPLICATE":
      return "Another private feed already uses these credentials.";
    case "PRIVATE_FEED_ORIGIN_CHANGED":
      return "Use the same publisher domain as the original private feed.";
    case "PRIVATE_FEED_PAUSED":
      return "Activate this feed in your Pro account before replacing access.";
    case "INVALID_FEED_AUTH":
      return "Use a private link without login details and check the bearer token.";
    case "HTTPS_FEED_REQUIRED":
    case "INVALID_FEED_URL":
    case "FEED_DESTINATION_BLOCKED":
      return "Enter a direct HTTPS feed link from the publisher.";
    case "PRIVATE_FEED_CHECK_FAILED":
      return "The publisher check failed. Verify the link and token, then try again.";
    default:
      // Never display a raw network or publisher error alongside credentials.
      return "Could not confirm the replacement. Check your account and retry with the same credentials.";
  }
}

// Separate from the feed editor so a regular Save cannot persist credentials
// as local feed properties, preferences or sync metadata.
function PrivateAccess({ feed, host, busy, setBusy, back }) {
  const address = useRef(null);
  const token = useRef(null);
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState("");
  useLayoutEffect(() => {
    if (!busy) address.current.focus();
  }, [busy]);
  async function submit(event) {
    event.preventDefault();
    if (busy || !confirmed) return;
    const url = address.current.value.trim();
    const bearer = token.current.value.trim();
    setConfirmed(false);
    setError("");
    if (url.length > 4096 || bearer.length > 4096) {
      setError("Each credential must be at most 4,096 characters. Check the publisher’s instructions.");
      (url.length > 4096 ? address : token).current.focus();
      return;
    }
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== "https:" || parsed.port || hasLoginCredentials(parsed))
        throw Error();
    } catch {
      setError("Enter the publisher’s HTTPS feed link without a username or password.");
      address.current.focus();
      return;
    }
    address.current.value = "";
    token.current.value = "";
    setBusy(true);
    try {
      await host.replacePrivateAccess(feed, url, bearer);
      back(true);
    } catch (e) {
      setError(replacementError(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <form onSubmit={submit} autoComplete="off">
      <h2 id="accessTitle">Replace private access</h2>
      <p>Use a link on the same publisher domain. Pro will check the new credentials and encrypt them for this feed.
        Saved articles, stars and reading history stay in place.</p>
      {feed.retainedLocal && <p>Your separate local copy still uses the previous link.
        Revoke it with the publisher.</p>}
      <label>
        New private feed URL
        <input ref={address} type="password" autoComplete="off" inputMode="url" required
          disabled={busy} onChange={() => setConfirmed(false)} />
      </label>
      <label>
        Bearer token (optional)
        <input ref={token} type="password" autoComplete="off" aria-describedby="tokenHint"
          disabled={busy} onChange={() => setConfirmed(false)} />
      </label>
      <p id="tokenHint">Leave blank for link-only access. This removes any saved bearer token.
        Never enter your account password.</p>
      <label className="localPause">
        <input type="checkbox" required disabled={busy} checked={confirmed}
          onChange={e => setConfirmed(e.target.checked)} />
        I confirm these credentials are for the same feed.
      </label>
      <p role="alert">{error}</p>
      <p role="status">{busy && "Checking private access…"}</p>
      <footer>
        <button type="button" disabled={busy} onClick={() => back(false)}>Back</button>
        <button className="primary" disabled={busy || !confirmed}>Replace access</button>
      </footer>
    </form>
  );
}

export function FeedDialog({ draft, host, groups, close, saved }) {
  const { feed, folder } = draft;
  const replacement = useRef(null);
  const accessButton = useRef(null);
  const [replacing, setReplacing] = useState(false);
  const [forced, setForced] = useState(false);
  const [pauseLocal, setPauseLocal] = useState(feed?.pro ? true : !!feed?.localPaused);
  const personal = needsPrivacy(feed?.sourceUrl || feed?.url);
  const ref = useRef(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [group, setGroup] = useState(folder);
  const id = feed ? "move" : "folder";
  let newFolder = "+";
  while (groups.includes(newFolder)) newFolder += "+";
  const creating = group === newFolder;
  useLayoutEffect(() => {
    ref.current.showModal();
  }, []);
  function back(updated) {
    setReplacing(false);
    setMessage(updated ? "Private access saved. Only revoke credentials you’ve confirmed are different from the ones you just saved." : "");
    requestAnimationFrame(() => accessButton.current?.focus());
  }
  async function submit(e) {
    e.preventDefault();
    const form = e.currentTarget;
    const data = Object.fromEntries(new FormData(form));
    data.folder = creating ? data.folderName.trim() : group;
    delete data.folderName;
    data.title = data.title?.trim() || (host.cloud ? "" : feed?.title || "");
    setBusy(true);
    setMessage(feed ? "Saving…" : "Checking feed…");
    try {
      if (feed) {
        if (!feed.pro && !host.cloud && pauseLocal !== !!feed.localPaused)
          data.localPaused = pauseLocal;
        await host.edit(feed, data);
        saved(feed.url);
      } else {
        const input = data.url.trim();
        data.url = url(input.includes("://") ? input : "https://" + input);
        if (data.url && hasLoginCredentials(new URL(data.url))) throw Error("Use a private feed link without a username or password.");
        if (needsPrivacy(data.url)) data.kind = "private";
        if (!data.url) throw Error("Enter a valid website address.");
        const key = await host.subscribe(data, (next) => {
          form.elements.url.value = next;
        });
        if (key) saved(key);
        else setMessage("");
      }
    } catch (e) {
      setMessage(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function remove() {
    if (
      !confirm(
        feed.pro
          ? "Remove this subscription and its starred articles from your Pro account?" +
            (feed.retainedLocal ? "\n\nYour local copy and its stars will stay in this browser. " +
              (pauseLocal ? "Local feed updates will be paused." : "This browser will contact the publisher directly for updates.") : "")
          : "Remove this subscription including saved and starred articles?",
      )
    )
      return;
    setBusy(true);
    try {
      await host.remove(feed, pauseLocal);
      saved("all");
    } catch (e) {
      setMessage(e.message);
      setBusy(false);
    }
  }
  return (
    <dialog
      ref={ref}
      id={feed ? "editor" : "subscription"}
      aria-labelledby={replacing ? "accessTitle" : "feedTitle"}
      onCancel={e => {
        if (!replacing) return close();
        e.preventDefault();
        if (!busy) back(false);
      }}
    >
      {replacing && <PrivateAccess {...{ feed, host, busy, setBusy, back }} />}
      <form onSubmit={submit} hidden={replacing}>
        <h2 id="feedTitle">{feed ? "Edit feed" : "Subscribe"}</h2>

        {!feed && (
          <label>
            {host.cloud ? "Feed URL" : "Feed or website URL"}
            <input
              id="url"
              autoComplete="off"
              onChange={(e) => setForced(needsPrivacy(e.target.value.trim()))}
              name="url"
              required
              placeholder="https://example.org/feed.xml"
            />
          </label>
        )}
        {!feed && <PrivateFields forced={forced} cloud={host.cloud} />}
        {feed?.pro?.kind === "public" && (
          <>
            <p>
              {personal
                ? "This personal link is in the shared public catalog. Move it to private storage and replace the token with your publisher."
                : "Public Pro feed"}
            </p>
            {personal && (
              <label>
                Replacement private URL (optional)
                <input
                  ref={replacement}
                  type="password"
                  autoComplete="off"
                  placeholder="Leave blank to keep the current link"
                />
              </label>
            )}
            <button
              type="button"
              disabled={busy}
              onClick={async () => {
                if (
                  !confirm(
                    "Move this subscription, its articles and reading state to private storage with an encrypted feed address? The old URL may remain in the public catalog. Replace any personal token with your publisher.",
                  )
                )
                  return;
                setBusy(true);
                try {
                  saved(
                    await host.makePrivate(
                      feed,
                      replacement.current?.value.trim(),
                    ),
                  );
                } catch (e) {
                  setMessage(e.message);
                  setBusy(false);
                }
              }}
            >
              Move to private
            </button>
          </>
        )}
        {(feed || host.cloud) && (
          <label>
            {host.cloud ? "Name (optional)" : "Name"}
            <input
              id="title"
              name="title"
              defaultValue={host.cloud ? feed?.pro?.displayTitle : feed?.title}
              placeholder={host.cloud ? feed?.pro?.sourceTitle || "Use the feed title" : undefined}
              required={!!feed && !host.cloud}
            />
          </label>
        )}
        <label>
          Folder
          <select
            id={id}
            value={group}
            onChange={(e) => setGroup(e.target.value)}
          >
            <option value="">No folder</option>
            {groups.filter(Boolean).map((g) => (
              <option key={g}>{g}</option>
            ))}
            <option value={newFolder}>＋ New folder…</option>
          </select>
        </label>
        <label hidden={!creating}>
          New folder name
          <input
            name="folderName"
            id={id + "Name"}
            maxLength={100}
            pattern={".*\\S.*"}
            required
            disabled={!creating}
          />
        </label>
        {feed && <Preferences values={feed} />}
        {feed && !host.cloud && (!feed.pro || feed.retainedLocal) && <>
          <label className="localPause">
            <input type="checkbox" checked={pauseLocal} disabled={busy}
              onChange={event => setPauseLocal(event.target.checked)} />
            {feed.pro ? "Pause local updates if I unsubscribe from Pro" : "Pause local feed updates"}
          </label>
          {feed.pro && <p>Unsubscribing keeps your local copy and its stars. Without a pause,
            this browser will check the publisher directly. Change this later in Edit feed.</p>}
        </>}
        {feed ? (
          <p id="details">
            {personal
              ? "Personal feed URL hidden"
              : feed.pro
                ? feed.sourceUrl || "Private Pro feed"
                : feed.url +
                  " · Last successful check " +
                  (feed.checked
                    ? new Date(feed.checked).toLocaleString()
                    : "never")}
          </p>
        ) : (
          <p id="accessHint">{host.accessHint?.()}</p>
        )}
        {feed?.pro?.kind === "private" && host.replacePrivateAccess && (
          feed.pro.paused ? <p>Activate this feed in your Pro account before replacing access.</p> :
            <button type="button" ref={accessButton} disabled={busy} onClick={() => setReplacing(true)}>
              Replace private access
            </button>
        )}
        <p role="alert">{message}</p>
        <footer>
          {feed && (
            <>
              <button
                type="button"
                id="delete"
                disabled={busy}
                onClick={remove}
              >
                Unsubscribe
              </button>
              <span className="space" />
            </>
          )}
          <button type="button" className="close" onClick={close}>
            Cancel
          </button>
          <button className="primary" disabled={busy}>
            {feed ? "Save" : "Subscribe"}
          </button>
        </footer>
      </form>
    </dialog>
  );
}

function download(name, text) {
  const link = document.createElement("a");
  link.download = name;
  link.href = URL.createObjectURL(new Blob([text]));
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}

function Organize({ feeds, organize }) {
  const [selected, select] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, message] = useState("");
  const blocks = sections(feeds);
  const options = blocks.flatMap((b) =>
    b.name
      ? [
          { id: b.id, title: "Folder · " + b.name, folder: b.name },
          ...b.feeds.map((f) => ({
            id: f.url,
            title: b.name + " / " + f.title,
          })),
        ]
      : [{ id: b.id, title: b.feeds[0].title }],
  );
  const index = Math.max(
    0,
    options.findIndex((o) => o.id === selected),
  );
  const item = options[index];
  if (!item) return null;
  const peers = blocks.some((b) => b.id === item.id)
    ? blocks.map((b) => b.id)
    : blocks
        .find((b) => b.feeds.some((f) => f.url === item.id))
        .feeds.map((f) => f.url);
  const at = peers.indexOf(item.id);
  async function apply(next, renamed) {
    setBusy(true);
    const ok = await organize(next, renamed);
    setBusy(false);
    if (ok) select(renamed?.to || item.id);
    message(ok ? "Saved." : "Could not save changes. Refresh and try again.");
  }
  return (
    <details className="organize">
      <summary>Organize subscriptions</summary>
      <p>
        Drag feeds and folders in the sidebar, or move them here. Drop a feed on
        a folder name to move it inside. Synced subscriptions keep their order
        across Pro devices.
      </p>
      <label>
        Folder or feed
        <select
          disabled={busy}
          value={index}
          onChange={(e) => {
            select(options[e.target.value].id);
            message("");
          }}
        >
          {options.map((o, i) => (
            <option key={o.id} value={i}>
              {o.title}
            </option>
          ))}
        </select>
      </label>
      <div className="organizeActions">
        <button
          disabled={busy || at === 0}
          onClick={() => apply(move(feeds, item.id, peers[at - 1], "before"))}
        >
          Move up
        </button>
        <button
          disabled={busy || at === peers.length - 1}
          onClick={() => apply(move(feeds, item.id, peers[at + 1], "after"))}
        >
          Move down
        </button>
      </div>
      {item.folder && (
        <form
          key={item.folder}
          onSubmit={(e) => {
            e.preventDefault();
            const name = e.currentTarget.elements.rename.value.trim();
            if (!name || name === item.folder) return;
            if (feeds.some((f) => f.folder === name))
              return message("That folder already exists.");
            apply(
              feeds.map((f) =>
                f.folder === item.folder ? { ...f, folder: name } : f,
              ),
              { from: item.id, to: "g:" + name },
            );
          }}
        >
          <label>
            Folder name
            <input
              name="rename"
              defaultValue={item.folder}
              maxLength={100}
              required
            />
          </label>
          <button disabled={busy}>Rename folder</button>
        </form>
      )}
      <p role="status">{status}</p>
    </details>
  );
}

function ArchiveReader({ entries }) {
  const [show, setShow] = useState(false);
  const [index, setIndex] = useState(0);
  if (!entries.length) return null;
  return <details onToggle={event => setShow(event.currentTarget.open)}>
    <summary>Read exported text on this device</summary>
    {show && <>
      <label>Article
        <select value={index} onChange={event => setIndex(Number(event.target.value))}>
          {entries.map(({ title }, i) =>
            <option key={i} value={i}>{i + 1}. {title || "Untitled"}</option>)}
        </select>
      </label>
      <p>{entries[index].body || "No feed text in this export."}</p>
    </>}
  </details>;
}

function RecoveryReview({ review, submit, busy }) {
  return <form className="recoveryReview" autoComplete="off" onSubmit={e => {
    e.preventDefault();
    submit(new FormData(e.currentTarget));
  }}>
    <p>Choose subscriptions to merge into this account. Public addresses enter the shared catalog.
      Existing read status and stars take priority. Check every address before restoring.
      For private feeds, enter your publisher link again
      and a bearer token only if needed. They will be stored encrypted.</p>
    <fieldset disabled={busy}>
      <legend>Subscriptions to restore</legend>
      {review.feeds.map((feed, index) => <div key={index}>
        <label>
          <input type="checkbox" name={"include-" + index} />
          {feed.folder && feed.folder + " / "}{feed.title || (feed.url ? "Public feed" : "Private feed")}
          {" · "}{feed.states.length} entries
        </label>
        {feed.url ? <p>{feed.url}</p> : <>
          <label>Private HTTPS address
            <input name={"url-" + index} type="password" maxLength={4096} autoComplete="off" />
          </label>
          <label>Bearer token (optional)
            <input name={"token-" + index} type="password" maxLength={4096} autoComplete="off" />
          </label>
        </>}
        <ArchiveReader entries={feed.archive} />
      </div>)}
    </fieldset>
    <button className="primary" disabled={busy}>Restore selected feeds</button>
  </form>;
}

export function Settings({
  host,
  feeds,
  prefs,
  update,
  imported,
  extras,
  organize,
}) {
  const storage = feeds.find(feed => feed.pro?.storage)?.pro.storage;
  const [review, setReview] = useState(null);
  const [message, setMessage] = useState("");
  const [restoring, setRestoring] = useState(false);
  const previewId = useRef(0);
  const file = useRef(null);
  const backup = useRef(false);
  function pick(replace) {
    previewId.current++;
    setReview(null);
    setMessage("");
    backup.current = replace;
    file.current.value = "";
    file.current.accept = replace ? ".json" : ".opml,.xml";
    file.current.click();
  }
  async function preview(e) {
    const selected = e.target.files[0];
    if (!selected) return;
    const requestId = ++previewId.current;
    setReview(null);
    try {
      if (host.cloud && !backup.current && selected.size > 1000000)
        throw Error("Import an OPML file under 1 MB.");
      const text = await selected.text();
      if (requestId !== previewId.current) return;
      if (backup.current && host.cloud) {
        const recovery = host.prepareRecovery(text);
        setReview(recovery);
        setMessage("Review your Pro export before restoring.");
        requestAnimationFrame(() => file.current?.closest("dialog").querySelector("#review input")?.focus());
        return;
      }
      let data;
      if (backup.current) {
        try { data = restore(text); }
        catch (error) {
          const parsed = JSON.parse(text);
          if (parsed?.format === "rssfitness-pro" || parsed?.feeds?.some?.(f => f?.feedId && f.kind))
            throw Error("Restore Pro exports on the Pro website. Your local library hasn’t changed.");
          throw error;
        }
      } else data = outlines(text, { fallbackName: !host.cloud });
      if (host.cloud && data.length > host.feedLimit)
        throw Error(`Import up to ${host.feedLimit} feeds at a time.`);
      setReview(data);
      setMessage(
        (backup.current
          ? "Replace your entire local library with "
          : "Import ") +
          data.length +
          (host.cloud
            ? " subscriptions as PUBLIC feeds? Only include public URLs. Add private feeds individually."
            : " subscriptions?" + host.importHint(data)),
      );
    } catch (e) {
      if (requestId === previewId.current) setMessage(e.message);
    }
  }
  async function approve(form) {
    if (restoring) return;
    setRestoring(true);
    try {
      if (review.feeds) await host.recover(review, form, setMessage);
      else await host.importFeeds(review, backup.current);
      file.current.closest("dialog").close();
      imported();
    } catch (e) {
      setMessage(e.message + (review.feeds ? " Feeds already restored are kept. Check the library before retrying." : ""));
    } finally {
      setRestoring(false);
    }
  }
  return (
    <dialog
      id="options"
      aria-labelledby="settingsTitle"
      onCancel={event => { if (restoring) event.preventDefault(); }}
      onClose={() => {
        previewId.current++;
        setReview(null);
        setMessage("");
      }}
    >
      <h2 id="settingsTitle">Settings</h2>
      {extras?.account}
      {storage && (
        <>
          <h3>Private feed storage</h3>
          <p>{(storage.used / 1e6).toFixed(1)} of {storage.limit / 1e6} MB used. Shared public articles don’t count toward this limit.</p>
          {feeds.some(feed => feed.pro?.storageBlocked) && (
            <p role="status">Some updates didn’t fit. Pro will retry after cleanup. Remove a private feed to free space sooner. Removing a feed also deletes its stars.</p>
          )}
        </>
      )}
      <ThemeSelect />
      {extras?.access}
      <h3>Reading</h3>
      <div id="readingOptions">
        <Preferences values={prefs} update={update} />
      </div>
      <p>
        Automatic mode loads linked articles for entries under 1,200 characters,
        except private Pro feeds and media posts. On demand starts with the feed
        entry. Feed only skips article downloads. You can still show articles
        saved on this device. Images load automatically by default. Image hosts
        can see your IP address.
      </p>
      {extras?.storage}
      <h3>Subscriptions</h3>
      <Organize feeds={feeds} organize={organize} />
      <p>
        OPML transfers subscriptions and folders. Private and detected personal
        addresses are excluded.
      </p>
      <button id="import" disabled={restoring} onClick={() => pick(false)}>
        Import OPML
      </button>{" "}
      <button
        id="export"
        onClick={() => download("rssfitness.opml", opml(exportable(feeds)))}
      >
        Export OPML
      </button>
      <input type="file" hidden id="file" ref={file} onChange={preview} />
      <div id="review" hidden={!message}>
        <p role="status">{message}</p>
        {review?.feeds && <RecoveryReview review={review} submit={approve} busy={restoring} />}
        <button id="approve" disabled={restoring} hidden={!review || !!review.feeds} onClick={approve}>
          Continue
        </button>
      </div>
      <h3>{host.cloud ? "Pro export and recovery" : "Local backup"}</h3>
      <p>
        {host.cloud
          ? "Export synced text, subscriptions, folders, read status and stars. Keep this file private. Restore here to collect feeds again and match saved states by article ID. Private links must be re-entered. Items no longer published or retained may be available only as text in the file."
          : "Save local articles and subscriptions before uninstalling. Restore replaces the local library. Keep backups private."}
      </p>
      <button
        id="backup"
        onClick={async () => {
          try {
            download(
              host.cloud ? "rssfitness-pro.json" : "rssfitness.json",
              JSON.stringify(await host.backup()),
            );
          } catch (e) {
            setMessage(e.message);
          }
        }}
      >
        {host.cloud ? "Export Pro library" : "Save backup"}
      </button>{" "}
      <button id="restore" disabled={restoring} onClick={() => pick(true)}>
        {host.cloud ? "Restore Pro export" : "Restore backup"}
      </button>
      <h3>Keyboard shortcuts</h3>
      <button
        id="shortcuts"
        role="switch"
        aria-checked={prefs.shortcuts !== "off"}
        onClick={() =>
          update("shortcuts", prefs.shortcuts === "off" ? "on" : "off")
        }
      >
        Single-key shortcuts
      </button>
      <p>
        J / K · Next / previous &nbsp; Enter · Expand or close
        <br />M · Toggle read &nbsp; S · Star &nbsp; V · Open original
      </p>
      <footer>
        <button
          className="close"
          disabled={restoring}
          onClick={(e) => e.target.closest("dialog").close()}
        >
          Done
        </button>
      </footer>
    </dialog>
  );
}
