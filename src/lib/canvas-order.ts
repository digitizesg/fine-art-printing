/**
 * Upload-and-order flow for canvas prints (/canvas-printing/order).
 *
 * Shared by the browser (size suggestions, live price) and the checkout
 * API (which recomputes everything from the catalogue, never trusting
 * the browser's price). Pricing itself is quoteCanvasPrint, so this
 * flow always matches the canvas quote calculator.
 */
import {
  quoteCanvasPrint,
  type CanvasSubstrate,
  type FloatFrameColour,
  DELIVERY_LOCAL_SELL,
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
  if (ppi >= 100) return { level: "borderline", label: "Borderline" };
  return { level: "poor", label: "Too low" };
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

/** Print size (cm, image aspect kept) for a given long edge. */
export function sizeForLongEdge(pxW: number, pxH: number, longCm: number): { widthCm: number; heightCm: number } {
  if (pxW >= pxH) return { widthCm: round1(longCm), heightCm: round1((longCm * pxH) / pxW) };
  return { widthCm: round1((longCm * pxW) / pxH), heightCm: round1(longCm) };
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
export function suggestSizes(pxW: number, pxH: number, maxShortCm: number, maxLongCm: number): SizeSuggestion[] {
  const out: SizeSuggestion[] = [];
  for (const long of STANDARD_LONG_EDGES_CM) {
    const s = sizeForLongEdge(pxW, pxH, long);
    if (Math.min(s.widthCm, s.heightCm) > maxShortCm || Math.max(s.widthCm, s.heightCm) > maxLongCm) continue;
    const ppi = ppiAt(pxW, pxH, s.widthCm, s.heightCm);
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

/** The size the page opens on: 60 cm long edge, or the largest the image allows below that. */
export function defaultSize(list: SizeSuggestion[]): SizeSuggestion | undefined {
  const upTo = list.filter((s) => Math.max(s.widthCm, s.heightCm) <= DEFAULT_LONG_EDGE_CM);
  return upTo[upTo.length - 1] ?? list[0];
}

/* ---------------------------------------------------------------------------
 * Order configuration + price
 * ------------------------------------------------------------------------- */

export type Finishing = "rolled" | "1in" | "1.5in" | "float";
export type WrapStyle = "mirror" | "image" | "white" | "black";
export type Delivery = "self" | "local";

export const FINISHING_LABEL: Record<Finishing, string> = {
  rolled: "Rolled (no stretching)",
  "1in": 'Stretched, standard 1"',
  "1.5in": 'Stretched, deep 1.5"',
  float: "Float frame",
};

export const WRAP_LABEL: Record<WrapStyle, string> = {
  mirror: "Mirror wrap",
  image: "Image wrap",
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
  });
  if (!q.ok) return { ok: false, message: q.message };
  const quantity = Math.max(1, Math.min(MAX_QUANTITY, Math.floor(cfg.quantity)));
  const subtotalSGD = q.grandTotal * quantity;
  const deliverySGD = cfg.delivery === "local" ? DELIVERY_LOCAL_SELL : 0;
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
): string {
  const parts = [
    `${fmtCm(cfg.widthCm)} × ${fmtCm(cfg.heightCm)} cm`,
    canvasName,
    cfg.finishing === "float" && frameLabel ? `Float frame (${frameLabel})` : FINISHING_LABEL[cfg.finishing],
  ];
  if (cfg.finishing !== "rolled") parts.push(WRAP_LABEL[cfg.wrap]);
  parts.push(`${Math.round(ppi)} PPI`);
  return parts.join(" · ");
}

const fmtCm = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));
