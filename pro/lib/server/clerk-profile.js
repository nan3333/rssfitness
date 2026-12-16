import { clerkClient } from "@clerk/nextjs/server";
import { HttpError } from "./auth.js";
import { transaction } from "./db.js";

export async function clerkUserForAccount(accountId) {
  const result = await transaction(
    (client) => client.query(
      "SELECT subject FROM identity_links WHERE provider = 'clerk' AND account_id = $1 LIMIT 1",
      [accountId],
    ),
    { accountId },
  );
  const subject = result.rows[0]?.subject;
  if (!subject) throw new HttpError(404, "ACCOUNT_PROFILE_NOT_FOUND");
  const client = await clerkClient();
  return client.users.getUser(subject);
}

export function displayName(user) {
  const name = [user.firstName, user.lastName].filter(Boolean).join(" ").trim();
  return (name || user.username || "Pro account").slice(0, 120);
}
