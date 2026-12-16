import { requireClerkAccount } from "../../../../../lib/server/auth.js";
import { errorResponse, json } from "../../../../../lib/server/http.js";

export async function POST() {
  try {
    const { accountId } = await requireClerkAccount();
    return json({ accountId });
  } catch (error) {
    return errorResponse(error);
  }
}
