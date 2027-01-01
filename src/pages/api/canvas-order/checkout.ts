/**
 * POST /api/canvas-order/checkout
 *
 * Second half of the upload-and-order flow. Each print file is already
 * in the private print-uploads bucket (see ./upload-url.ts). Here we
 * check every file is really there, re-price the whole order from the
 * catalogue (the browser's price is never used), open a Stripe Checkout
 * session and write a pending order (kind "canvas_print") holding the
 * file paths. The Stripe webhook marks it paid and emails the studio
 * download links.
 *
 * Body: { items: [...], delivery, speed, proof, name, email, phone, notes, turnstile }.
 * A single image sent the old way (its fields at the top level) still works.
 */
import type { APIRoute } from "astro";
import Stripe from "stripe";
import { createSupabaseAdminClient } from "../../../lib/supabase-server";
import { verifyTurnstile } from "../../../lib/turnstile";
import { idempotencyKey } from "../../../lib/stripe-idem";
import { getCanvasBySlug } from "../../../lib/canvases";
import { getFloatFrameBySlug } from "../../../lib/float-frames";
import {
  MAX_QUANTITY,
  MAX_CART_ITEMS,
  MIN_ORDER_PPI,
  PRINT_UPLOADS_BUCKET,
  SPEEDS,
  describeCanvasOrder,
  normaliseDelivery,
  normaliseSpeed,
  cleanHexColour,
  ppiForFront,
  matchesFileShape,
  MAX_FILE_WRAP_CM,
  priceCanvasOrder,
  priceCanvasCart,
  floatOuterCm,
  type CanvasOrderConfig,
  type CartLine,
  type Finishing,
  type WrapStyle,
  type RollFor,
  ROLL_CUSTOM_MIN_CM,
  ROLL_CUSTOM_MAX_CM,
} from "../../../lib/canvas-order";

export const prerender = false;

const bad = (error: string, status = 400) =>
  new Response(JSON.stringify({ error }), { status, headers: { "content-type": "application/json" } });

const FINISHINGS: Finishing[] = ["rolled", "1in", "1.5in", "float"];
const WRAPS: WrapStyle[] = ["mirror", "image", "colour"];
const UPLOAD_PATH = /^[0-9a-f-]{36}\/(original\.(jpg|png)|preview\.jpg)$/;

type StripeLineItems = NonNullable<Parameters<Stripe["checkout"]["sessions"]["create"]>[0]>["line_items"] & object;

interface CheckedItem extends Omit<CartLine, "canvas"> {
  canvas: NonNullable<Awaited<ReturnType<typeof getCanvasBySlug>>>;
  ppi: number;
  description: string;
  unitSGD: number;
  priceLines: { label: string; amount: number }[];
  upload: { filePath: string; previewPath: string; fileName: string; pxW: number; pxH: number; bytes: number };
}

