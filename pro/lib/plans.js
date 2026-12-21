export const tiers = {
  pro: { name: "Pro", feedLimit: 100, monthly: "2.99", yearly: "29.99" },
  plus: { name: "Supporter", feedLimit: 500, monthly: "7.99", yearly: "79.99" },
};

export const plans = [
  {
    id: "monthly",
    tier: "pro",
    interval: "monthly",
    env: "STRIPE_PRICE_MONTHLY",
  },
  { id: "yearly", tier: "pro", interval: "yearly", env: "STRIPE_PRICE_YEARLY" },
  {
    id: "plus-monthly",
    tier: "plus",
    interval: "monthly",
    env: "STRIPE_PRICE_PLUS_MONTHLY",
  },
  {
    id: "plus-yearly",
    tier: "plus",
    interval: "yearly",
    env: "STRIPE_PRICE_PLUS_YEARLY",
  },
];
