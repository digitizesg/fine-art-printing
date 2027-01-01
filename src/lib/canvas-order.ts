/**
 * Upload-and-order flow for canvas prints (/canvas-printing/order).
 *
 * Shared by the browser (size suggestions, live price) and the checkout
 * API (which recomputes everything from the catalogue, never trusting
 * the browser's price). Pricing itself is quoteCanvasPrint, so this
 * flow always matches the canvas quote calculator.
 */
import {
  STRETCHING_OPTIONS,
  quoteCanvasPrint,
  type CanvasSubstrate,
  type FloatFrameColour,
} from "../data/pricing/canvas";

export const PRINT_UPLOADS_BUCKET = "print-uploads";
/** Largest file the browser will send. The bucket's own limit is set in SQL. */
export const MAX_UPLOAD_BYTES = 200 * 1024 * 1024;
export const ALLOWED_UPLOAD_TYPES = ["image/jpeg", "image/png"] as const;
export const MAX_QUANTITY = 10;

const CM_PER_INCH = 2.54;

/* ---------------------------------------------------------------------------
 * Resolution
 * ------------------------------------------------------------------------- */

export type PpiLevel = "great" | "good" | "borderline" | "poor";

/** Same bands as the Image Resolution Checker tool. */
export function ppiBand(ppi: number): { level: PpiLevel; label: string } {
  if (ppi >= 300) return { level: "great", label: "Excellent" };
  if (ppi >= 150) return { level: "good", label: "Good" };
  if (ppi >= 100) return { level: "borderline", label: "Acceptable" };
  return { level: "poor", label: "Low resolution" };
}

/** Pixels per inch when an image of pxW × pxH is printed at widthCm × heightCm. */
export function ppiAt(pxW: number, pxH: number, widthCm: number, heightCm: number): number {
  if (!(widthCm > 0) || !(heightCm > 0)) return 0;
  return Math.min(pxW / (widthCm / CM_PER_INCH), pxH / (heightCm / CM_PER_INCH));
}

/** Lowest PPI we will take an order at. Below this we ask them to WhatsApp us. */
export const MIN_ORDER_PPI = 100;
/** At or above this the print looks sharp at normal viewing distance. Canvas texture hides a lot. */
export const GOOD_PPI = 150;
/** At or above this the print is crisp even up close. */
export const SHARPEST_PPI = 300;
/** Long edge the page opens on, when the image allows it. */
export const DEFAULT_LONG_EDGE_CM = 60;

const round1 = (n: number) => Math.round(n * 10) / 10;

/** Most wrap (cm per side) we accept as already built into a customer's file. */
export const MAX_FILE_WRAP_CM = 10;

/**
 * PPI of the front when the file already includes `wrapCm` of wrap on every
 * side: the whole file covers (front + 2 × wrap). With wrapCm 0 this is ppiAt.
 */
export function ppiForFront(pxW: number, pxH: number, widthCm: number, heightCm: number, wrapCm = 0): number {
  return ppiAt(pxW, pxH, widthCm + 2 * wrapCm, heightCm + 2 * wrapCm);
}

/**
 * The other side of the front, given one side, so the whole file keeps its
 * shape. With a wrap already in the file, the file is front + 2 × wrap.
 */
export function otherSideCm(pxW: number, pxH: number, sideCm: number, sideIsWidth: boolean, wrapCm = 0): number {
  const ratio = sideIsWidth ? pxH / pxW : pxW / pxH;
  return round1((sideCm + 2 * wrapCm) * ratio - 2 * wrapCm);
}

/** Front size (cm, whole file's shape kept) for a given long edge. */
export function sizeForLongEdge(pxW: number, pxH: number, longCm: number, wrapCm = 0): { widthCm: number; heightCm: number } {
  if (pxW >= pxH) return { widthCm: round1(longCm), heightCm: otherSideCm(pxW, pxH, longCm, true, wrapCm) };
  return { widthCm: otherSideCm(pxW, pxH, longCm, false, wrapCm), heightCm: round1(longCm) };
}