/** Check one image of the order. Returns the checked item, or a message for the customer. */
async function checkItem(
  raw: Record<string, unknown>,
  supabase: NonNullable<ReturnType<typeof createSupabaseAdminClient>>,
): Promise<CheckedItem | string> {
  const str = (k: string, max = 200) => String(raw[k] ?? "").trim().slice(0, max);
  const num = (k: string) => Number(raw[k]);

  // File
  const filePath = str("filePath");
  const previewPath = str("previewPath");
  const fileName = str("fileName", 120).replace(/[^\w.() -]/g, "_") || "print file";
  const pxW = Math.round(num("pxW"));
  const pxH = Math.round(num("pxH"));
  if (!UPLOAD_PATH.test(filePath) || !UPLOAD_PATH.test(previewPath) || filePath.split("/")[0] !== previewPath.split("/")[0]) {
    return "Please upload your image again.";
  }
  if (!(pxW > 0 && pxH > 0 && pxW < 100_000 && pxH < 100_000)) return "Please upload your image again.";
  const group = filePath.split("/")[0]!;
  const { data: listed, error: listErr } = await supabase.storage.from(PRINT_UPLOADS_BUCKET).list(group);
  const original = listed?.find((f) => `${group}/${f.name}` === filePath);
  if (listErr || !original) return "We couldn't find your uploaded image. Please upload it again.";
  const bytes = Number((original.metadata as { size?: number } | null)?.size ?? 0);

  // Configuration
  const cfg: CanvasOrderConfig = {
    widthCm: Math.round(num("widthCm") * 10) / 10,
    heightCm: Math.round(num("heightCm") * 10) / 10,
    finishing: str("finishing") as Finishing,
    wrap: str("wrap") as WrapStyle,
    quantity: Math.floor(num("quantity")),
    delivery: "self",
    fileWrapCm: Math.round(Math.max(0, num("fileWrapCm") || 0) * 10) / 10,
    rollFor: str("finishing") === "rolled" && ["1in", "1.5in", "custom"].includes(str("rollFor")) ? (str("rollFor") as RollFor) : null,
  };
  if (cfg.rollFor === "custom") {
    const side = Math.round(num("rollCustomCm") * 10) / 10;
    if (!(side >= ROLL_CUSTOM_MIN_CM && side <= ROLL_CUSTOM_MAX_CM))
      return `Extra canvas can be ${ROLL_CUSTOM_MIN_CM} to ${ROLL_CUSTOM_MAX_CM} cm on each side.`;
    cfg.rollCustomCm = side;
  }
  if (cfg.fileWrapCm! > MAX_FILE_WRAP_CM) return `The wrap in your file can be up to ${MAX_FILE_WRAP_CM} cm per side.`;
  // A file that already has its sides is printed as supplied: the wrap is the file's own pixels.
  if (cfg.fileWrapCm) cfg.wrap = "image";
  if (!FINISHINGS.includes(cfg.finishing)) return "Pick a finishing.";
  // A plain white border is offered only on rolled prints with extra canvas.
  if (!WRAPS.includes(cfg.wrap) && !(cfg.wrap === "white" && cfg.rollFor)) cfg.wrap = "mirror";
  // Float frames hide the sides, so image wrap isn't offered there (unless the file has its own wrap).
  if (cfg.finishing === "float" && cfg.wrap === "image" && !cfg.fileWrapCm) cfg.wrap = "mirror";
  cfg.edgeColour = cfg.wrap === "colour" ? cleanHexColour(raw.edgeColour) : null;
  if (cfg.wrap === "colour" && !cfg.edgeColour && (cfg.finishing !== "rolled" || cfg.rollFor)) return "Pick a colour for the edges.";
  if (!(cfg.quantity >= 1 && cfg.quantity <= MAX_QUANTITY)) return `Quantity 1 to ${MAX_QUANTITY}, please.`;
  if (!(cfg.widthCm >= 10 && cfg.heightCm >= 10)) return "The smallest print is 10 cm on each side.";
  // We print the whole image, uncropped, so the size must keep its shape.
  if (!matchesFileShape(pxW, pxH, cfg.widthCm, cfg.heightCm, cfg.fileWrapCm)) {
    return "That size doesn't match your image's shape. Please pick the size again.";
  }
  const ppi = ppiForFront(pxW, pxH, cfg.widthCm, cfg.heightCm, cfg.fileWrapCm);
  if (ppi < MIN_ORDER_PPI - 0.5) {
    return `At this size your image is only ${Math.round(ppi)} PPI. Pick a smaller size, or WhatsApp us to talk it through.`;
  }

  const canvas = await getCanvasBySlug(str("canvasSlug"));
  if (!canvas) return "That canvas isn't available. Please pick another.";
  const frameRow = cfg.finishing === "float" ? await getFloatFrameBySlug(str("frameSlug")) : null;
  if (cfg.finishing === "float" && (!frameRow || !frameRow.published)) return "Pick a float frame colour.";
  const frame = frameRow ? { id: frameRow.slug, label: frameRow.label, sellPerM: frameRow.sellPerM } : null;

  const price = priceCanvasOrder(cfg, canvas, frame);
  if (!price.ok) return price.message;

  return {
    cfg,
    canvas,
    frame,
    ppi,
    description: describeCanvasOrder(cfg, canvas.name, frame?.label ?? null, ppi, frame?.id ?? null),
    unitSGD: price.unitSGD,
    priceLines: price.lines,
    upload: { filePath, previewPath, fileName, pxW, pxH, bytes },
  };
}

