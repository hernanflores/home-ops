import { applyFreshness } from "./normalize.mjs";

export function parseMaxAgeDays(value) {
  if (value === undefined || value === null) return null;
  const days = typeof value === "string" && value.trim() === "" ? NaN : Number(value);
  if (!Number.isFinite(days) || days < 0) throw new Error("report max age must be a non-negative number of days");
  return days;
}

// Hides tracker records from derived views only; canonical files are never changed.
// Age follows listing freshness: publication date, else when a scan last saw it.
export function recordsWithinAge(records, listings, now, maxAgeDays) {
  const limit = parseMaxAgeDays(maxAgeDays);
  if (limit === null) return records;
  const listingById = new Map(listings.map((listing) => [listing.id, listing]));
  return records.filter((record) => !(applyFreshness(listingById.get(record.listing_id), now, limit).age_days > limit));
}