/** Does this front size match the file's shape (within 2%)? */
export function matchesFileShape(pxW: number, pxH: number, widthCm: number, heightCm: number, wrapCm = 0): boolean {
  const want = pxW / pxH;
  return Math.abs((widthCm + 2 * wrapCm) / (heightCm + 2 * wrapCm) - want) / want <= 0.02;
}

/** Longest edge (cm) the image can print at for a target PPI. */
export function maxLongEdgeCm(pxW: number, pxH: number, ppi: number): number {
  return (Math.max(pxW, pxH) / ppi) * CM_PER_INCH;
}

const STANDARD_LONG_EDGES_CM = [30, 40, 50, 60, 75, 90, 100, 120, 150, 180, 200];

export interface SizeSuggestion {
  widthCm: number;
  heightCm: number;
  ppi: number;
  level: PpiLevel;
  /** "sharpest": largest size at SHARPEST_PPI or better.
   *  "largest": largest size at GOOD_PPI or better (the ceiling before it softens). */
  tag: "sharpest" | "largest" | null;
}

/**
 * A short list of sizes at the image's own shape, from small to the
 * largest that still prints at MIN_ORDER_PPI. Two are tagged: the
 * largest that is still crisp up close, and the largest that still
 * looks sharp at a normal distance.
 * `maxShortCm` is the widest the canvas roll can print (after any wrap
 * allowance is taken off), so nothing we suggest is unprintable.
 */
export function suggestSizes(pxW: number, pxH: number, maxShortCm: number, maxLongCm: number, wrapCm = 0): SizeSuggestion[] {
  const out: SizeSuggestion[] = [];
  for (const long of STANDARD_LONG_EDGES_CM) {
    const s = sizeForLongEdge(pxW, pxH, long, wrapCm);
    if (!(Math.min(s.widthCm, s.heightCm) >= 10)) continue;
    if (Math.min(s.widthCm, s.heightCm) > maxShortCm || Math.max(s.widthCm, s.heightCm) > maxLongCm) continue;
    const ppi = ppiForFront(pxW, pxH, s.widthCm, s.heightCm, wrapCm);
    if (ppi < MIN_ORDER_PPI) continue;
    out.push({ ...s, ppi, level: ppiBand(ppi).level, tag: null });
  }
  const largest = [...out].reverse().find((s) => s.ppi >= GOOD_PPI);
  const sharpest = [...out].reverse().find((s) => s.ppi >= SHARPEST_PPI);
  if (largest) largest.tag = "largest";
  // When they're the same size, "Sharpest" is the more useful thing to say.
  if (sharpest) sharpest.tag = "sharpest";
  return out;
}

/**
 * The size the page opens on (and calls "Recommended"), up to a 60 cm long edge:
 * the largest at the ideal 300+ PPI, if that is still a worthwhile size (40 cm
 * or more on the long edge); otherwise the largest at Good quality (150+ PPI);
 * otherwise the largest the image allows.
 */
export const IDEAL_PPI = 300;
const MIN_IDEAL_LONG_EDGE_CM = 40;
export function defaultSize(list: SizeSuggestion[]): SizeSuggestion | undefined {
  const upTo = list.filter((s) => Math.max(s.widthCm, s.heightCm) <= DEFAULT_LONG_EDGE_CM);
  const ideal = upTo.filter((s) => s.ppi >= IDEAL_PPI);
  const bestIdeal = ideal[ideal.length - 1];
  if (bestIdeal && Math.max(bestIdeal.widthCm, bestIdeal.heightCm) >= MIN_IDEAL_LONG_EDGE_CM) return bestIdeal;
  const good = upTo.filter((s) => s.ppi >= GOOD_PPI);
  return good[good.length - 1] ?? upTo[upTo.length - 1] ?? list[0];
}

/* ---------------------------------------------------------------------------
 * Order configuration + price
 * ------------------------------------------------------------------------- */

export type Finishing = "rolled" | "1in" | "1.5in" | "float";
/** "colour": plain sides in any colour (edgeColour). "white"/"black" are kept for older orders. */
export type WrapStyle = "mirror" | "image" | "colour" | "white" | "black";

