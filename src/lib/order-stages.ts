/**
 * Production stages for paid orders, and the customer emails that go with them.
 *
 * Payment status (orders.status) is Stripe's: pending, paid, failed, abandoned,
 * cancelled. The stage (orders.stage) is the studio's: where a paid order is in
 * production. They are separate because the Stripe webhook treats any status
 * other than "paid" as unpaid.
 *
 * Each stage change is appended to orders.stage_history, so the admin order
 * page can show a timeline (who, when, and whether the customer was emailed).
 */

export const STAGES = [
  "new",
  "proof_sent",
  "proof_approved",
  "on_hold",
  "in_production",
  "ready",
  "dispatched",
  "delivery_booked",
  "completed",
  "cancelled",
] as const;
export type Stage = (typeof STAGES)[number];

export const STAGE_LABEL: Record<Stage, string> = {
  new: "New",
  proof_sent: "Proof sent",
  proof_approved: "Proof approved",
  on_hold: "On hold",
  in_production: "In production",
  ready: "Ready for collection",
  dispatched: "Dispatched",
  delivery_booked: "Delivery booked",
  completed: "Completed",
  cancelled: "Cancelled",
};

/** What each stage means, for staff choosing one. */
export const STAGE_HINT: Record<Stage, string> = {
  new: "Paid, not started yet.",
  proof_sent: "We've sent the customer a proof and are waiting for their reply.",
  proof_approved: "The customer approved the proof; ready to print.",
  on_hold: "Something needs the customer (file, size, details). Say what in the message.",
  in_production: "Printing, stretching or framing.",
  ready: "Finished and waiting at the studio.",
  dispatched: "Handed to the courier.",
  delivery_booked: "Scheduled delivery: a date is agreed with the customer.",
  completed: "Collected or delivered.",
  cancelled: "Not going ahead (refund handled in Stripe).",
};

/** Stages where the "Email the customer" box starts ticked. */
export const EMAIL_BY_DEFAULT: ReadonlySet<Stage> = new Set(["on_hold", "ready", "dispatched", "delivery_booked"]);

export function isStage(v: unknown): v is Stage {
  return typeof v === "string" && (STAGES as readonly string[]).includes(v);
}

export interface StageHistoryEntry {
  stage: Stage;
  at: string;
  by: string | null;
  note?: string | null;
  tracking?: string | null;
  /** Agreed delivery date, YYYY-MM-DD (delivery_booked). */
  date?: string | null;
  emailed: boolean;
  emailError?: string | null;
}

export function parseHistory(v: unknown): StageHistoryEntry[] {
  return Array.isArray(v) ? (v.filter((e) => e && isStage((e as StageHistoryEntry).stage)) as StageHistoryEntry[]) : [];
}

/** Stage filters shown on the orders list, in workflow order. */
export const STAGE_FILTERS: Stage[] = ["new", "proof_sent", "on_hold", "in_production", "ready", "dispatched", "delivery_booked", "completed"];

/* ---------------------------------------------------------------------------
 * Customer emails
 * ------------------------------------------------------------------------- */

export interface StageEmailInput {
  stage: Stage;
  reference: string;
  customerName: string | null;
  /** Free text from the studio, shown in its own box. Required for on_hold. */
  note?: string | null;
  tracking?: string | null;
  /** YYYY-MM-DD */
  deliveryDate?: string | null;
  studioAddress: string;
  studioHours: string;
  whatsapp: string;
  reviewUrl: string;
}

export interface StageEmailContent {
  subject: string;
  heading: string;
  /** Plain-text paragraphs; the email template escapes them. */
  paragraphs: string[];
  /** Label/value rows shown under the message. */
  details: [string, string][];
  /** Optional button. */
  cta?: { label: string; href: string };
}

/** "Friday 8 January" from YYYY-MM-DD, without time-zone drift. */
export function formatDeliveryDate(ymd: string): string {
  const [y, m, d] = ymd.split("-").map(Number);
  if (!y || !m || !d) return ymd;
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-SG", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" }).replace(",", "");
}

/**
 * The customer email for a stage, or null when a stage has no customer email
 * (new, proof_approved). Pure: no sending, no HTML.
 */
export function stageEmailContent(i: StageEmailInput): StageEmailContent | null {
  const first = i.customerName?.trim().split(/\s+/)[0];
  const hi = first ? `Hi ${first},` : "Hello,";
  const ref: [string, string] = ["Order reference", i.reference];
  const help = `Questions? Reply to this email or WhatsApp us at ${i.whatsapp}.`;
  switch (i.stage) {
    case "proof_sent":
      return {
        subject: `Your proof is ready to check · ${i.reference}`,
        heading: "Your proof is ready to check.",
        paragraphs: [hi, "We've sent you a digital proof of your order. Please take a look and reply to approve it or tell us what to change. We start printing once you approve.", help],
        details: [ref],
      };
    case "on_hold":
      return {
        subject: `Action needed on your order · ${i.reference}`,
        heading: "We need a quick word about your order.",
        paragraphs: [hi, "We've paused your order until we hear from you. Here's what we need:", help],
        details: [ref],
      };
    case "in_production":
      return {
        subject: `Your order is in production · ${i.reference}`,
        heading: "Your order is in production.",
        paragraphs: [hi, "Good news: your order is now being printed and finished in our studio. We'll let you know as soon as it's ready.", help],
        details: [ref],
      };
    case "ready":
      return {
        subject: `Your order is ready to collect · ${i.reference}`,
        heading: "Your order is ready to collect.",
        paragraphs: [hi, "Your order is finished and waiting for you at our studio. Just mention your order reference when you arrive.", help],
        details: [ref, ["Studio", i.studioAddress], ["Opening hours", i.studioHours]],
      };
    case "dispatched":
      return {
        subject: `Your order is on its way · ${i.reference}`,
        heading: "Your order is on its way.",
        paragraphs: [hi, "We've handed your order to our courier, carefully packed. It usually arrives within 2 working days.", help],
        details: [ref, ...(i.tracking ? ([["Tracking", i.tracking]] as [string, string][]) : [])],
      };
    case "delivery_booked":
      return {
        subject: `Your delivery is booked · ${i.reference}`,
        heading: "Your delivery is booked.",
        paragraphs: [
          hi,
          i.deliveryDate
            ? `Your order is ready and we'll deliver it on ${formatDeliveryDate(i.deliveryDate)}. If that no longer works for you, just let us know.`
            : "Your order is ready and your delivery is booked. If the date no longer works for you, just let us know.",
          help,
        ],
        details: [ref, ...(i.deliveryDate ? ([["Delivery date", formatDeliveryDate(i.deliveryDate)]] as [string, string][]) : [])],
      };
    case "completed":
      return {
        subject: `Thank you for your order · ${i.reference}`,
        heading: "Thank you.",
        paragraphs: [hi, "We hope you love how it turned out. If you have a moment, a short Google review helps other people find us, and we read every one.", help],
        details: [ref],
        cta: { label: "Leave a review", href: i.reviewUrl },
      };
    case "cancelled":
      return {
        subject: `Your order has been cancelled · ${i.reference}`,
        heading: "Your order has been cancelled.",
        paragraphs: [hi, "We've cancelled your order. If a refund is due, it goes back to your original payment method; banks usually take 5 to 10 working days to show it.", help],
        details: [ref],
      };
    default:
      return null;
  }
}

export function hasCustomerEmail(stage: Stage): boolean {
  return stage !== "new" && stage !== "proof_approved";
}
