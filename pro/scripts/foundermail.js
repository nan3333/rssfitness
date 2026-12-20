// Read-only. Never use a sender's success response as proof of receipt.
const mailbox = "hello@rss.fitness";
const endpoint = "https://api.foundermail.mx/messages/" + encodeURIComponent(mailbox) + "/query";
const exact = (addresses, address) => Array.isArray(addresses) && addresses.length === 1 &&
  addresses[0]?.toLowerCase() === address.toLowerCase();

export async function received(key, { subject, from, text }, request = fetch) {
  if (!key) throw Error("Missing inbox key");
  const response = await request(endpoint, {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(8000),
    headers: { "Content-Type": "application/json", "X-Api-Key": key },
    body: JSON.stringify({ filter: { inMailbox: "inbox", subject }, limit: 2 }),
  });
  if (!response.ok) throw Error("Inbox query failed");
  const result = await response.json();
  if (!Array.isArray(result.messages) || result.total !== result.messages.length || result.total > 1)
    throw Error("Ambiguous receipt");
  if (!result.total) return false;
  const row = result.messages[0];
  if (row.subject !== subject || row.folderRole?.toLowerCase() !== "inbox" ||
      row.direction?.toLowerCase() !== "inbound" || row.isDeleted !== false ||
      !exact(row.from, from) || !exact(row.to, mailbox) || row.isHtml ||
      row.body?.replaceAll("\r", "").trim() !== text) throw Error("Unverified inbox item");
  return true;
}
