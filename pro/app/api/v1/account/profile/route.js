import { requireDeviceAccount } from "../../../../../lib/server/auth.js";
import { clerkUserForAccount, displayName } from "../../../../../lib/server/clerk-profile.js";
import { errorResponse, json } from "../../../../../lib/server/http.js";

function hasProxyableAvatar(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname === "img.clerk.com";
  } catch { return false; }
}

export async function GET(request) {
  try {
    const { accountId } = await requireDeviceAccount(request);
    const user = await clerkUserForAccount(accountId);
    return json({
      displayName: displayName(user),
      avatarAvailable: hasProxyableAvatar(user.imageUrl),
    });
  } catch (error) {
    return errorResponse(error);
  }
}
