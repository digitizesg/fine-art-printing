/**
 * Upload-your-image paper prints (/print-on-paper/order): configuration,
 * price and description. Shared by the order page (live price), the
 * checkout API (the price charged) and the admin.
 *
 * Pricing is the paper calculator's (src/data/pricing/paper.ts, the V6
 * formula), applied to the whole sheet: the image plus any white border.
 * Each print is charged in whole dollars; the S$30 minimum job charge
 * applies once per order. Uploads, resolution bands, sizes, production
 * speed, proofs and delivery are the canvas flow's (src/lib/canvas-order.ts):
 * paper prints go out rolled in a tube, so they follow the rolled-canvas
 * delivery rules.
 */
import { PAPER_PRICING, quotePaperPrint, type PaperFamily } from "../data/pricing/paper";
import {
  COURIER_MAX_ROLL_CM,
  DELIVERY_OVERSIZED_SGD,
  MAX_CART_ITEMS,
  MAX_QUANTITY,
  SCHEDULED_MAX_LONG_CM,
  SCHEDULED_MAX_SHORT_CM,
  SPEEDS,
  normaliseDelivery,
  type Delivery,
  type DeliveryQuote,
  type Speed,
} from "./canvas-order";

/** White border choices (cm on every side). 0 = no border. */
export const BORDER_PRESETS_CM = [0, 2, 3, 5] as const;
export const BORDER_CUSTOM_MIN_CM = 1;
export const BORDER_CUSTOM_MAX_CM = 15;
export const MIN_IMAGE_CM = 10;

/** Paper delivery prices (lighter than canvas): standard courier and scheduled delivery. Oversized uses the shared rate. */
export const PAPER_COURIER_SGD = 15;
export const PAPER_SCHEDULED_SGD = 30;

/**
 * Standard finished sheet sizes (portrait, cm). In "standard" sizing the
 * customer picks the sheet; the whole image is fitted inside it, centred,
 * never cropped or stretched.
 */
export const STANDARD_SHEETS = {
  A4: { widthCm: 21, heightCm: 29.7 },
  A3: { widthCm: 29.7, heightCm: 42 },
  A2: { widthCm: 42, heightCm: 59.4 },
  A1: { widthCm: 59.4, heightCm: 84.1 },
} as const;
export type SheetName = keyof typeof STANDARD_SHEETS;
export type Orientation = "portrait" | "landscape";
export const isSheetName = (v: unknown): v is SheetName => typeof v === "string" && v in STANDARD_SHEETS;

/** A fixed finished sheet (standard sizing). */
export interface FixedSheet {
  name: SheetName;
  orientation: Orientation;
  widthCm: number;
  heightCm: number;
}

export interface PaperOrderConfig {
  /** Image size (what the picture covers), cm. */
  widthCm: number;
  heightCm: number;
  /**
   * White border, cm. Fit-my-image sizing: added on every side, outside the
   * image. Standard sizing: the minimum margin, inside the fixed sheet.
   */
  borderCm: number;
  /**
   * Optional deeper bottom border (cm), e.g. room to sign or title the print.
   * Used only when larger than borderCm; the other three sides keep borderCm.
   */
  bottomCm?: number | null;
  quantity: number;
  /** Standard sizing only: the finished sheet the image is fitted into. */
  sheet?: FixedSheet | null;
}

const round1 = (n: number) => Math.round(n * 10) / 10;
const fmtCm = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));

/** Border in cm, kept to what we offer (0, or 1 to 15 cm to 0.1 cm). */
export function cleanBorderCm(v: unknown): number {
  const n = round1(Number(v) || 0);
  if (n <= 0) return 0;
  return Math.min(BORDER_CUSTOM_MAX_CM, Math.max(BORDER_CUSTOM_MIN_CM, n));
}

/** The bottom border in cm: the deeper bottom border if one is set and larger, otherwise the border. */
export function bottomBorderCm(cfg: Pick<PaperOrderConfig, "borderCm" | "bottomCm">): number {
  return Math.max(cleanBorderCm(cfg.borderCm), cfg.bottomCm ? cleanBorderCm(cfg.bottomCm) : 0);
}

/** True when the bottom border is deeper than the other sides. */
export const hasDeeperBottom = (cfg: Pick<PaperOrderConfig, "borderCm" | "bottomCm">) => bottomBorderCm(cfg) > cleanBorderCm(cfg.borderCm);