/** A #rrggbb colour, or null if it isn't one. */
export function cleanHexColour(v: unknown): string | null {
  return typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v.trim()) ? v.trim().toLowerCase() : null;
}
/** "local" is the old single delivery option; it's treated as "scheduled". */
export type Delivery = "self" | "courier" | "scheduled" | "local";

/* Delivery rates, the same as artframing.com.sg/rates: charged once per order, by the largest piece. */
export const DELIVERY_COURIER_SGD = 20;
export const DELIVERY_SCHEDULED_SGD = 50;
export const DELIVERY_OVERSIZED_SGD = 90;
/** Courier: finished piece's longest side up to this. */
export const COURIER_MAX_LONG_CM = 75;
/** Rolled prints go in a tube, so only the width across the roll matters. */
export const COURIER_MAX_ROLL_CM = 110;
/** Scheduled delivery, regular: up to 230 × 120 cm; bigger is oversized. */
export const SCHEDULED_MAX_LONG_CM = 230;
export const SCHEDULED_MAX_SHORT_CM = 120;
/** What a float frame adds to each dimension (frame plus shadow gap, both sides). */
export const FLOAT_FRAME_EXTRA_CM = 4;

export const DELIVERY_LABEL: Record<Exclude<Delivery, "local">, string> = {
  self: "Self-collect",
  courier: "Standard courier",
  scheduled: "Scheduled delivery",
};

export interface DeliveryQuote {
  /** Finished size that decides the tier. */
  longCm: number;
  shortCm: number;
  /** Courier price, or null when the piece is too big to courier. */
  courierSGD: number | null;
  scheduledSGD: number;
  oversized: boolean;
}

export function deliveryQuote(
  cfg: Pick<CanvasOrderConfig, "widthCm" | "heightCm" | "finishing" | "rollFor" | "rollCustomCm" | "fileWrapCm">,
): DeliveryQuote {
  // A rolled print with extra canvas for stretching later is that much bigger in the tube.
  const extra = cfg.finishing === "float" ? FLOAT_FRAME_EXTRA_CM : rollWrapCm(cfg);
  const longCm = Math.max(cfg.widthCm, cfg.heightCm) + extra;
  const shortCm = Math.min(cfg.widthCm, cfg.heightCm) + extra;
  const courierOk = cfg.finishing === "rolled" ? shortCm <= COURIER_MAX_ROLL_CM : longCm <= COURIER_MAX_LONG_CM;
  const oversized = longCm > SCHEDULED_MAX_LONG_CM || shortCm > SCHEDULED_MAX_SHORT_CM;
  return {
    longCm,
    shortCm,
    courierSGD: courierOk ? DELIVERY_COURIER_SGD : null,
    scheduledSGD: oversized ? DELIVERY_OVERSIZED_SGD : DELIVERY_SCHEDULED_SGD,
    oversized,
  };
}

/** Normalise an incoming delivery choice ("local" was the old name for scheduled). */
export function normaliseDelivery(v: unknown): Exclude<Delivery, "local"> {
  return v === "courier" ? "courier" : v === "scheduled" || v === "local" ? "scheduled" : "self";
}

export const FINISHING_LABEL: Record<Finishing, string> = {
  rolled: "Rolled (no stretching)",
  "1in": 'Stretched, standard 1"',
  "1.5in": 'Stretched, deep 1.5"',
  float: "Float frame",
};

export const WRAP_LABEL: Record<WrapStyle, string> = {
  mirror: "Mirror wrap",
  image: "Image wrap",
  colour: "Colour edges",
  white: "White edges",
  black: "Black edges",
};

export interface CanvasOrderConfig {
  widthCm: number;
  heightCm: number;
  finishing: Finishing;
  wrap: WrapStyle;
  quantity: number;
  delivery: Delivery;
  /** Wrap (cm per side) already built into the customer's file; 0 = we add the sides. */
  fileWrapCm?: number;
  /** Side colour for wrap "colour", as #rrggbb. */
  edgeColour?: string | null;
  /** Rolled only: extra canvas so it can be stretched later on these bars (same allowance as our stretching). */
  rollFor?: RollFor | null;
  /** Rolled with rollFor "custom": extra canvas in cm on each side. */
  rollCustomCm?: number | null;
}

