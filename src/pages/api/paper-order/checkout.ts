/**
 * POST /api/paper-order/checkout
 *
 * The paper twin of /api/canvas-order/checkout. Each print file is already
 * in the private print-uploads bucket (uploaded via /api/canvas-order/upload-url).
 * Here we check every file is really there, re-price the whole order from
 * the papers table (the browser's price is never used), open a Stripe
 * Checkout session and write a pending order (kind "paper_print") holding
 * the file paths. The Stripe webhook marks it paid and emails the studio.
 *
 * Body: { items: [...], delivery, speed, proof, framingQuote, framingNotes, name, email, phone, notes, turnstile }.
 */
import type { APIRoute } from "astro";
import Stripe from "stripe";
import { createSupabaseAdminClient } from "../../../lib/supabase-server";
import { verifyTurnstile } from "../../../lib/turnstile";
import { idempotencyKey } from "../../../lib/stripe-idem";
import { getPaperBySlug } from "../../../lib/papers";
import {
  MAX_CART_ITEMS,
  MAX_QUANTITY,
  MIN_ORDER_PPI,
  PRINT_UPLOADS_BUCKET,
  SPEEDS,
  matchesFileShape,
  normaliseDelivery,
  normaliseSpeed,
  ppiAt,
} from "../../../lib/canvas-order";
import {
  cleanBorderCm,
  describePaperOrder,
  cleanFramingPrefs,
  describeFramingPrefs,
  fitImageCm,
  type FramingPrefs,
  isSheetName,
  marginsCm,
  pricePaperCart,
  pricePaperLine,
  sheetSizeCm,
  standardSheet,
  type PaperOrderConfig,
} from "../../../lib/paper-order";
import type { PaperFamily } from "../../../data/pricing/paper";

export const prerender = false;

const bad = (error: string, status = 400) =>
  new Response(JSON.stringify({ error }), { status, headers: { "content-type": "application/json" } });

const UPLOAD_PATH = /^[0-9a-f-]{36}\/(original\.(jpg|png)|preview\.jpg)$/;

type StripeLineItems = NonNullable<Parameters<Stripe["checkout"]["sessions"]["create"]>[0]>["line_items"] & object;

interface CheckedItem {
  cfg: PaperOrderConfig;
  paper: PaperFamily & { slug: string };
  ppi: number;
  description: string;
  unitSGD: number;
  priceLines: { label: string; amount: number }[];
  upload: { filePath: string; previewPath: string; fileName: string; pxW: number; pxH: number; bytes: number };
}

/** What happens to the print while a framing quote is open (agreed policy: hold, then decide). */
const FRAMING_HOLD_TEXT =
  "We'll hold your print until you've decided on the framing quote. If you go ahead, the delivery you've paid for goes towards delivering the framed piece. If you decide not to frame it, or we don't hear back, we'll send or hand over the print as ordered.";

/**
 * The framing answers for the order's service line, seen in the admin and emails:
 * one line when every image matches, otherwise one per image; then the note.
 */
