// Spool pill item-id encoding — shared by the server (mention provider +
// dispatch hook) and the frontend (pill label fixup). Pure on purpose.

/** The pill's item-id namespace: existing spools read `s:<id>`, the create
 *  pick reads `new:<uri-encoded name>` (`:` may not appear in an item id —
 *  the host composes wire ids as `<providerId>:<itemId>`). */
export const SPOOL_ITEM_PREFIX = "s:";
export const SPOOL_NEW_PREFIX = "new:";

/** The mention provider id this plugin registers ("spool" — NOT the plugin
 *  id "spools"). The host composes wire item ids as "<providerId>:<itemId>",
 *  so a pill on the wire reads "spool:s:spool_abc". */
export const SPOOL_MENTION_PROVIDER_ID = "spool";

/** Display name cap for the create pick (the pill must stay readable). */
export const SPOOL_NAME_MAX = 60;

/** The default name the bare "Create a New Spool" pick carries. */
export const SPOOL_NEW_DEFAULT_NAME = "New Spool";

/**
 * The create pick's MENU row text — deliberately free of the user's query.
 * The host ranks mention rows by how their title matches the query
 * (exact > prefix > substring > none, ties by the provider's own order), and
 * our returned spools always match, so a query-free row ranks `none` and
 * sorts strictly LAST — the row the up-arrow wrap from the search input
 * reaches first.
 */
export const SPOOL_CREATE_ROW_TITLE = "Create a new spool";
export const SPOOL_CREATE_ROW_SUBTITLE = "New spool — files this thread when you send";

/** Encode a spool name into the create pick's item id. */
export function spoolItemIdForName(name: string): string {
  return `${SPOOL_NEW_PREFIX}${encodeURIComponent(name)}`;
}

/** Decode the create pick's item id into the spool name it promises. */
export function spoolNameFromItemId(itemId: string): string | null {
  if (!itemId.startsWith(SPOOL_NEW_PREFIX)) return null;
  try {
    return decodeURIComponent(itemId.slice(SPOOL_NEW_PREFIX.length));
  } catch {
    return null;
  }
}

/** Strip the wire namespace off a pill's item id: the dispatch hook's blocks
 *  carry "<providerId>:<itemId>" (the host strips it only where it calls
 *  resolve()). A bare id is accepted for older queued rows; any OTHER prefix
 *  is not ours. */
export function normalizeSpoolItemId(itemId: string): string {
  for (const prefix of [`${SPOOL_MENTION_PROVIDER_ID}:`, "spools:"]) {
    if (itemId.startsWith(prefix)) return itemId.slice(prefix.length);
  }
  return itemId;
}