export type RollFor = "1in" | "1.5in" | "custom";
/** Custom extra canvas on a rolled print: cm on each side. */
export const ROLL_CUSTOM_MIN_CM = 1;
export const ROLL_CUSTOM_MAX_CM = 15;
export const ROLL_CUSTOM_DEFAULT_CM = 5;

/** What we print: the size chosen, plus any extra canvas on a rolled print for stretching later. */
export function printedSizeCm(cfg: Pick<CanvasOrderConfig, "widthCm" | "heightCm" | "finishing" | "rollFor" | "rollCustomCm" | "fileWrapCm">) {
  const add = rollWrapCm(cfg);
  return { widthCm: cfg.widthCm + add, heightCm: cfg.heightCm + add };
}

/** Extra canvas (cm on width and height) for a rolled print to be stretched later. */
export function rollWrapCm(cfg: Pick<CanvasOrderConfig, "finishing" | "rollFor" | "rollCustomCm" | "fileWrapCm">): number {
  if (cfg.finishing !== "rolled" || !cfg.rollFor || cfg.fileWrapCm) return 0;
  if (cfg.rollFor === "custom") {
    const side = Math.min(ROLL_CUSTOM_MAX_CM, Math.max(ROLL_CUSTOM_MIN_CM, Number(cfg.rollCustomCm) || ROLL_CUSTOM_DEFAULT_CM));
    return Math.round(side * 20) / 10; // both sides, to 0.1 cm
  }
  return STRETCHING_OPTIONS.find((o) => o.id === cfg.rollFor)?.addCm ?? 0;
}

export type CanvasOrderPrice =
  | {
      ok: true;
      /** One print, finishing included, before delivery (whole dollars, $30 min applied). */
      unitSGD: number;
      subtotalSGD: number;
      deliverySGD: number;
      totalSGD: number;
      lines: { label: string; amount: number }[];
    }
  | { ok: false; message: string };

export function priceCanvasOrder(
  cfg: CanvasOrderConfig,
  canvas: CanvasSubstrate,
  frame: FloatFrameColour | null,
): CanvasOrderPrice {
  if (cfg.finishing === "float" && !frame) return { ok: false, message: "Pick a float frame colour." };
  const q = quoteCanvasPrint({
    canvas,
    widthCm: cfg.widthCm,
    heightCm: cfg.heightCm,
    stretching: cfg.finishing === "1in" || cfg.finishing === "1.5in" ? cfg.finishing : "none",
    floatFrame: cfg.finishing === "float" ? frame : null,
    delivery: "self",
    rollWrapCm: rollWrapCm(cfg),
  });
  if (!q.ok) return { ok: false, message: q.message };
  const quantity = Math.max(1, Math.min(MAX_QUANTITY, Math.floor(cfg.quantity)));
  const subtotalSGD = q.grandTotal * quantity;
  const dq = deliveryQuote(cfg);
  const delivery = normaliseDelivery(cfg.delivery);
  if (delivery === "courier" && dq.courierSGD == null) {
    return { ok: false, message: "This piece is too large to courier. Please pick scheduled delivery or collection." };
  }
  const deliverySGD = delivery === "courier" ? dq.courierSGD! : delivery === "scheduled" ? dq.scheduledSGD : 0;
  return {
    ok: true,
    unitSGD: q.grandTotal,
    subtotalSGD,
    deliverySGD,
    totalSGD: subtotalSGD + deliverySGD,
    lines: q.lines,
  };
}

