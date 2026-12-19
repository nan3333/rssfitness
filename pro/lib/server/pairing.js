import { createHash } from "node:crypto";
import { HttpError, readJson } from "./http.js";

export async function pairingRequest(request, subject, approving = false) {
  const body = await readJson(request, 2_000);
  // Compare the account shown in the confirmation with the current Clerk
  // identity. Never select the destination account from browser input.
  if (body?.userId !== subject || (approving && body.confirmed !== true))
    throw new HttpError(400, "CONFIRMATION_REQUIRED");
  const code = typeof body.userCode === "string" ? body.userCode.toUpperCase() : "";
  if (!/^[A-Z2-9]{5}-[A-Z2-9]{5}$/.test(code))
    throw new HttpError(400, "INVALID_OR_EXPIRED_CODE");
  return createHash("sha256").update(code).digest();
}