/** The sheet we print and trim: a fixed standard sheet, or the image plus its border (and any deeper bottom border). */
export function sheetSizeCm(cfg: Pick<PaperOrderConfig, "widthCm" | "heightCm" | "borderCm" | "bottomCm" | "sheet">) {
  if (cfg.sheet) return { widthCm: cfg.sheet.widthCm, heightCm: cfg.sheet.heightCm };
  const b = cleanBorderCm(cfg.borderCm);
  return { widthCm: round1(cfg.widthCm + 2 * b), heightCm: round1(cfg.heightCm + b + bottomBorderCm(cfg)) };
}

/** A standard sheet in the chosen orientation. */
export function standardSheet(name: SheetName, orientation: Orientation): FixedSheet {
  const s = STANDARD_SHEETS[name];
  const [w, h] = orientation === "landscape" ? [s.heightCm, s.widthCm] : [s.widthCm, s.heightCm];
  return { name, orientation, widthCm: w, heightCm: h };
}

/**
 * The image area when the whole image is fitted inside a sheet, keeping at
 * least the minimum margin on every side. Rounded down to 0.1 cm so it
 * always fits. Null when the margin leaves no room.
 */
export function fitImageCm(pxW: number, pxH: number, sheet: Pick<FixedSheet, "widthCm" | "heightCm">, marginCm: number, bottomCm?: number | null) {
  const m = cleanBorderCm(marginCm);
  const availW = sheet.widthCm - 2 * m;
  const availH = sheet.heightCm - m - bottomBorderCm({ borderCm: m, bottomCm });
  if (!(pxW > 0 && pxH > 0 && availW > 0 && availH > 0)) return null;
  const k = Math.min(availW / pxW, availH / pxH);
  const floor1 = (n: number) => Math.floor(n * 10 + 1e-6) / 10;
  return { widthCm: floor1(pxW * k), heightCm: floor1(pxH * k) };
}

/**
 * White margins round the image on the finished sheet, cm: left/right (x),
 * top and bottom. Any slack on a standard sheet is shared equally, so a deeper
 * bottom border stays deeper. y is the top margin (equal to bottom unless a
 * deeper bottom border is set).
 */
export function marginsCm(cfg: Pick<PaperOrderConfig, "widthCm" | "heightCm" | "borderCm" | "bottomCm" | "sheet">) {
  const s = sheetSizeCm(cfg);
  const extra = bottomBorderCm(cfg) - cleanBorderCm(cfg.borderCm);
  const v = s.heightCm - cfg.heightCm;
  const top = round1((v - extra) / 2);
  return { x: round1((s.widthCm - cfg.widthCm) / 2), y: top, top, bottom: round1(v - top) };
}

/** Largest image (short and long side) that fits on this paper with this border. */
export function imageLimitsCm(paper: Pick<PaperFamily, "maxPrintWidthCm" | "maxPrintLengthCm">, borderCm: number, bottomCm?: number | null) {
  // Either side may be the vertical one, so allow for the deeper bottom on both.
  const b = cleanBorderCm(borderCm) + bottomBorderCm({ borderCm, bottomCm });
  return { short: paper.maxPrintWidthCm - b, long: paper.maxPrintLengthCm - b };
}

/** Delivery for paper: always rolled in a tube, so the sheet's short side decides courier. */
export function paperDeliveryQuote(cfgs: Pick<PaperOrderConfig, "widthCm" | "heightCm" | "borderCm" | "bottomCm" | "sheet">[]): DeliveryQuote {
  if (!cfgs.length) return { longCm: 0, shortCm: 0, courierSGD: PAPER_COURIER_SGD, scheduledSGD: PAPER_SCHEDULED_SGD, oversized: false };
  const sheets = cfgs.map(sheetSizeCm);
  const longCm = Math.max(...sheets.map((s) => Math.max(s.widthCm, s.heightCm)));
  const shortCm = Math.max(...sheets.map((s) => Math.min(s.widthCm, s.heightCm)));
  const oversized = longCm > SCHEDULED_MAX_LONG_CM || shortCm > SCHEDULED_MAX_SHORT_CM;
  return {
    longCm,
    shortCm,
    courierSGD: shortCm <= COURIER_MAX_ROLL_CM ? PAPER_COURIER_SGD : null,
    scheduledSGD: oversized ? DELIVERY_OVERSIZED_SGD : PAPER_SCHEDULED_SGD,
    oversized,
  };
}

export type PaperLinePrice =
  | { ok: true; unitSGD: number; subtotalSGD: number; lines: { label: string; amount: number }[] }
  | { ok: false; message: string };