/** One-line description for Stripe, emails and the admin order page. */
export function describeCanvasOrder(
  cfg: CanvasOrderConfig,
  canvasName: string,
  frameLabel: string | null,
  ppi: number,
  frameSlug: string | null = null,
): string {
  const parts = [
    `${fmtCm(cfg.widthCm)} × ${fmtCm(cfg.heightCm)} cm`,
    canvasName,
    cfg.finishing === "float" && frameLabel ? `Float frame (${frameLabel})` : FINISHING_LABEL[cfg.finishing],
  ];
  const outer = cfg.finishing === "float" ? floatOuterCm(cfg.widthCm, cfg.heightCm, frameSlug) : null;
  if (outer) parts.push(`${fmtCm(outer.widthCm)} × ${fmtCm(outer.heightCm)} cm framed`);
  if (cfg.fileWrapCm && cfg.fileWrapCm > 0) parts.push(`Wrap already in file (${fmtCm(cfg.fileWrapCm)} cm per side), print as supplied`);
  else if (cfg.finishing !== "rolled" || cfg.rollFor) {
    if (cfg.finishing === "rolled") {
      const all = printedSizeCm(cfg);
      parts.push(
        cfg.rollFor === "custom"
          ? `Extra canvas ${fmtCm(rollWrapCm(cfg) / 2)} cm each side, custom (${fmtCm(all.widthCm)} × ${fmtCm(all.heightCm)} cm printed)`
          : `Extra canvas for stretching on ${cfg.rollFor === "1.5in" ? '1.5"' : '1"'} bars (+${fmtCm(rollWrapCm(cfg) / 2)} cm each side, ${fmtCm(all.widthCm)} × ${fmtCm(all.heightCm)} cm printed)`,
      );
    }
    parts.push(cfg.wrap === "colour" && cfg.edgeColour ? `Colour edges (${cfg.edgeColour.toUpperCase()})` : cfg.finishing === "rolled" && cfg.wrap === "white" ? "Plain white border" : WRAP_LABEL[cfg.wrap]);
  }
  parts.push(`${Math.round(ppi)} PPI`);
  return parts.join(" · ");
}

const fmtCm = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));

/* ---------------------------------------------------------------------------
 * Several images in one order, production speed, proofs
 * ------------------------------------------------------------------------- */

/** Most images in one order. */
export const MAX_CART_ITEMS = 10;

export type Speed = "standard" | "2day" | "nextday";

/**
 * Production speed, the same tiers as artframing.com.sg: a surcharge on the
 * prints (not delivery). Express can't go by courier.
 */
export const SPEEDS: Record<Speed, { label: string; note: string; pct: number }> = {
  standard: { label: "Standard", note: "Ready to collect or send out in 3 to 5 working days.", pct: 0 },
  "2day": { label: "Express, within 2 working days", note: "Ready to collect or send out within 2 working days.", pct: 30 },
  nextday: { label: "Express, next working day", note: "Ready the next working day when you order by 6 pm.", pct: 60 },
};

export function normaliseSpeed(v: unknown): Speed {
  return v === "2day" || v === "nextday" ? v : "standard";
}

export interface CartLine {
  cfg: CanvasOrderConfig;
  canvas: CanvasSubstrate;
  frame: FloatFrameColour | null;
}

/** Delivery for a whole order: decided by its largest piece. */
export function cartDeliveryQuote(cfgs: Pick<CanvasOrderConfig, "widthCm" | "heightCm" | "finishing">[]): DeliveryQuote {
  const qs = cfgs.map((c) => deliveryQuote(c));
  if (!qs.length) return { longCm: 0, shortCm: 0, courierSGD: DELIVERY_COURIER_SGD, scheduledSGD: DELIVERY_SCHEDULED_SGD, oversized: false };
  const oversized = qs.some((q) => q.oversized);
  return {
    longCm: Math.max(...qs.map((q) => q.longCm)),
    shortCm: Math.max(...qs.map((q) => q.shortCm)),
    courierSGD: qs.every((q) => q.courierSGD != null) ? DELIVERY_COURIER_SGD : null,
    scheduledSGD: oversized ? DELIVERY_OVERSIZED_SGD : DELIVERY_SCHEDULED_SGD,
    oversized,
  };
}

