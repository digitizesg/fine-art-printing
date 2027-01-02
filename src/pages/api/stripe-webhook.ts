import type { APIRoute } from "astro";
import Stripe from "stripe";
import { createSupabaseAdminClient } from "../../lib/supabase-server";
import {
  sendCustomerOrderConfirmation,
  sendStudioOrderNotification,
  sendValuationCustomerConfirmation,
  sendValuationStudioNotification,
  type OrderEmailContext,
  type ValuationEmailContext,
} from "../../lib/emails";
import { extractShippingAddress } from "../../lib/stripe-shipping";
import { SPEEDS, estimateDates, estimateText, formatEstimateDay, normaliseSpeed, type Delivery } from "../../lib/canvas-order";

export const prerender = false;

/**
 * Stripe webhook endpoint for /api/stripe-webhook.
 *
 * Verifies the signature against STRIPE_WEBHOOK_SECRET, then routes
 * events. Today we handle only checkout.session.completed: marks the
 * existing pending order as paid (or inserts a new row if the
 * pending insert from /api/checkout failed) and fires the two
 * confirmation emails via Resend.
 */
export const POST: APIRoute = async ({ request }) => {
  const stripeKey = import.meta.env.STRIPE_SECRET_KEY;
  const webhookSecret = import.meta.env.STRIPE_WEBHOOK_SECRET;
  if (!stripeKey || !webhookSecret) {
    return new Response("Webhook not configured", { status: 503 });
  }

  // Stripe signs the *raw* request bytes. request.text() can subtly
  // re-encode (e.g. normalise newlines) on some runtimes, so read as
  // an ArrayBuffer and hand Stripe a Buffer to keep the bytes verbatim.
  const rawBody = Buffer.from(await request.arrayBuffer());
  const signature = request.headers.get("stripe-signature");
  if (!signature) {
    return new Response("Missing signature", { status: 400 });
  }

  const stripe = new Stripe(stripeKey);
  let event: Stripe.Event;
  try {
    event = await stripe.webhooks.constructEventAsync(
      rawBody,
      signature,
      webhookSecret,
    );
  } catch (e: any) {
    console.error("[stripe-webhook] signature verification failed:", e?.message);
    return new Response(`Webhook signature error: ${e?.message ?? "unknown"}`, {
      status: 400,
    });
  }

  // A checkout that was opened but never paid. The pending row written when
  // the customer clicked Checkout would otherwise sit at "pending" forever.
  // Only pending rows move; a paid order is never touched.
  if (event.type === "checkout.session.expired") {
    const expired = event.data.object as Stripe.Checkout.Session;
    const supabase = createSupabaseAdminClient();
    if (supabase) {
      const { error } = await supabase
        .from("orders")
        .update({ status: "abandoned" })
        .eq("stripe_session_id", expired.id)
        .eq("status", "pending");
      if (error) console.error("[stripe-webhook] abandon update failed:", error.message);
    }
    return new Response("ok-abandoned", { status: 200 });
  }

  if (event.type !== "checkout.session.completed") {
    // Acknowledge other events without further work.
    return new Response("ignored", { status: 200 });
  }

  const session = event.data.object as Stripe.Checkout.Session;

  // FAP shares a Stripe account with other sites (e.g. matcraft). Stripe
  // fires checkout.session.completed for every session in the account,
  // so we'd otherwise email the customer + insert an orphan FAP order
  // row for every matcraft purchase. Sessions created by other sites
  // tag themselves via metadata.source — drop them here. Untagged
  // sessions (e.g. legacy FAP checkouts created before this guard) fall
  // through so we don't strand in-flight orders.
  const sessionSource = session.metadata?.source;
  const KNOWN_OTHER_SITES = new Set(["matcraft"]);
  if (sessionSource && KNOWN_OTHER_SITES.has(sessionSource)) {
    return new Response("not-our-session", { status: 200 });
  }

  // Pull the full session including line items + customer details so we
  // can populate the customer-facing email even if the customer typed a
  // different email at the Stripe page than we had on file.
  let fullSession: Stripe.Checkout.Session;
  try {
    fullSession = await stripe.checkout.sessions.retrieve(session.id, {
      expand: ["line_items", "customer_details", "shipping_details"],
    });
  } catch (e) {
    console.error("[stripe-webhook] failed to expand session:", e);
    fullSession = session;
  }

  const supabase = createSupabaseAdminClient();
  if (!supabase) {
    console.error("[stripe-webhook] Supabase admin client unavailable");
    return new Response("ok-but-not-recorded", { status: 200 });
  }

  const customerEmail = fullSession.customer_details?.email ?? null;
  const customerName = fullSession.customer_details?.name ?? null;
  const customerPhone = fullSession.customer_details?.phone ?? null;
  const shippingAddress = extractShippingAddress(fullSession);
  const deliveryMethod = (fullSession.metadata?.delivery as "self" | "local") ?? "self";
  const metaKind = fullSession.metadata?.kind;
  const kind: "shop" | "custom_payment" | "valuation" | "canvas_print" | "paper_print" =
    metaKind === "custom_payment" ? "custom_payment"
    : metaKind === "valuation" ? "valuation"
    : metaKind === "canvas_print" ? "canvas_print"
    : metaKind === "paper_print" ? "paper_print"
    : "shop";

  const paymentIntentId =
    typeof fullSession.payment_intent === "string"
      ? fullSession.payment_intent
      : fullSession.payment_intent?.id ?? null;

  // Try to update the existing pending row first.
  const { data: existing, error: lookupErr } = await supabase
    .from("orders")
    .select("id, reference, line_items, subtotal_sgd, delivery_sgd, total_sgd, status")
    .eq("stripe_session_id", fullSession.id)
    .maybeSingle();
  if (lookupErr) {
    console.error("[stripe-webhook] order lookup failed:", lookupErr.message);
  }

  let orderId: string | null = existing?.id ?? null;
  let reference: string | null = existing?.reference ?? null;
  let emailContextLines = (existing?.line_items as OrderEmailContext["lines"]) ?? [];
  let subtotalSGD = Number(existing?.subtotal_sgd ?? 0);
  let deliverySGD = Number(existing?.delivery_sgd ?? 0);
  let totalSGD = Number(existing?.total_sgd ?? 0);

  if (existing) {
    if (existing.status === "paid") {
      // Stripe retries webhooks (timeouts, 5xx, etc). The DB row is
      // already paid, which means we already sent the customer +
      // studio confirmation emails on the first delivery. Bail before
      // we trigger duplicate Resend sends.
      return new Response("ok-already-paid", { status: 200 });
    }
    const { error: updErr } = await supabase
      .from("orders")
      .update({
        status: "paid",
        paid_at: new Date().toISOString(),
        stripe_payment_intent_id: paymentIntentId,
        // Form-collected values can be more complete than what Stripe
        // captured (Stripe sometimes hands back nulls). Only overwrite
        // when we actually have a non-empty value to write.
        ...(customerEmail ? { customer_email: customerEmail } : {}),
        ...(customerName ? { customer_name: customerName } : {}),
        ...(customerPhone ? { customer_phone: customerPhone } : {}),
        ...(shippingAddress ? { shipping_address: shippingAddress } : {}),
      })
      .eq("id", existing.id);
    if (updErr) {
      // Don't send confirmation emails if we couldn't even mark the
      // order paid — return 5xx so Stripe retries the webhook. The
      // already-paid guard above will short-circuit duplicate sends
      // once the update eventually succeeds.
      console.error("[stripe-webhook] order update failed:", updErr.message);
      return new Response(
        JSON.stringify({ error: "db update failed", detail: updErr.message }),
        { status: 500, headers: { "content-type": "application/json" } },
      );
    }
  } else {
    // No pending row. Before treating this as a FAP order, make sure the
    // session came from a FAP checkout: every one of ours returns to
    // /checkout/success. Other sites on the shared Stripe account don't
    // always tag metadata.source (artframing.com.sg returns to /order), and
    // recording them here sent their customers an empty FAP confirmation
    // (FAP-2026-0057 was an Art Framing order).
    let successPath = "";
    try {
      successPath = new URL(
        (fullSession.success_url ?? "").replace("{CHECKOUT_SESSION_ID}", ""),
      ).pathname;
    } catch {
      successPath = "";
    }
    if (successPath !== "/checkout/success") {
      return new Response("not-our-session", { status: 200 });
    }

    // Pending row was never written (e.g. checkout endpoint had a
    // Supabase blip). Reconstruct what we can from the Stripe session.
    const fallbackTotal = (fullSession.amount_total ?? 0) / 100;
    // The delivery charge is its own Stripe line ("... delivery" or "... courier").
    const isDeliveryLine = (d?: string | null) => /delivery|courier/i.test(d ?? "");
    const fallbackDelivery = (fullSession.line_items?.data ?? [])
      .filter((li) => isDeliveryLine(li.description))
      .reduce((a, li) => a + (li.amount_total ?? 0) / 100, 0);
    const fallbackSubtotal = Math.max(0, fallbackTotal - fallbackDelivery);
    const fallbackLines: OrderEmailContext["lines"] = (fullSession.line_items?.data ?? [])
      .filter((li) => !isDeliveryLine(li.description))
      .map((li) => ({
        artworkTitle: li.description ?? "Print",
        description: "",
        quantity: li.quantity ?? 1,
        unitPriceSGD: ((li.amount_total ?? 0) / 100) / Math.max(1, li.quantity ?? 1),
      }));

    const { data: inserted, error: insErr } = await supabase
      .from("orders")
      .insert({
        stripe_session_id: fullSession.id,
        stripe_payment_intent_id: paymentIntentId,
        status: "paid",
        kind,
        paid_at: new Date().toISOString(),
        customer_email: customerEmail,
        customer_name: customerName,
        customer_phone: customerPhone,
        delivery_method: deliveryMethod,
        shipping_address: shippingAddress,
        subtotal_sgd: fallbackSubtotal,
        delivery_sgd: fallbackDelivery,
        total_sgd: fallbackTotal,
        line_items: fallbackLines,
      })
      .select("id, reference")
      .single();
    if (insErr) {
      console.error("[stripe-webhook] fallback insert failed:", insErr.message);
    } else if (inserted) {
      orderId = inserted.id;
      reference = inserted.reference;
      emailContextLines = fallbackLines;
      subtotalSGD = fallbackSubtotal;
      deliverySGD = fallbackDelivery;
      totalSGD = fallbackTotal;
    }
  }

  if (!reference) {
    // Couldn't establish an order — bail without sending email so we
    // don't promise the customer an order we can't track.
    return new Response("ok-without-record", { status: 200 });
  }

  // Valuation submissions get their own email pair: photos go to a
  // private bucket and ride into the studio email as 7-day signed URLs.
  if (kind === "valuation") {
    const valuationLine = (existing?.line_items as any[] | undefined)?.[0] as
      | {
          uploadPaths?: { path: string; name: string }[];
          quantity?: number;
          unitPriceSGD?: number;
          additionalDetails?: string;
        }
      | undefined;
    const uploadPaths = valuationLine?.uploadPaths ?? [];
    const quantity = valuationLine?.quantity ?? 1;
    const additionalDetails = valuationLine?.additionalDetails ?? "";

    const signedPhotoUrls: { name: string; url: string }[] = [];
    for (const p of uploadPaths) {
      const { data: signed, error: signErr } = await supabase.storage
        .from("valuation-uploads")
        .createSignedUrl(p.path, 60 * 60 * 24 * 7);
      if (signErr) {
        console.error("[stripe-webhook] sign failed for", p.path, signErr.message);
        continue;
      }
      if (signed?.signedUrl) {
        signedPhotoUrls.push({ name: p.name, url: signed.signedUrl });
      }
    }

    const valuationCtx: ValuationEmailContext = {
      reference,
      customerEmail,
      customerName,
      customerPhone,
      quantity,
      totalSGD,
      additionalDetails,
      signedPhotoUrls,
    };

    await Promise.all([
      sendValuationCustomerConfirmation(valuationCtx),
      sendValuationStudioNotification(valuationCtx),
    ]);
    return new Response("ok", { status: 200 });
  }

  const ctx: OrderEmailContext = {
    reference,
    customerEmail,
    customerName,
    deliveryMethod,
    shippingAddress: shippingAddress
      ? {
          line1: shippingAddress.line1,
          line2: shippingAddress.line2,
          city: shippingAddress.city,
          state: shippingAddress.state,
          postal_code: shippingAddress.postal_code,
          country: shippingAddress.country,
        }
      : null,
    subtotalSGD,
    deliverySGD,
    totalSGD,
    lines: emailContextLines,
    deliveryName: (fullSession.metadata?.delivery_name as string | undefined) ?? null,
  };

  // Uploaded-image canvas orders: give the studio a download link to the file.
  let studioCtx: OrderEmailContext = ctx;
  if (kind === "canvas_print" || kind === "paper_print") {
    const files: NonNullable<OrderEmailContext["files"]> = [];
    let customerNotes: string | null = null;
    for (const li of (existing?.line_items as any[] | undefined) ?? []) {
      if (li?.notes) customerNotes = String(li.notes);
      const up = li?.upload as { filePath?: string; fileName?: string; pxW?: number; pxH?: number; bytes?: number } | undefined;
      if (!up?.filePath) continue;
      const { data: signed, error: signErr } = await supabase.storage
        .from("print-uploads")
        .createSignedUrl(up.filePath, 60 * 60 * 24 * 7, { download: up.fileName || true });
      if (signErr || !signed?.signedUrl) {
        console.error("[stripe-webhook] sign failed for", up.filePath, signErr?.message);
        continue;
      }
      const mb = up.bytes ? `${(up.bytes / 1024 / 1024).toFixed(1)} MB` : null;
      files.push({
        name: up.fileName || "Print file",
        url: signed.signedUrl,
        detail: [up.pxW && up.pxH ? `${up.pxW} × ${up.pxH} px` : null, mb].filter(Boolean).join(" · "),
      });
    }
    studioCtx = { ...ctx, files, customerNotes, customerPhone };
  }
  if (kind === "canvas_print" || kind === "paper_print") {
    // Dates as the order page showed them, counted from when checkout began.
    const md = fullSession.metadata ?? {};
    const speed = normaliseSpeed(md.speed);
    const proof = md.proof === "yes";
    const delivery = String(md.delivery_option || (md.delivery === "self" ? "self" : "scheduled")) as Delivery;
    const placed = new Date((fullSession.created ?? Math.floor(Date.now() / 1000)) * 1000);
    const est = estimateDates(placed, speed, delivery, proof);
    const extra = {
      estimate: estimateText(placed, speed, delivery, proof),
      express: speed === "standard" ? null : { label: SPEEDS[speed].label, dueBy: formatEstimateDay(est.readyTo) },
      proof,
    };
    Object.assign(ctx, extra);
    studioCtx = { ...studioCtx, ...extra };
  }

  // Fire and forget the emails (errors logged but don't fail the webhook).
  await Promise.all([
    sendCustomerOrderConfirmation(ctx),
    sendStudioOrderNotification(studioCtx),
  ]);

  return new Response("ok", { status: 200 });
};
