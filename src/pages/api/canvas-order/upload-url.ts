/**
 * POST /api/canvas-order/upload-url
 *
 * Gives the browser one-time signed upload URLs in the private
 * print-uploads bucket: one for the customer's print file and one for
 * a small preview the browser makes from it. The file goes straight
 * from the browser to Supabase Storage, so print files far bigger than
 * Vercel's ~4.5 MB request limit still work.
 */
import type { APIRoute } from "astro";
import { createSupabaseAdminClient } from "../../../lib/supabase-server";
import { ALLOWED_UPLOAD_TYPES, MAX_UPLOAD_BYTES, PRINT_UPLOADS_BUCKET } from "../../../lib/canvas-order";

export const prerender = false;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

export const POST: APIRoute = async ({ request }) => {
  const supabase = createSupabaseAdminClient();
  if (!supabase) return json({ error: "Uploads aren't configured here. Please WhatsApp us." }, 503);

  let body: { type?: string; size?: number };
  try {
    body = await request.json();
  } catch {
    return json({ error: "Invalid request." }, 400);
  }
  const type = String(body.type ?? "");
  const size = Number(body.size);
  if (!(ALLOWED_UPLOAD_TYPES as readonly string[]).includes(type)) {
    return json({ error: "Please upload a JPG or PNG." }, 400);
  }
  if (!Number.isFinite(size) || size <= 0 || size > MAX_UPLOAD_BYTES) {
    return json({ error: `Files up to ${MAX_UPLOAD_BYTES / 1024 / 1024} MB, please.` }, 400);
  }

  const group = crypto.randomUUID();
  const ext = type === "image/png" ? ".png" : ".jpg";
  const filePath = `${group}/original${ext}`;
  const previewPath = `${group}/preview.jpg`;

  const bucket = supabase.storage.from(PRINT_UPLOADS_BUCKET);
  const [file, preview] = await Promise.all([
    bucket.createSignedUploadUrl(filePath),
    bucket.createSignedUploadUrl(previewPath),
  ]);
  if (file.error || preview.error || !file.data || !preview.data) {
    console.error("[canvas-order/upload-url]", file.error?.message ?? preview.error?.message);
    return json({ error: "Could not start the upload. Please try again." }, 502);
  }
  return json({
    filePath,
    fileUrl: file.data.signedUrl,
    previewPath,
    previewUrl: preview.data.signedUrl,
  });
};
