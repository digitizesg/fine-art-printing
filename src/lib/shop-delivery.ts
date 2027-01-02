/**
 * Delivery for shop orders, on the same terms as the paper and canvas order
 * pages: a paper-only order pays the paper rates, anything with canvas pays
 * the canvas rates, courier only when every piece fits a courier, and one
 * charge per order decided by its largest piece.
 */
import {
  COURIER_MAX_LONG_CM,
  COURIER_MAX_ROLL_CM,
  DELIVERY_COURIER_SGD,
  DELIVERY_OVERSIZED_SGD,
  DELIVERY_SCHEDULED_SGD,
  FLOAT_FRAME_EXTRA_CM,
  SCHEDULED_MAX_LONG_CM,
  SCHEDULED_MAX_SHORT_CM,
  type DeliveryQuote,
} from "./canvas-order";
import { PAPER_COURIER_SGD, PAPER_SCHEDULED_SGD } from "./paper-order";
import { FUTURE_STRETCH_MARGIN_CM } from "./shop-pricing";

export type ShopDelivery = "self" | "courier" | "scheduled";

export interface ShopDeliveryLine {
  substrate: "paper" | "canvas";
  widthCm: number;
  heightCm: number;
  borderCm?: number;
  finishing?: "none" | "1in" | "1.5in" | "float";
  futureMargin?: boolean;
}

/** "local" was the shop's old name for delivery: it is scheduled delivery now. */
export function normaliseShopDelivery(v: unknown): ShopDelivery {
  return v === "courier" ? "courier" : v === "scheduled" || v === "local" ? "scheduled" : "self";
}

/** The size that travels, and whether it goes rolled in a tube. */
function travelSize(l: ShopDeliveryLine): { long: number; short: number; rolled: boolean } {
  let w = Number(l.widthCm) || 0;
  let h = Number(l.heightCm) || 0;
  let rolled = true;
  if (l.substrate === "paper") {
    const b = Math.max(0, Number(l.borderCm) || 0);
    w += 2 * b;
    h += 2 * b;
  } else if (l.finishing === "float") {
    w += FLOAT_FRAME_EXTRA_CM;
    h += FLOAT_FRAME_EXTRA_CM;
    rolled = false;
  } else if (l.finishing === "1in" || l.finishing === "1.5in") {
    rolled = false;
  } else if (l.futureMargin) {
    w += 2 * FUTURE_STRETCH_MARGIN_CM;
    h += 2 * FUTURE_STRETCH_MARGIN_CM;
  }
  return { long: Math.max(w, h), short: Math.min(w, h), rolled };
}

export function shopDeliveryQuote(lines: ShopDeliveryLine[]): DeliveryQuote {
  const paperOnly = lines.every((l) => l.substrate === "paper");
  const courierRate = paperOnly ? PAPER_COURIER_SGD : DELIVERY_COURIER_SGD;
  const scheduledRate = paperOnly ? PAPER_SCHEDULED_SGD : DELIVERY_SCHEDULED_SGD;
  if (!lines.length) return { longCm: 0, shortCm: 0, courierSGD: courierRate, scheduledSGD: scheduledRate, oversized: false };
  const sizes = lines.map(travelSize);
  const longCm = Math.max(...sizes.map((s) => s.long));
  const shortCm = Math.max(...sizes.map((s) => s.short));
  const courierOk = sizes.every((s) => (s.rolled ? s.short <= COURIER_MAX_ROLL_CM : s.long <= COURIER_MAX_LONG_CM));
  const oversized = longCm > SCHEDULED_MAX_LONG_CM || shortCm > SCHEDULED_MAX_SHORT_CM;
  return {
    longCm,
    shortCm,
    courierSGD: courierOk ? courierRate : null,
    scheduledSGD: oversized ? DELIVERY_OVERSIZED_SGD : scheduledRate,
    oversized,
  };
}

/** What the chosen delivery costs, or null when it isn't available for this order. */
export function shopDeliverySGD(q: DeliveryQuote, d: ShopDelivery): number | null {
  return d === "self" ? 0 : d === "courier" ? q.courierSGD : q.scheduledSGD;
}
