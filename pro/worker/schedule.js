export function refreshMinutes(
  value = process.env.FEED_REFRESH_MINUTES ?? "60",
) {
  const minutes = Number(value);
  if (!Number.isInteger(minutes) || minutes < 15 || minutes > 1440)
    throw Error("FEED_REFRESH_MINUTES must be an integer from 15 to 1440.");
  return minutes;
}