export const POST: APIRoute = async ({ request, url, clientAddress }) => {
  const stripeKey = import.meta.env.STRIPE_SECRET_KEY;
  if (!stripeKey) return bad("Payments aren't configured on this environment. Please WhatsApp us.", 503);
  const supabase = createSupabaseAdminClient();
  if (!supabase) return bad("Orders aren't configured on this environment. Please WhatsApp us.", 503);

  let b: Record<string, unknown>;
  try {
    b = await request.json();
  } catch {
    return bad("Invalid request.");
  }
  const str = (k: string, max = 200) => String(b[k] ?? "").trim().slice(0, max);

  const ip = clientAddress ?? request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? null;
  if (!(await verifyTurnstile(str("turnstile", 4000), ip, "canvas-order"))) {
    return bad("Captcha check failed. Please refresh and try again.");
  }

  // Customer
  const name = str("name", 100);
  const email = str("email", 254);
  const phone = str("phone", 40);
  const notes = str("notes", 2000);
  if (!name) return bad("Please add your name.");
  if (!/.+@.+\..+/.test(email)) return bad("Please add a valid email.");
  if (phone.replace(/\D/g, "").length < 6) return bad("Please add a phone number we can reach you on.");

  // Images (the old single-image body is one item)
  const rawItems = (Array.isArray(b.items) ? b.items : [b]) as Record<string, unknown>[];
  if (!rawItems.length) return bad("Add an image to your order.");
  if (rawItems.length > MAX_CART_ITEMS) return bad(`Up to ${MAX_CART_ITEMS} images per order, please.`);
  const items: CheckedItem[] = [];
  for (let i = 0; i < rawItems.length; i++) {
    const r = await checkItem(rawItems[i] ?? {}, supabase);
    if (typeof r === "string") return bad(rawItems.length > 1 ? `Image ${i + 1}: ${r}` : r);
    items.push(r);
  }

  const deliveryOption = normaliseDelivery(str("delivery"));
  const speed = normaliseSpeed(str("speed"));
  const proof = b.proof === true || b.proof === "true";
  const price = priceCanvasCart(items, deliveryOption, speed);
  if (!price.ok) return bad(price.message);

  // Orders elsewhere on the site know delivery as "self" or "local"; keep that, and record the option.
  const deliveryMethod = deliveryOption === "self" ? "self" : "local";
  const deliveryName =
    deliveryOption === "courier"
      ? "Standard courier delivery"
      : deliveryOption === "scheduled"
        ? price.delivery.oversized
          ? "Scheduled delivery (oversized)"
          : "Scheduled delivery"
        : null;

  // Stripe line items: each image (with a signed preview Stripe can show), express, delivery.
  const stripeLineItems: StripeLineItems = [];
  for (const it of items) {
    const { data: signedPreview } = await supabase.storage
      .from(PRINT_UPLOADS_BUCKET)
      .createSignedUrl(it.upload.previewPath, 60 * 60 * 24 * 7);
    stripeLineItems.push({
      quantity: it.cfg.quantity,
      price_data: {
        currency: "sgd",
        unit_amount: Math.round(it.unitSGD * 100),
        product_data: {
          name: "Canvas print",
          description: it.description,
          images: signedPreview?.signedUrl ? [signedPreview.signedUrl] : undefined,
        },
      },
    });
  }
  if (price.expressSGD > 0) {
    stripeLineItems.push({
      quantity: 1,
      price_data: { currency: "sgd", unit_amount: Math.round(price.expressSGD * 100), product_data: { name: SPEEDS[speed].label } },
    });
  }
  if (price.deliverySGD > 0 && deliveryName) {
    stripeLineItems.push({
      quantity: 1,
      price_data: { currency: "sgd", unit_amount: Math.round(price.deliverySGD * 100), product_data: { name: deliveryName } },
    });
  }

  const flags = [speed !== "standard" ? SPEEDS[speed].label.replace("Express, ", "EXPRESS · ") : "", proof ? "PROOF FIRST" : ""]
    .filter(Boolean)
    .join(" · ");

  const stripe = new Stripe(stripeKey);
  let session: Stripe.Checkout.Session;
  try {
    session = await stripe.checkout.sessions.create(
      {
        mode: "payment",
        customer_email: email,
        line_items: stripeLineItems,
        shipping_address_collection: deliveryMethod === "local" ? { allowed_countries: ["SG"] } : undefined,
        success_url: `${url.origin}/checkout/success?session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${url.origin}/canvas-printing/order`,
        metadata: {
          source: "fineartprinting",
          kind: "canvas_print",
          delivery: deliveryMethod,
          delivery_option: deliveryOption,
          delivery_name: deliveryName ?? "",
          speed,
          proof: proof ? "yes" : "no",
          flags,
        },
      },
      {
        idempotencyKey: idempotencyKey("canvas_print", {
          files: items.map((i) => i.upload.filePath),
          cfgs: items.map((i) => ({ ...i.cfg, canvas: i.canvas.slug, frame: i.frame?.id })),
          email,
          deliveryOption,
          speed,
          proof,
        }),
      },
    );
  } catch (e: unknown) {
    return bad(`Stripe error: ${e instanceof Error ? e.message : String(e)}`, 502);
  }

  // Express and proof requests ride along as their own lines, so the
  // emails and the admin order page show them without special handling.
  const serviceLines = [
    ...(price.expressSGD > 0
      ? [{ kind: "service", artworkTitle: SPEEDS[speed].label, artworkArtist: null, description: SPEEDS[speed].note, quantity: 1, unitPriceSGD: price.expressSGD }]
      : []),
    ...(proof
      ? [{ kind: "service", artworkTitle: "Digital proof before printing", artworkArtist: null, description: "We'll email you a proof to approve before we print.", quantity: 1, unitPriceSGD: 0 }]
      : []),
  ];

  // Unlike the shop, this row must exist: it's the only place the file
  // paths are kept. If it can't be written, stop before they pay.
  const { error: insErr } = await supabase.from("orders").insert({
    stripe_session_id: session.id,
    status: "pending",
    kind: "canvas_print",
    delivery_method: deliveryMethod,
    customer_name: name,
    customer_email: email,
    customer_phone: phone,
    subtotal_sgd: price.itemsSGD + price.expressSGD,
    delivery_sgd: price.deliverySGD,
    total_sgd: price.totalSGD,
    line_items: [
      ...items.map((it, i) => ({
        kind: "canvas_print",
        artworkTitle: items.length > 1 ? `Canvas print ${i + 1} of ${items.length}` : "Canvas print",
        artworkArtist: null,
        description: it.description,
        quantity: it.cfg.quantity,
        unitPriceSGD: it.unitSGD,
        substrate: "canvas",
        widthCm: it.cfg.widthCm,
        heightCm: it.cfg.heightCm,
        config: {
          canvasSlug: it.canvas.slug,
          canvasName: it.canvas.name,
          finishing: it.cfg.finishing,
          wrap: it.cfg.finishing === "rolled" && !it.cfg.fileWrapCm && !it.cfg.rollFor ? null : it.cfg.wrap,
          rollFor: it.cfg.rollFor ?? null,
          rollCustomCm: it.cfg.rollFor === "custom" ? it.cfg.rollCustomCm : null,
          fileWrapCm: it.cfg.fileWrapCm || null,
          edgeColour: it.cfg.edgeColour ?? null,
          floatFrame: it.frame?.label ?? null,
          // Overall framed size (0.5 cm gap + the frame's face, each side), for measured frames.
          framedSizeCm: it.cfg.finishing === "float" ? floatOuterCm(it.cfg.widthCm, it.cfg.heightCm, it.frame?.id) : null,
          ppi: Math.round(it.ppi),
          priceLines: it.priceLines,
          // Order-wide choices, kept on each image for the admin job view.
          deliveryOption,
          speed,
          proof,
        },
        upload: it.upload,
        // Order notes ride on the first image.
        notes: i === 0 ? notes || null : null,
      })),
      ...serviceLines,
    ],
  });
  if (insErr) {
    console.error("[canvas-order/checkout] pending insert failed:", insErr.message);
    try {
      await stripe.checkout.sessions.expire(session.id);
    } catch {
      /* it expires by itself in 24h */
    }
    return bad("We couldn't save your order. Please try again, or WhatsApp us.", 502);
  }

  return new Response(JSON.stringify({ url: session.url }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
};