/** One image: its price per print (whole dollars) and for its quantity. The order minimum is applied in pricePaperCart. */
export function pricePaperLine(cfg: PaperOrderConfig, paper: PaperFamily): PaperLinePrice {
  if (!(cfg.widthCm >= MIN_IMAGE_CM && cfg.heightCm >= MIN_IMAGE_CM)) {
    return { ok: false, message: `The smallest print is ${MIN_IMAGE_CM} cm on each side.` };
  }
  const sheet = sheetSizeCm(cfg);
  const q = quotePaperPrint({ paper, widthCm: sheet.widthCm, heightCm: sheet.heightCm, quantity: 1 });
  if (!q.ok) {
    return {
      ok: false,
      message: cfg.sheet
        ? `${paper.name} prints up to ${Math.round(paper.maxPrintWidthCm)} cm wide, too narrow for ${cfg.sheet.name}. Pick another paper or size.`
        : bottomBorderCm(cfg)
        ? `${paper.name} prints up to ${Math.round(paper.maxPrintWidthCm)} cm wide, border included. Pick a smaller size or border.`
        : q.message,
    };
  }
  const quantity = Math.max(1, Math.min(MAX_QUANTITY, Math.floor(cfg.quantity) || 1));
  return { ok: true, unitSGD: q.perPrintCharged, subtotalSGD: q.perPrintCharged * quantity, lines: q.perPrintLines };
}

export interface PaperCartLine {
  cfg: PaperOrderConfig;
  paper: PaperFamily;
}

export type PaperCartPrice =
  | {
      ok: true;
      lineSGD: number[];
      /** Added so the prints reach the S$30 minimum job charge, or 0. */
      minimumTopUpSGD: number;
      /** Prints plus any minimum top-up. */
      itemsSGD: number;
      expressSGD: number;
      deliverySGD: number;
      totalSGD: number;
      delivery: DeliveryQuote;
    }
  | { ok: false; message: string; index?: number };

/** Price a whole order: every image, the minimum job charge, express and one delivery charge. */
export function pricePaperCart(lines: PaperCartLine[], delivery: Delivery, speed: Speed): PaperCartPrice {
  if (!lines.length) return { ok: false, message: "Add an image to your order." };
  if (lines.length > MAX_CART_ITEMS) return { ok: false, message: `Up to ${MAX_CART_ITEMS} images per order, please.` };
  const lineSGD: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    const p = pricePaperLine(lines[i]!.cfg, lines[i]!.paper);
    if (!p.ok) return { ok: false, message: p.message, index: i };
    lineSGD.push(p.subtotalSGD);
  }
  const prints = lineSGD.reduce((a, b) => a + b, 0);
  const minimumTopUpSGD = Math.max(0, PAPER_PRICING.minJobSell - prints);
  const itemsSGD = prints + minimumTopUpSGD;
  const expressSGD = Math.ceil((itemsSGD * SPEEDS[speed].pct) / 100);
  const dq = paperDeliveryQuote(lines.map((l) => l.cfg));
  const d = normaliseDelivery(delivery);
  if (d === "courier" && speed !== "standard") return { ok: false, message: "Express orders can't go by courier. Please pick scheduled delivery or collection." };
  if (d === "courier" && dq.courierSGD == null) return { ok: false, message: "Your order is too large to courier. Please pick scheduled delivery or collection." };
  const deliverySGD = d === "courier" ? dq.courierSGD! : d === "scheduled" ? dq.scheduledSGD : 0;
  return { ok: true, lineSGD, minimumTopUpSGD, itemsSGD, expressSGD, deliverySGD, totalSGD: itemsSGD + expressSGD + deliverySGD, delivery: dq };
}

/**
 * Fit sizing: "No border", "3 cm white border (46 × 36 cm sheet)" or
 * "2 cm white border, 6 cm at the bottom (44 × 38 cm sheet)".
 * Standard sizing: "A3 portrait sheet (29.7 × 42 cm), min 2 cm margin".
 */
export function borderText(cfg: Pick<PaperOrderConfig, "widthCm" | "heightCm" | "borderCm" | "bottomCm" | "sheet">): string {
  const b = cleanBorderCm(cfg.borderCm);
  const bot = bottomBorderCm(cfg);
  const deeper = bot > b;
  if (cfg.sheet) {
    const margin = deeper
      ? b ? `min ${fmtCm(b)} cm margin, ${fmtCm(bot)} cm at the bottom` : `min ${fmtCm(bot)} cm margin at the bottom only`
      : b ? `min ${fmtCm(b)} cm margin` : "no minimum margin";
    return `${cfg.sheet.name} ${cfg.sheet.orientation} sheet (${fmtCm(cfg.sheet.widthCm)} × ${fmtCm(cfg.sheet.heightCm)} cm), ${margin}`;
  }
  if (!bot) return "No border";
  const s = sheetSizeCm(cfg);
  const words = deeper
    ? b ? `${fmtCm(b)} cm white border, ${fmtCm(bot)} cm at the bottom` : `${fmtCm(bot)} cm white border at the bottom only`
    : `${fmtCm(b)} cm white border`;
  return `${words} (${fmtCm(s.widthCm)} × ${fmtCm(s.heightCm)} cm sheet)`;
}