function framingDescription(byItem: (FramingPrefs | null)[], notes: string): string {
  const list = byItem.filter((p): p is FramingPrefs => !!p);
  const key = (p: FramingPrefs) => `${p.frame}|${p.mat}|${p.glazing}`;
  const same = list.every((p) => key(p) === key(list[0]!));
  const body = same || list.length < 2
    ? describeFramingPrefs({ ...list[0]!, notes: "" })
    : list.map((p, i) => `Image ${i + 1}: ${describeFramingPrefs({ ...p, notes: "" })}`).join("; ");
  return notes ? `${body} · Notes: ${notes}` : body;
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

  // Configuration. Fit sizing: the image size, with any border added outside.
  // Standard sizing: a fixed sheet; we fit the whole image inside it ourselves
  // (never trusting the browser's numbers), keeping the minimum margin.
  const borderCm = cleanBorderCm(raw.borderCm);
  // Optional deeper bottom border (for signing); kept only when deeper than the border.
  const bottomRaw = raw.bottomCm == null || raw.bottomCm === "" ? 0 : cleanBorderCm(raw.bottomCm);
  const bottomCm = bottomRaw > borderCm ? bottomRaw : null;
  const quantity = Math.floor(num("quantity"));
  let cfg: PaperOrderConfig;
  if (raw.sizeMode === "standard") {
    if (!isSheetName(raw.sheetName)) return "Please pick the paper size again.";
    const sheet = standardSheet(raw.sheetName, raw.orientation === "landscape" ? "landscape" : "portrait");
    const fit = fitImageCm(pxW, pxH, sheet, borderCm, bottomCm);
    if (!fit) return `${bottomCm ? "These margins leave" : `A ${borderCm} cm margin leaves`} no room on ${sheet.name}. Pick a smaller margin.`;
    cfg = { ...fit, borderCm, bottomCm, quantity, sheet };
  } else {
    cfg = { widthCm: Math.round(num("widthCm") * 10) / 10, heightCm: Math.round(num("heightCm") * 10) / 10, borderCm, bottomCm, quantity };
  }
  if (!(cfg.quantity >= 1 && cfg.quantity <= MAX_QUANTITY)) return `Quantity 1 to ${MAX_QUANTITY}, please.`;
  if (!(cfg.widthCm >= 10 && cfg.heightCm >= 10)) return cfg.sheet ? "With this margin the image would be under 10 cm. Pick a smaller margin or a larger sheet." : "The smallest print is 10 cm on each side.";
  // We print the whole image, uncropped, so the size must keep its shape.
  if (!cfg.sheet && !matchesFileShape(pxW, pxH, cfg.widthCm, cfg.heightCm)) return "That size doesn't match your image's shape. Please pick the size again.";
  const ppi = ppiAt(pxW, pxH, cfg.widthCm, cfg.heightCm);
  if (ppi < MIN_ORDER_PPI - 0.5) {
    return `At this size your image is only ${Math.round(ppi)} PPI. Pick a smaller size, or WhatsApp us to talk it through.`;
  }

  const row = await getPaperBySlug(str("paperSlug"));
  if (!row || !row.featured) return "That paper isn't available online. Please pick another.";
  const paper = {
    id: row.slug,
    slug: row.slug,
    name: row.name,
    sellPricePerSqm: row.sellPricePerSqm,
    maxPrintWidthCm: row.maxPrintWidthCm,
    maxPrintLengthCm: row.maxPrintLengthCm,
  };
  const price = pricePaperLine(cfg, paper);
  if (!price.ok) return price.message;

  return {
    cfg,
    paper,
    ppi,
    description: describePaperOrder(cfg, paper.name, ppi),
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
  if (!(await verifyTurnstile(str("turnstile", 4000), ip, "paper-order"))) {
    return bad("Captcha check failed. Please refresh and try again.");
  }

  // Customer
  const name = str("name", 100);
  const email = str("email", 254);
  const phone = str("phone", 40);
  const framingQuote = b.framingQuote === true || b.framingQuote === "true";
  // What the customer has in mind for framing, so staff can price it without a back-and-forth:
  // frame, mat and glazing for each image, and one note for the order.
  const legacyPrefs = b.framingPrefs && typeof b.framingPrefs === "object" ? (b.framingPrefs as Record<string, unknown>) : null;
  const framingNotes = framingQuote ? String(b.framingNotes ?? legacyPrefs?.notes ?? "").trim().slice(0, 500) : "";
  const notes = str("notes", 2000);
  if (!name) return bad("Please add your name.");
  if (!/.+@.+\..+/.test(email)) return bad("Please add a valid email.");
  if (phone.replace(/\D/g, "").length < 6) return bad("Please add a phone number we can reach you on.");

  const rawItems = (Array.isArray(b.items) ? b.items : []) as Record<string, unknown>[];
  if (!rawItems.length) return bad("Add an image to your order.");
  if (rawItems.length > MAX_CART_ITEMS) return bad(`Up to ${MAX_CART_ITEMS} images per order, please.`);
  const items: CheckedItem[] = [];
  const framingByItem: (FramingPrefs | null)[] = [];
  for (let i = 0; i < rawItems.length; i++) {
    const r = await checkItem(rawItems[i] ?? {}, supabase);
    if (typeof r === "string") return bad(rawItems.length > 1 ? `Image ${i + 1}: ${r}` : r);
    items.push(r);
    framingByItem.push(framingQuote ? { ...cleanFramingPrefs(rawItems[i]?.framingPrefs ?? legacyPrefs), notes: "" } : null);
  }

  const deliveryOption = normaliseDelivery(str("delivery"));
  const speed = normaliseSpeed(str("speed"));
  const proof = b.proof === true || b.proof === "true";
  const price = pricePaperCart(items, deliveryOption, speed);
  if (!price.ok) return bad(price.message);

  const deliveryMethod = deliveryOption === "self" ? "self" : "local";
  const deliveryName =
    deliveryOption === "courier"
      ? "Standard courier delivery, rolled in a tube"
      : deliveryOption === "scheduled"
        ? price.delivery.oversized
          ? "Scheduled delivery (oversized)"
          : "Scheduled delivery"
        : null;

  // Stripe line items: each image (with a signed preview Stripe can show), any minimum top-up, express, delivery.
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
          name: "Fine art paper print",
          description: it.description,
          images: signedPreview?.signedUrl ? [signedPreview.signedUrl] : undefined,
        },
      },
    });
  }
  const minimumName = "Minimum order top-up (orders start at S$30)";
  if (price.minimumTopUpSGD > 0) {
    stripeLineItems.push({
      quantity: 1,
      price_data: { currency: "sgd", unit_amount: Math.round(price.minimumTopUpSGD * 100), product_data: { name: minimumName } },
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
        // Shown on Stripe's payment page, above the Pay button.
        custom_text: framingQuote ? { submit: { message: "Custom framing quote requested: not included in this payment. We'll send a framing quote separately and hold your print until you've decided." } } : undefined,
        success_url: `${url.origin}/checkout/success?session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${url.origin}/print-on-paper/order`,
        metadata: {
          source: "fineartprinting",
          kind: "paper_print",
          delivery: deliveryMethod,
          delivery_option: deliveryOption,
          delivery_name: deliveryName ?? "",
          speed,
          proof: proof ? "yes" : "no",
          framing_quote: framingQuote ? "yes" : "no",
          flags,
        },
      },
      {
        idempotencyKey: idempotencyKey("paper_print", {
          files: items.map((i) => i.upload.filePath),
          cfgs: items.map((i) => ({ ...i.cfg, paper: i.paper.slug })),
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

  // Minimum, express and proof ride along as service lines, so the emails and admin show them without special handling.
  const serviceLines = [
    ...(price.minimumTopUpSGD > 0
      ? [{ kind: "service", artworkTitle: minimumName, artworkArtist: null, description: "", quantity: 1, unitPriceSGD: price.minimumTopUpSGD }]
      : []),
    ...(price.expressSGD > 0
      ? [{ kind: "service", artworkTitle: SPEEDS[speed].label, artworkArtist: null, description: SPEEDS[speed].note, quantity: 1, unitPriceSGD: price.expressSGD }]
      : []),
    ...(proof
      ? [{ kind: "service", artworkTitle: "Digital proof before printing", artworkArtist: null, description: "We'll email you a proof to approve before we print.", quantity: 1, unitPriceSGD: 0 }]
      : []),
    // An order-level request, covering every print in the order; staff see it in the order and the emails.
    ...(framingQuote
      ? [{ kind: "service", artworkTitle: "Custom framing quote requested", artworkArtist: null, description: `${framingDescription(framingByItem, framingNotes)}. Not included in this payment. We'll quote framing separately${items.length > 1 ? " for the prints in this order" : ""}. ${FRAMING_HOLD_TEXT}`, quantity: 1, unitPriceSGD: 0 }]
      : []),
  ];

  // This row must exist: it's the only place the file paths are kept. If it can't be written, stop before they pay.
  const { error: insErr } = await supabase.from("orders").insert({
    stripe_session_id: session.id,
    status: "pending",
    kind: "paper_print",
    delivery_method: deliveryMethod,
    customer_name: name,
    customer_email: email,
    customer_phone: phone,
    subtotal_sgd: price.itemsSGD + price.expressSGD,
    delivery_sgd: price.deliverySGD,
    total_sgd: price.totalSGD,
    line_items: [
      ...items.map((it, i) => ({
        kind: "paper_print",
        artworkTitle: items.length > 1 ? `Paper print ${i + 1} of ${items.length}` : "Paper print",
        artworkArtist: null,
        description: it.description,
        quantity: it.cfg.quantity,
        unitPriceSGD: it.unitSGD,
        substrate: "paper",
        widthCm: it.cfg.widthCm,
        heightCm: it.cfg.heightCm,
        config: {
          paperSlug: it.paper.slug,
          paperName: it.paper.name,
          sizingMode: it.cfg.sheet ? "standard" : "fit",
          sheetName: it.cfg.sheet?.name ?? null,
          orientation: it.cfg.sheet?.orientation ?? (it.cfg.widthCm >= it.cfg.heightCm ? "landscape" : "portrait"),
          imageSizeCm: { widthCm: it.cfg.widthCm, heightCm: it.cfg.heightCm },
          borderCm: it.cfg.borderCm,
          bottomCm: it.cfg.bottomCm ?? null,
          sheetSizeCm: sheetSizeCm(it.cfg),
          marginsCm: marginsCm(it.cfg),
          crop: false,
          ppi: Math.round(it.ppi),
          priceLines: it.priceLines,
          deliveryOption,
          speed,
          proof,
          framingQuote,
          framingPrefs: framingByItem[i] ? { frame: framingByItem[i]!.frame, mat: framingByItem[i]!.mat, glazing: framingByItem[i]!.glazing } : null,
          framingNotes: framingQuote && i === 0 ? framingNotes || null : null,
        },
        upload: it.upload,
        notes: i === 0 ? notes || null : null,
      })),
      ...serviceLines,
    ],
  });
  if (insErr) {
    console.error("[paper-order/checkout] pending insert failed:", insErr.message);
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
