import Stripe from "stripe";
import { paymentsDisabled } from "./production.js";

let stripe;
export function stripeClient() {
  if (paymentsDisabled()) throw new Error("PAYMENTS_DISABLED");
  if (!process.env.STRIPE_SECRET_KEY) throw new Error("STRIPE_NOT_CONFIGURED");
  stripe ??= new Stripe(process.env.STRIPE_SECRET_KEY);
  return stripe;
}

export function appUrl() {
  const value = process.env.PUBLIC_APP_URL;
  if (!value) throw new Error("APP_URL_NOT_CONFIGURED");
  const url = new URL(value);
  if (url.protocol !== "https:" && process.env.NODE_ENV === "production")
    throw new Error("APP_URL_NOT_CONFIGURED");
  return url.origin;
}