export type CanvasCartPrice =
  | {
      ok: true;
      /** Each image's price (its quantity included), in order. */
      lineSGD: number[];
      itemsSGD: number;
      expressSGD: number;
      deliverySGD: number;
      totalSGD: number;
      delivery: DeliveryQuote;
    }
  | { ok: false; message: string; index?: number };

/** Price a whole order: every image, express, and one delivery charge. */
export function priceCanvasCart(lines: CartLine[], delivery: Delivery, speed: Speed): CanvasCartPrice {
  if (!lines.length) return { ok: false, message: "Add an image to your order." };
  if (lines.length > MAX_CART_ITEMS) return { ok: false, message: `Up to ${MAX_CART_ITEMS} images per order, please.` };
  const lineSGD: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!;
    const p = priceCanvasOrder({ ...l.cfg, delivery: "self" }, l.canvas, l.frame);
    if (!p.ok) return { ok: false, message: p.message, index: i };
    lineSGD.push(p.subtotalSGD);
  }
  const itemsSGD = lineSGD.reduce((a, b) => a + b, 0);
  const expressSGD = Math.ceil((itemsSGD * SPEEDS[speed].pct) / 100);
  const dq = cartDeliveryQuote(lines.map((l) => l.cfg));
  const d = normaliseDelivery(delivery);
  if (d === "courier" && speed !== "standard") return { ok: false, message: "Express orders can't go by courier. Please pick scheduled delivery or collection." };
  if (d === "courier" && dq.courierSGD == null) return { ok: false, message: "Your order is too large to courier. Please pick scheduled delivery or collection." };
  const deliverySGD = d === "courier" ? dq.courierSGD! : d === "scheduled" ? dq.scheduledSGD : 0;
  return { ok: true, lineSGD, itemsSGD, expressSGD, deliverySGD, totalSGD: itemsSGD + expressSGD + deliverySGD, delivery: dq };
}

/** The largest size at or above a PPI, for the "print smaller" suggestion. */
export function largestSizeAt(list: SizeSuggestion[], ppi: number): SizeSuggestion | undefined {
  return [...list].reverse().find((s) => s.ppi >= ppi);
}

/* ---------------------------------------------------------------------------
 * Estimated dates (shown as estimates, never promises)
 *
 * The studio's rules (Jan 2027): Monday to Saturday are working days (Saturday
 * is a half day but counts); the studio is closed on Singapore public holidays
 * (SG_PUBLIC_HOLIDAYS below). Orders after the
 * day's cut-off (6 pm weekdays, 1 pm Saturdays, when the workshop stops; the showroom stays open to 5 pm) or on
 * a Sunday start the next working day. Production: standard 3 to 5 working
 * days, express within 2, next day 1. A proof adds up to 1 day; courier
 * delivery up to 2 more after it's ready.
 * ------------------------------------------------------------------------- */

const SG_OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY = 24 * 60 * 60 * 1000;
const PRODUCTION_DAYS: Record<Speed, [number, number]> = { standard: [3, 5], "2day": [1, 2], nextday: [1, 1] };
export const PROOF_EXTRA_DAYS = 1;
export const COURIER_EXTRA_DAYS = 2;

/** A Singapore calendar day, as a UTC-midnight Date (so the device's own time zone never matters). */
function sgDay(now: Date): { day: Date; hour: number } {
  const sg = new Date(now.getTime() + SG_OFFSET_MS);
  return { day: new Date(Date.UTC(sg.getUTCFullYear(), sg.getUTCMonth(), sg.getUTCDate())), hour: sg.getUTCHours() + sg.getUTCMinutes() / 60 };
}
/**
 * Singapore gazetted public holidays, including days in lieu, from MOM
 * (press release 18 June 2026). MOM publishes each year's list about six
 * months ahead: add 2028 when it's out. Dates past the list count as normal.
 */