/** One-line description for Stripe, emails and the admin order page. */
export function describePaperOrder(cfg: PaperOrderConfig, paperName: string, ppi: number): string {
  if (cfg.sheet) {
    return [borderText(cfg), `image ${fmtCm(cfg.widthCm)} × ${fmtCm(cfg.heightCm)} cm, centred`, paperName, `${Math.round(ppi)} PPI`].join(" · ");
  }
  return [`${fmtCm(cfg.widthCm)} × ${fmtCm(cfg.heightCm)} cm`, paperName, borderText(cfg), `${Math.round(ppi)} PPI`].join(" · ");
}

/**
 * Optional framing-quote questions, so a request arrives with enough to price.
 * Frame colours are the groups on /custom-framing (src/data/picture-frames.ts);
 * mats and glazing follow that page's FAQ. "help" = the customer wants advice.
 */
export const FRAMING_QUESTIONS = {
  frame: {
    label: "Frame colour",
    options: [
      { id: "black", label: "Black" },
      { id: "white", label: "White" },
      { id: "natural", label: "Natural wood" },
      { id: "decorative", label: "Decorative" },
      { id: "help", label: "Help me choose" },
    ],
  },
  mat: {
    label: "Mat board",
    options: [
      { id: "none", label: "No mat" },
      { id: "white", label: "White" },
      { id: "offwhite", label: "Off-white" },
      { id: "black", label: "Black" },
      { id: "help", label: "Help me choose" },
    ],
  },
  glazing: {
    label: "Glazing",
    options: [
      { id: "clear", label: "Clear acrylic (standard)" },
      { id: "antireflection", label: "Anti-reflection" },
      { id: "uv", label: "UV-filtering" },
      { id: "help", label: "Help me choose" },
    ],
  },
} as const;
export type FramingKey = keyof typeof FRAMING_QUESTIONS;
export type FramingPrefs = { frame: string; mat: string; glazing: string; notes: string };

/** Keep only known answers (unknown → "help") and a short note. */
export function cleanFramingPrefs(raw: unknown): FramingPrefs {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const pick = (k: FramingKey) => {
    const v = String(r[k] ?? "");
    return (FRAMING_QUESTIONS[k].options as readonly { id: string }[]).some((o) => o.id === v) ? v : "help";
  };
  return { frame: pick("frame"), mat: pick("mat"), glazing: pick("glazing"), notes: String(r.notes ?? "").trim().slice(0, 500) };
}

/** "Frame: Black · Mat: White · Glazing: Help me choose · Notes: …" for emails and the admin. */
export function describeFramingPrefs(p: FramingPrefs): string {
  const label = (k: FramingKey) => (FRAMING_QUESTIONS[k].options as readonly { id: string; label: string }[]).find((o) => o.id === p[k])?.label ?? "Help me choose";
  return [`Frame: ${label("frame")}`, `Mat: ${label("mat")}`, `Glazing: ${label("glazing")}`, p.notes ? `Notes: ${p.notes}` : ""].filter(Boolean).join(" · ");
}


/**
 * Customer-facing summary: "Black frame · Off-white mat · Anti-reflection glazing".
 * "Help me choose" answers become one "We'll advise on mat and glazing" part.
 */
export function framingSummary(p: Pick<FramingPrefs, "frame" | "mat" | "glazing">): string {
  const label = (k: FramingKey) => (FRAMING_QUESTIONS[k].options as readonly { id: string; label: string }[]).find((o) => o.id === p[k])?.label ?? "";
  const parts: string[] = [];
  const advise: string[] = [];
  if (p.frame === "help" || !label("frame")) advise.push("frame");
  else parts.push(`${label("frame")} frame`);
  if (p.mat === "help" || !label("mat")) advise.push("mat");
  else parts.push(p.mat === "none" ? "No mat" : `${label("mat")} mat`);
  if (p.glazing === "help" || !label("glazing")) advise.push("glazing");
  else parts.push(p.glazing === "clear" ? "Clear acrylic glazing" : `${label("glazing")} glazing`);
  if (advise.length) {
    const list = advise.length === 1 ? advise[0] : `${advise.slice(0, -1).join(", ")} and ${advise[advise.length - 1]}`;
    parts.push(parts.length ? `we'll advise on ${list}` : `We'll advise on ${list}`);
  }
  return parts.join(" · ");
}
