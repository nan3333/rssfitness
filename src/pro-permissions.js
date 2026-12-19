// Only the Firefox package declares optional data collection. Keep the native
// request on the user gesture and recheck it even in background sync jobs.
const api = globalThis.browser || chrome;
const optional = api.runtime.getManifest().browser_specific_settings?.gecko
  ?.data_collection_permissions?.optional;

export function requestProAccess(origin) {
  return api.permissions.request({
    origins: [origin + "/*"],
    ...(optional && { data_collection: optional }),
  });
}

export async function checkProConsent() {
  if (!optional) return;
  const granted = (await api.permissions.getAll()).data_collection;
  if (!optional.every(type => granted?.includes(type)))
    throw Error("Pro sync is paused. Restore data permissions in Firefox’s Add-ons Manager to resume.");
}
