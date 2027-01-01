/**
 * GET /api/cron/cleanup-uploads
 *
 * Daily (vercel.json crons): deletes uploaded print files that aren't in a
 * paid or otherwise live order, once they're over a week old. The rules are
 * in src/lib/upload-cleanup.ts.
 *
 * Only runs with the CRON_SECRET env var set; Vercel sends it as a Bearer
 * token on cron calls. Add ?dry=1 to see what would go without deleting.
 */
import type { APIRoute } from "astro";
import { createSupabaseAdminClient } from "../../../lib/supabase-server";
import { PRINT_UPLOADS_BUCKET } from "../../../lib/canvas-order";
import { protectedFolders, shouldDelete, type OrderRef } from "../../../lib/upload-cleanup";

export const prerender = false;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** Folders per run, so one run stays well inside the function time limit. */
const MAX_FOLDERS_PER_RUN = 300;

export const GET: APIRoute = async ({ request, url }) => {
  const secret = import.meta.env.CRON_SECRET;
  if (!secret) return json({ error: "CRON_SECRET is not set" }, 503);
  if (request.headers.get("authorization") !== `Bearer ${secret}`) return json({ error: "unauthorised" }, 401);
  const supabase = createSupabaseAdminClient();
  if (!supabase) return json({ error: "storage not configured" }, 503);
  const dry = url.searchParams.get("dry") === "1";
  const now = new Date();

  // Every order that holds uploads. Fail closed: if orders can't be read, delete nothing.
  const orders: OrderRef[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase
      .from("orders")
      .select("status, created_at, line_items")
      .eq("kind", "canvas_print")
      .range(from, from + 999);
    if (error) return json({ error: `orders: ${error.message}` }, 500);
    orders.push(...((data ?? []) as OrderRef[]));
    if (!data || data.length < 1000) break;
  }
  const keep = protectedFolders(orders, now);

  // Upload folders in the bucket.
  const bucket = supabase.storage.from(PRINT_UPLOADS_BUCKET);
  const folders: string[] = [];
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await bucket.list("", { limit: 1000, offset });
    if (error) return json({ error: `list: ${error.message}` }, 500);
    for (const f of data ?? []) if (/^[0-9a-f-]{36}$/.test(f.name)) folders.push(f.name);
    if (!data || data.length < 1000) break;
  }

  let checked = 0;
  let deletedFolders = 0;
  let freedBytes = 0;
  const errors: string[] = [];
  for (const folder of folders) {
    if (keep.has(folder)) continue;
    if (checked >= MAX_FOLDERS_PER_RUN) break;
    checked++;
    const { data: files, error } = await bucket.list(folder, { limit: 100 });
    if (error || !files) {
      errors.push(`${folder}: ${error?.message ?? "no listing"}`);
      continue;
    }
    if (!files.length) continue;
    const newest = files.map((f) => f.created_at ?? f.updated_at).filter(Boolean).sort().pop() ?? null;
    if (!shouldDelete(folder, newest, keep, now)) continue;
    const bytes = files.reduce((t, f) => t + Number((f.metadata as { size?: number } | null)?.size ?? 0), 0);
    if (!dry) {
      const { error: rmErr } = await bucket.remove(files.map((f) => `${folder}/${f.name}`));
      if (rmErr) {
        errors.push(`${folder}: ${rmErr.message}`);
        continue;
      }
    }
    deletedFolders++;
    freedBytes += bytes;
  }

  const result = {
    dry,
    folders: folders.length,
    protected: keep.size,
    checked,
    [dry ? "wouldDelete" : "deleted"]: deletedFolders,
    freedMB: Math.round(freedBytes / 1024 / 1024),
    errors: errors.slice(0, 20),
  };
  console.log("[cleanup-uploads]", JSON.stringify(result));
  return json(result);
};
