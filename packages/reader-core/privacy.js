export function hasLoginCredentials(url) {
  return Boolean(url.username || url.password ||
    [...url.searchParams.keys()].some(key => /^(?:pass|passwd|password|pwd|user_?password|username)$/i.test(key)));
}

// Shared by subscription forms, OPML exports and the public catalog boundary.
export function needsPrivacy(raw) {
  if (!raw) return false;
  try {
    const url = new URL(raw.includes("://") ? raw : "https://" + raw);
    if (hasLoginCredentials(url)) return true;
    if (
      /(^|\.)patreon\.com\.?$/i.test(url.hostname) &&
      (/^\/rss(?:\/|$)/i.test(url.pathname) || url.search)
    )
      return true;
    return [...url.searchParams.keys()].some((key) =>
      /^(?:auth(?:orization)?|bearer|key|api[_-]?key|secret|password|pass|signature|sig|hash|(?:.*[_-])?token|accessToken|authToken|private[_-]?key|x-amz-signature)$/i.test(
        key,
      ),
    );
  } catch {
    return false;
  }
}
