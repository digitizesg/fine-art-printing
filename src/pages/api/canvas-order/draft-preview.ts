/**
 * POST /api/canvas-order/draft-preview
 *
 * For "Resume your order": the browser keeps the private storage paths of
 * images it already uploaded (never the images). This checks each upload is
 * still there (uploads are cleaned up after 7 days; see api/cron) and returns
 * short-lived signed links to the small previews only, so the page can show
 * them again. Paths are random UUID folders, known only to that browser.
 *
 * Body: { items: [{ filePath, previewPath }] }  ->  { urls: { [previewPath]: url | null } }
 */
import type { APIRoute } from "astro";
import { createSupabaseAdminClient } from "../../../lib/supabase-server";
import { MAX_CART_ITEMS, PRINT_UPLOADS_BUCKET } from "../../../lib/canvas-order";

export const prerender = false;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const ORIGINAL = /^[0-9a-f-]{36}\/original\.(jpg|png)$/;
const PREVIEW = /^[0-9a-f-]{36}\/preview\.jpg$/;

export const POST: APIRoute = async ({ request }) => {
  const supabase = createSupabaseAdminClient();
  if (!supabase) return json({ error: "not configured" }, 503);
  let body: { items?: { filePath?: unknown; previewPath?: unknown }[] };
  try {
    body = await request.json();
  } catch {
    return json({ error: "invalid" }, 400);
  }
  const list = Array.isArray(body.items) ? body.items.slice(0, MAX_CART_ITEMS) : [];
  const bucket = supabase.storage.from(PRINT_UPLOADS_BUCKET);
  const urls: Record<string, string | null> = {};
  for (const x of list) {
    const filePath = String(x?.filePath ?? "");
    const previewPath = String(x?.previewPath ?? "");
    if (!ORIGINAL.test(filePath) || !PREVIEW.test(previewPath)) continue;
    const group = filePath.split("/")[0]!;
    if (previewPath.split("/")[0] !== group) continue;
    urls[previewPath] = null;
    // Both the print file and its preview must still exist.
    const { data: files } = await bucket.list(group);
    const names = new Set((files ?? []).map((f) => `${group}/${f.name}`));
    if (!names.has(filePath) || !names.has(previewPath)) continue;
    const { data } = await bucket.createSignedUrl(previewPath, 60 * 10);
    urls[previewPath] = data?.signedUrl ?? null;
  }
  return json({ urls });
};
