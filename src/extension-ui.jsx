import { useLayoutEffect, useRef, useState } from "react";
import { needsPrivacy } from "../packages/reader-core/privacy.js";
import { ReaderAccount } from "./reader-header.js";

const actions = [
  ["sync", "Sync now"],
  ["review", "Import local library"],
  ["manage", "Manage Pro account"],
  ["signout", "Sign out of Pro"],
];

function ProReview() {
  const [review, setReview] = useState(null);
  useLayoutEffect(() => {
    const open = (event) => setReview((current) => current || event.detail);
    window.addEventListener("rss-pro-review", open);
    return () => window.removeEventListener("rss-pro-review", open);
  }, []);
  return review && <ImportDialog {...review} close={() => setReview(null)} />;
}

function ImportDialog({
  feeds,
  single,
  name,
  accountId,
  feedLimit,
  existingCount,
  existingPrivate,
  imported,
  close,
}) {
  const dialog = useRef(null);
  const all = useRef(null);
  const [rows, setRows] = useState(() =>
    feeds.map((feed) => {
      const locked = feed.privateFeed || needsPrivacy(feed.url);
      return {
        feed,
        locked,
        checked: single,
        kind: locked ? "private" : "public",
        host: new URL(feed.url).hostname,
      };
    }),
  );
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
  const selected = rows.filter((row) => row.checked);
  const hasPublic = selected.some((row) => row.kind === "public");
  const count = selected.length;
  const privateCount = selected.filter((row) => row.kind === "private").length;
  // Match the Pro import endpoints so a large selection doesn't stop halfway.
  const limit =
    count + existingCount > feedLimit
      ? `Your plan supports ${feedLimit} feeds. Select up to ${Math.max(0, feedLimit - existingCount)} to import.`
      : privateCount + existingPrivate > 25
        ? `Pro supports 25 private feeds. Select up to ${25 - existingPrivate} private feeds to import.`
        : "";
  useLayoutEffect(() => {
    dialog.current.showModal();
  }, []);
  useLayoutEffect(() => {
    if (all.current)
      all.current.indeterminate = count > 0 && count < rows.length;
  }, [count, rows.length]);

  function update(target, change) {
    setRows(
      rows.map((row) =>
        !target || row === target ? { ...row, ...change } : row,
      ),
    );
    setConfirmed(false);
    setFeedback("");
  }
  const ready = count > 0 && !limit && (!hasPublic || confirmed) && !busy;
  async function submit(event) {
    event.preventDefault();
    if (!ready) return;
    setBusy(true);
    let done = 0;
    try {
      await globalThis.rssProSync.syncSelected(
        selected.map(({ feed, kind }) => ({ ...feed, proReview: kind })),
        accountId,
        (total) => {
          done = total;
          setFeedback(
            total === count
              ? "Refreshing your Pro library…"
              : `Importing ${total} of ${count}…`,
          );
        },
      );
      imported(count);
      dialog.current.close();
    } catch (error) {
      const message =
        {
          FEED_LIMIT_REACHED:
            "Your account has reached its feed limit. Select fewer feeds.",
          PRIVATE_FEED_LIMIT_REACHED:
            "Your account has room for 25 private feeds. Select fewer private feeds.",
          PRO_ENTITLEMENT_REQUIRED:
            "An active Pro plan is required to import feeds.",
        }[error.code] || error.message;
      setFeedback(
        `${done} of ${count} imported. ${message} You can retry here.`,
      );
      setBusy(false);
    }
  }
  return (
    <dialog
      className="proReviewDialog"
      ref={dialog}
      aria-labelledby="proReviewTitle"
      onCancel={(event) => {
        if (busy) event.preventDefault();
      }}
      onClose={close}
    >
      <h2 id="proReviewTitle">
        {single ? "Sync this feed with Pro?" : "Import your local library"}
      </h2>
      <p>
        {name && (
          <>
            Signed in as <strong>{name}</strong>.{" "}
          </>
        )}
        Pro imports the feeds and folders you select. It matches read status and
        stars as it collects articles. Your local copy and downloaded text stay
        on this device.
      </p>
      <p>
        Public feeds are shared. Choose Private for paid or personal feeds. Pro
        encrypts private feed addresses for your account.
      </p>
      <form onSubmit={submit}>
        {!single && (
          <div className="proReviewTools">
            <label>
              <input
                type="checkbox"
                ref={all}
                checked={count === rows.length}
                disabled={busy}
                onChange={(e) => update(null, { checked: e.target.checked })}
              />
              Select all
            </label>
            <span>
              {count} of {rows.length} selected
            </span>
          </div>
        )}
        <div className="proReviewList">
          {rows.map((row) => {
            const { feed, host, kind, locked, checked } = row;
            const title = feed.title || host;
            return (
              <div className="proReviewRow" key={feed.url}>
                <label>
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={busy}
                    onChange={(e) => update(row, { checked: e.target.checked })}
                  />
                  <span>
                    {title}
                    <small>
                      {[feed.folder, host].filter(Boolean).join(" · ")}
                    </small>
                  </span>
                </label>
                <select
                  aria-label={"Storage type for " + title}
                  value={kind}
                  disabled={busy || locked}
                  onChange={(e) => update(row, { kind: e.target.value })}
                >
                  <option value="public" disabled={locked}>
                    Public feed
                  </option>
                  <option value="private">Private feed</option>
                </select>
              </div>
            );
          })}
        </div>
        {selected.some(({ feed }) => feed.items.length > 500) && (
          <p>
            Pro imports reading state for up to 500 articles per feed,
            prioritizing stars.
          </p>
        )}
        {hasPublic && (
          <label className="proReviewConfirm">
            <input
              type="checkbox"
              checked={confirmed}
              disabled={busy}
              onChange={(e) => setConfirmed(e.target.checked)}
            />
            I confirm the selected public feeds are publicly accessible and
            contain no private links or credentials.
          </label>
        )}
        <div className="proReviewFeedback" role="status">
          {limit || feedback}
        </div>
        <div className="proReviewActions">
          <button
            type="button"
            disabled={busy}
            onClick={() => dialog.current.close()}
          >
            Not now
          </button>
          <button type="submit" className="primary" disabled={!ready}>
            {single ? "Sync feed" : "Import selected feeds"}
          </button>
        </div>
      </form>
    </dialog>
  );
}

