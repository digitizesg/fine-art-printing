/**
 * Which uploaded print files to delete.
 *
 * Customers upload straight into the private print-uploads bucket before
 * they pay (files can be 200 MB), so uploads from people who never check
 * out, images removed from a cart and replaced files all pile up. Each
 * upload is a folder, <uuid>/original.jpg + preview.jpg.
 *
 * A folder is kept while any order that could still be real points at it:
 * every status except the dead ones (pending too long, abandoned, failed,
 * cancelled). So files in paid orders are never deleted here. Anything
 * else goes once it is older than UPLOAD_KEEP_DAYS.
 */

/** Uploads not in a live order are kept this long before deletion. */
export const UPLOAD_KEEP_DAYS = 7;
/** A pending order (checkout opened, not yet paid) still protects its files for this long. */
export const PENDING_GRACE_DAYS = 2;
const DEAD_STATUSES = new Set(["abandoned", "failed", "cancelled"]);
const DAY_MS = 24 * 60 * 60 * 1000;

export interface OrderRef {
  status: string;
  created_at: string;
  line_items: unknown;
}

/** Upload folders that orders still need. */
export function protectedFolders(orders: OrderRef[], now: Date): Set<string> {
  const keep = new Set<string>();
  for (const o of orders) {
    if (DEAD_STATUSES.has(o.status)) continue;
    if (o.status === "pending" && now.getTime() - Date.parse(o.created_at) > PENDING_GRACE_DAYS * DAY_MS) continue;
    const lines = Array.isArray(o.line_items) ? o.line_items : [];
    for (const li of lines as { upload?: { filePath?: unknown; previewPath?: unknown } }[]) {
      for (const p of [li?.upload?.filePath, li?.upload?.previewPath]) {
        if (typeof p === "string" && p.includes("/")) keep.add(p.split("/")[0]!);
      }
    }
  }
  return keep;
}

/** Whether an upload folder should go: not protected, and its newest file is older than the keep period. */
export function shouldDelete(folder: string, newestFileAt: string | null, keep: Set<string>, now: Date): boolean {
  if (keep.has(folder)) return false;
  if (!newestFileAt) return false; // can't tell its age: leave it
  return now.getTime() - Date.parse(newestFileAt) > UPLOAD_KEEP_DAYS * DAY_MS;
}