export const SG_PUBLIC_HOLIDAYS = new Set([
  "2027-01-01", // New Year's Day
  "2027-02-06", // Chinese New Year
  "2027-02-07", // Chinese New Year (Sunday)
  "2027-02-08", // Chinese New Year, in lieu
  "2027-03-10", // Hari Raya Puasa
  "2027-03-26", // Good Friday
  "2027-05-01", // Labour Day
  "2027-05-17", // Hari Raya Haji
  "2027-05-20", // Vesak Day
  "2027-08-09", // National Day
  "2027-10-28", // Deepavali
  "2027-12-25", // Christmas Day
]);
const isWorkingDay = (d: Date) => d.getUTCDay() !== 0 && !SG_PUBLIC_HOLIDAYS.has(d.toISOString().slice(0, 10));
function addWorkingDays(d: Date, n: number): Date {
  let x = d;
  while (n > 0) {
    x = new Date(x.getTime() + DAY);
    if (isWorkingDay(x)) n--;
  }
  return x;
}

export interface DateEstimate {
  readyFrom: Date;
  readyTo: Date;
  /** Latest expected courier delivery; only for courier. */
  deliveredBy: Date | null;
}

export function estimateDates(now: Date, speed: Speed, delivery: Delivery | "", proof: boolean): DateEstimate {
  const { day, hour } = sgDay(now);
  const cutoff = day.getUTCDay() === 6 ? 13 : 18;
  // The day counting starts from: today if it's a working day before the cut-off, else the next working day.
  const start = isWorkingDay(day) && hour < cutoff ? day : addWorkingDays(day, 1);
  const [lo, hi] = PRODUCTION_DAYS[speed];
  const readyFrom = addWorkingDays(start, lo);
  const readyTo = addWorkingDays(start, hi + (proof ? PROOF_EXTRA_DAYS : 0));
  const deliveredBy = normaliseDelivery(delivery || "self") === "courier" ? addWorkingDays(readyTo, COURIER_EXTRA_DAYS) : null;
  return { readyFrom, readyTo, deliveredBy };
}

/** "Wed 8 Jan" for one of the dates above. */
export function formatEstimateDay(d: Date): string {
  return d.toLocaleDateString("en-SG", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
}

/* ---------------------------------------------------------------------------
 * Float frame outer size
 *
 * The studio's measurements (Jan 2027): the visible face of each moulding, and
 * a 0.5 cm shadow gap all round between canvas and frame. Outer size = canvas
 * + 2 × (gap + face). A frame not listed here shows no outer size.
 * ------------------------------------------------------------------------- */

export const FLOAT_GAP_CM = 0.5;
export const FLOAT_FRAME_FACE_CM: Record<string, number> = {
  gold: 0.8,
  champagne: 1.2,
  "smooth-white": 1.2,
  "smooth-black": 1.2,
  "natural-brown-oak": 1.2,
  "natural-dark-brown-oak": 1.2,
  "natural-black-oak": 1.2,
  "glossy-light-brown-pine": 1.2,
};

export function floatOuterCm(widthCm: number, heightCm: number, frameSlug: string | null | undefined): { widthCm: number; heightCm: number } | null {
  const face = frameSlug ? FLOAT_FRAME_FACE_CM[frameSlug] : undefined;
  if (face == null) return null;
  const add = 2 * (FLOAT_GAP_CM + face);
  const r = (n: number) => Math.round(n * 10) / 10;
  return { widthCm: r(widthCm + add), heightCm: r(heightCm + add) };
}

/** The estimate as a phrase: "ready to collect Thu, 7 Jan to Sat, 9 Jan", "ready …, delivered by Tue, 12 Jan". */
export function estimateText(now: Date, speed: Speed, delivery: Delivery | "", proof: boolean): string {
  const e = estimateDates(now, speed, delivery, proof);
  const range = e.readyFrom.getTime() === e.readyTo.getTime() ? formatEstimateDay(e.readyTo) : `${formatEstimateDay(e.readyFrom)} to ${formatEstimateDay(e.readyTo)}`;
  const d = normaliseDelivery(delivery || "self");
  return d === "courier" && e.deliveredBy
    ? `ready ${range}, delivered by ${formatEstimateDay(e.deliveredBy)}`
    : d === "scheduled"
      ? `ready ${range}, then delivered on a date we arrange with you`
      : `ready to collect ${range}`;
}