export const extensionUI = {
  account: (
    <ReaderAccount>
      {actions.map(([action, label]) => (
        <button key={action} role="menuitem" data-pro-action={action}>
          {label}
        </button>
      ))}
    </ReaderAccount>
  ),
  notice: (
    <div className="extensionConnectStatus" id="proNotice" hidden>
      <span role="status"></span>
      <button aria-label="Dismiss connection message">×</button>
    </div>
  ),
  extras: {
    access: (
      <>
        <h3>Feed access</h3>
        <button role="switch" aria-checked="false" id="access">
          Allow all sites
        </button>
        <p id="modeInfo"></p>
        <p id="accessError" role="alert"></p>
        <button id="recover" hidden>
          Allow existing subscriptions together
        </button>
      </>
    ),
    storage: <button id="storage">Storage &amp; cleanup</button>,
    account: (
      <>
        <h3>RSS fitness Pro</h3>
        <p>
          Pro is a paid service. Connecting links this browser to your account
          and syncs your Pro library, including read status and stars.
          You choose which local feeds to import.
        </p>
        <div className="proActions">
          <button id="proConnect">Connect to Pro</button>
          <button id="proReview" hidden>
            Import local library
          </button>
          <button id="proDisconnect" hidden>
            Sign out of Pro
          </button>
        </div>
        <p id="proStatus" role="status" aria-live="polite"></p>
      </>
    ),
    dialogs: (
      <>
        <ProReview />
        <dialog id="welcome" aria-labelledby="welcomeTitle">
          <h2 id="welcomeTitle">Welcome to RSS fitness</h2>
          <p>
            Your library stays in this browser. To check for new posts, RSS
            fitness requests your subscribed URLs from publishers about hourly
            while the browser runs. Images load automatically by default.
            Publishers and image hosts can see your IP address. Change image
            loading in Settings.
          </p>
          <button id="standard" className="choice">
            <strong>Standard · All sites</strong>Allow access to all HTTP and
            HTTPS sites once.
          </button>
          <button id="privateMode" className="choice">
            <strong>Privacy · Individual sites</strong>Ask when adding a new
            site. Approve imports together.
          </button>
          <p role="alert"></p>
        </dialog>
        <dialog id="storageDialog" aria-labelledby="storageTitle">
          <h2 id="storageTitle">Storage &amp; cleanup</h2>
          <p>
            Estimated library size <strong id="usage"></strong>
          </p>
          <progress id="meter" aria-label="Storage target used"></progress>
          <p id="stats"></p>
          <div id="retention"></div>
          <p>
            Starred articles and their full text are protected. Age limits run
            daily. Feed and storage limits can remove newer entries, including
            unread ones. RSS fitness clears cached text first under storage
            pressure, then read articles before unread ones.
          </p>
          <button id="resetLimits">Restore defaults</button>
          <p id="cleanupResult" role="status"></p>
          <button id="clearCache">Clear article cache</button>
          <button id="clean" className="primary">
            Clean up now
          </button>
          <footer>
            <button className="close">Done</button>
          </footer>
        </dialog>
      </>
    ),
  },
};
