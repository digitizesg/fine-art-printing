import { describe, expect, it } from "vitest";
import {
  describeCanvasOrder,
  maxLongEdgeCm,
  ppiAt,
  ppiBand,
  priceCanvasOrder,
  sizeForLongEdge,
  suggestSizes,
  defaultSize,
  otherSideCm,
  matchesFileShape,
  ppiForFront,
  cleanHexColour,
  deliveryQuote,
  priceCanvasCart,
  estimateDates,
  estimateText,
  floatOuterCm,
  printedSizeCm,
} from "../src/lib/canvas-order";
import { quoteCanvasPrint, type CanvasSubstrate } from "../src/data/pricing/canvas";

const polycotton: CanvasSubstrate = {
  id: "datajet-polycotton-canvas",
  name: "Datajet Polycotton Canvas",
  sellPricePerSqm: 53.69,
  maxPrintWidthCm: 152.4,
  maxPrintLengthCm: 2000,
};

describe("resolution", () => {
  it("6000 × 4000 px at 50.8 × 33.9 cm is 300 PPI", () => {
    expect(ppiAt(6000, 4000, 50.8, 33.867)).toBeCloseTo(300, 0);
    expect(maxLongEdgeCm(6000, 4000, 300)).toBeCloseTo(50.8, 1);
  });
  it("bands match the image analyser", () => {
    expect(ppiBand(300).level).toBe("great");
    expect(ppiBand(150).level).toBe("good");
    expect(ppiBand(100).level).toBe("borderline");
    expect(ppiBand(99).level).toBe("poor");
  });
  it("keeps the image's shape, portrait and landscape", () => {
    expect(sizeForLongEdge(6000, 4000, 60)).toEqual({ widthCm: 60, heightCm: 40 });
    expect(sizeForLongEdge(4000, 6000, 60)).toEqual({ widthCm: 40, heightCm: 60 });
  });
});

describe("suggestSizes", () => {
  it("24 MP image: tags sharpest (300+) and largest sharp (150+), opens on the 300 PPI size", () => {
    const list = suggestSizes(6000, 4000, 152.4, 2000);
    // 6000 px / 300 ppi = 50.8 cm; / 150 ppi = 101.6 cm.
    expect(list.find((s) => s.tag === "sharpest")!.widthCm).toBe(50);
    expect(list.find((s) => s.tag === "largest")!.widthCm).toBe(100);
    expect(list.every((s) => s.ppi >= 100)).toBe(true);
    expect(defaultSize(list)!.widthCm).toBe(50);
  });
  it("small image opens on the largest size it allows under 60 cm", () => {
    // 2400 px: 100 PPI limit is ~61 cm, so 60 cm is in; at 1500 px only up to ~38 cm.
    const list = suggestSizes(1500, 1000, 152.4, 2000);
    expect(defaultSize(list)!.widthCm).toBe(30);
  });
  it("leaves out sizes the canvas roll can't fit", () => {
    const list = suggestSizes(20000, 20000, 100, 2000);
    expect(list.every((s) => Math.min(s.widthCm, s.heightCm) <= 100)).toBe(true);
  });
  it("tiny image gets nothing to order", () => {
    expect(suggestSizes(800, 600, 152.4, 2000)).toEqual([]);
  });
});

describe("priceCanvasOrder", () => {
  it("one print matches the canvas quote calculator", () => {
    const q = quoteCanvasPrint({ canvas: polycotton, widthCm: 60, heightCm: 40, stretching: "1in", floatFrame: null, delivery: "self" });
    const p = priceCanvasOrder(
      { widthCm: 60, heightCm: 40, finishing: "1in", wrap: "mirror", quantity: 1, delivery: "self" },
      polycotton,
      null,
    );
    expect(q.ok && p.ok).toBe(true);
    if (q.ok && p.ok) {
      expect(p.unitSGD).toBe(q.grandTotal);
      expect(p.totalSGD).toBe(q.grandTotal);
    }
  });
  it("quantity multiplies the print; delivery is charged once", () => {
    const p = priceCanvasOrder(
      { widthCm: 60, heightCm: 40, finishing: "rolled", wrap: "mirror", quantity: 3, delivery: "local" },
      polycotton,
      null,
    );
    expect(p.ok).toBe(true);
    if (p.ok) {
      expect(p.subtotalSGD).toBe(p.unitSGD * 3);
      expect(p.deliverySGD).toBe(50); // "local" is now scheduled delivery
      expect(p.totalSGD).toBe(p.unitSGD * 3 + 50);
    }
  });
  it("float frame needs a colour", () => {
    const p = priceCanvasOrder(
      { widthCm: 60, heightCm: 40, finishing: "float", wrap: "mirror", quantity: 1, delivery: "self" },
      polycotton,
      null,
    );
    expect(p.ok).toBe(false);
  });
  it("too wide for the roll is refused", () => {
    const p = priceCanvasOrder(
      { widthCm: 150, heightCm: 150, finishing: "1in", wrap: "mirror", quantity: 1, delivery: "self" },
      polycotton,
      null,
    );
    expect(p.ok).toBe(false);
  });
});

describe("describeCanvasOrder", () => {
  it("reads well and leaves out edges for rolled prints", () => {
    expect(
      describeCanvasOrder({ widthCm: 60, heightCm: 40, finishing: "1in", wrap: "mirror", quantity: 1, delivery: "self" }, "Datajet", null, 254.2),
    ).toBe('60 × 40 cm · Datajet · Stretched, standard 1" · Mirror wrap · 254 PPI');
    expect(
      describeCanvasOrder({ widthCm: 60, heightCm: 40, finishing: "rolled", wrap: "mirror", quantity: 1, delivery: "self" }, "Datajet", null, 254),
    ).not.toContain("wrap");
  });
});

describe("file that already includes the wrap", () => {
  // 60 × 90 cm front with 3.8 cm built in each side = a 67.6 × 97.6 cm file.
  const pxW = 8678, pxH = 12528;
  it("works out the front from the whole file", () => {
    expect(otherSideCm(pxW, pxH, 60, true, 3.8)).toBeCloseTo(90, 0);
    expect(matchesFileShape(pxW, pxH, 60, 90, 3.8)).toBe(true);
    expect(matchesFileShape(pxW, pxH, 60, 90, 0)).toBe(false);
  });
  it("measures PPI over the whole file", () => {
    expect(ppiForFront(pxW, pxH, 60, 90, 3.8)).toBeCloseTo(ppiAt(pxW, pxH, 67.6, 97.6), 5);
    expect(ppiForFront(pxW, pxH, 60, 90)).toBeCloseTo(ppiAt(pxW, pxH, 60, 90), 5);
  });
  it("suggests front sizes on standard long edges", () => {
    const list = suggestSizes(pxW, pxH, 150, 300, 3.8);
    const s90 = list.find((s) => s.heightCm === 90)!;
    expect(s90.widthCm).toBeCloseTo(60, 0);
    for (const s of list) expect(matchesFileShape(pxW, pxH, s.widthCm, s.heightCm, 3.8)).toBe(true);
  });
  it("says so in the order description", () => {
    const d = describeCanvasOrder({ widthCm: 60, heightCm: 90, finishing: "1in", wrap: "image", quantity: 1, delivery: "self", fileWrapCm: 3.8 }, "Canvas", null, 200);
    expect(d).toContain("Wrap already in file (3.8 cm per side)");
  });
});

describe("colour edges", () => {
  it("accepts only #rrggbb colours", () => {
    expect(cleanHexColour("#1F2A44")).toBe("#1f2a44");
    expect(cleanHexColour("red")).toBeNull();
    expect(cleanHexColour("#fff")).toBeNull();
  });
  it("names the colour in the order description", () => {
    const d = describeCanvasOrder({ widthCm: 40, heightCm: 60, finishing: "1in", wrap: "colour", edgeColour: "#1f2a44", quantity: 1, delivery: "self" }, "Canvas", null, 250);
    expect(d).toContain("Colour edges (#1F2A44)");
  });
});

describe("delivery tiers (artframing.com.sg rates)", () => {
  const q = (w: number, h: number, finishing: "1in" | "1.5in" | "float" | "rolled") => deliveryQuote({ widthCm: w, heightCm: h, finishing });
  it("couriers pieces up to 75 cm on the longest side", () => {
    expect(q(50, 75, "1in").courierSGD).toBe(20);
    expect(q(50, 76, "1in").courierSGD).toBeNull();
  });
  it("counts the float frame in the finished size", () => {
    expect(q(50, 72, "float").courierSGD).toBeNull(); // 76 cm with the frame
  });
  it("couriers rolled prints by the width across the roll", () => {
    expect(q(100, 150, "rolled").courierSGD).toBe(20);
    expect(q(120, 150, "rolled").courierSGD).toBeNull();
  });
  it("scheduled is $50 up to 230 × 120 cm, then $90", () => {
    expect(q(120, 230, "1in").scheduledSGD).toBe(50);
    expect(q(121, 200, "1in").scheduledSGD).toBe(90);
    expect(q(100, 231, "1in").oversized).toBe(true);
  });
  it("prices the chosen option and refuses courier when too big", () => {
    const cfg = { widthCm: 60, heightCm: 90, finishing: "1in" as const, wrap: "mirror" as const, quantity: 2 };
    const sched = priceCanvasOrder({ ...cfg, delivery: "scheduled" }, polycotton, null);
    expect(sched.ok && sched.deliverySGD).toBe(50);
    expect(priceCanvasOrder({ ...cfg, delivery: "courier" }, polycotton, null).ok).toBe(false);
    const small = priceCanvasOrder({ ...cfg, widthCm: 40, heightCm: 60, delivery: "courier" }, polycotton, null);
    expect(small.ok && small.deliverySGD).toBe(20);
  });
});

describe("orders with several images", () => {
  const base = { finishing: "1in" as const, wrap: "mirror" as const, quantity: 1, delivery: "self" as const };
  const small = { cfg: { ...base, widthCm: 40, heightCm: 60 }, canvas: polycotton, frame: null };
  const big = { cfg: { ...base, widthCm: 100, heightCm: 150 }, canvas: polycotton, frame: null };
  it("adds up the images and charges delivery once, by the largest", () => {
    const one = priceCanvasCart([small], "scheduled", "standard");
    const two = priceCanvasCart([small, big], "scheduled", "standard");
    expect(one.ok && two.ok).toBe(true);
    if (one.ok && two.ok) {
      expect(two.itemsSGD).toBe(two.lineSGD[0]! + two.lineSGD[1]!);
      expect(two.deliverySGD).toBe(50);
      expect(two.totalSGD).toBe(two.itemsSGD + 50);
    }
  });
  it("only couriers when every piece fits", () => {
    expect(priceCanvasCart([small], "courier", "standard").ok).toBe(true);
    expect(priceCanvasCart([small, big], "courier", "standard").ok).toBe(false);
  });
  it("express adds a percentage of the prints, rounded up, and rules out courier", () => {
    const p = priceCanvasCart([small, big], "self", "2day");
    expect(p.ok).toBe(true);
    if (p.ok) expect(p.expressSGD).toBe(Math.ceil(p.itemsSGD * 0.3));
    const n = priceCanvasCart([small], "self", "nextday");
    if (n.ok) expect(n.expressSGD).toBe(Math.ceil(n.itemsSGD * 0.6));
    expect(priceCanvasCart([small], "courier", "2day").ok).toBe(false);
  });
  it("points at the image that can't be priced", () => {
    const tooBig = { cfg: { ...base, widthCm: 400, heightCm: 600 }, canvas: polycotton, frame: null };
    const p = priceCanvasCart([small, tooBig], "self", "standard");
    expect(p.ok).toBe(false);
    if (!p.ok) expect(p.index).toBe(1);
  });
});

describe("recommended size", () => {
  it("opens on a size that prints at Good quality when the image allows (3000 x 2000 px)", () => {
    const list = suggestSizes(3000, 2000, 150, 300);
    const d = defaultSize(list)!;
    expect(d.ppi).toBeGreaterThanOrEqual(150);
    expect(Math.max(d.widthCm, d.heightCm)).toBe(50);
  });
  it("prefers 300 PPI when that still gives 40 cm or more", () => {
    const d = defaultSize(suggestSizes(6000, 4000, 150, 300))!; // 24 MP: 300 PPI up to ~50 cm
    expect(Math.max(d.widthCm, d.heightCm)).toBe(50);
    expect(d.ppi).toBeGreaterThanOrEqual(300);
    const big = defaultSize(suggestSizes(8256, 5504, 150, 300))!; // 45 MP: 60 cm is already 300+
    expect(Math.max(big.widthCm, big.heightCm)).toBe(60);
  });
  it("a 12 MP phone photo (300 PPI only to ~34 cm) opens at 60 cm, 150+ PPI", () => {
    const d = defaultSize(suggestSizes(4032, 3024, 150, 300))!;
    expect(Math.max(d.widthCm, d.heightCm)).toBe(60);
    expect(d.ppi).toBeGreaterThanOrEqual(150);
  });
});

describe("estimated dates", () => {
  // Times are Singapore time (UTC+8).
  const sg = (iso: string) => new Date(`${iso}+08:00`);
  const fmt = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);
  it("standard: 3 to 5 working days, Saturdays count, Sundays don't", () => {
    // Monday 4 Jan 2027, 10 am (no holidays in range)
    const e = estimateDates(sg("2027-01-04T10:00:00"), "standard", "self", false);
    expect(fmt(e.readyFrom)).toBe("2027-01-07"); // Thu
    expect(fmt(e.readyTo)).toBe("2027-01-09"); // Sat
    // Thursday start: day 5 skips Sunday
    expect(fmt(estimateDates(sg("2027-01-07T10:00:00"), "standard", "self", false).readyTo)).toBe("2027-01-13"); // Wed
    expect(e.deliveredBy).toBeNull();
  });
  it("after the 6 pm cut-off it starts the next working day", () => {
    const e = estimateDates(sg("2027-01-04T19:00:00"), "nextday", "self", false);
    expect(fmt(e.readyTo)).toBe("2027-01-06"); // Wed, not Tue
    const before = estimateDates(sg("2027-01-04T17:59:00"), "nextday", "self", false);
    expect(fmt(before.readyTo)).toBe("2027-01-05");
  });
  it("Saturday cut-off is 1 pm; Sunday orders start Monday", () => {
    expect(fmt(estimateDates(sg("2027-01-09T12:30:00"), "nextday", "self", false).readyTo)).toBe("2027-01-11"); // Sat → Mon
    expect(fmt(estimateDates(sg("2027-01-09T13:30:00"), "nextday", "self", false).readyTo)).toBe("2027-01-12"); // after 1 pm → Tue
    expect(fmt(estimateDates(sg("2027-01-10T11:00:00"), "nextday", "self", false).readyTo)).toBe("2027-01-12"); // Sun → Tue
  });
  it("skips Singapore public holidays, including Saturday ones and days in lieu", () => {
    // Fri 5 Feb 2027: Sat 6 CNY, Sun 7, Mon 8 in lieu → next working day Tue 9
    expect(fmt(estimateDates(sg("2027-02-05T10:00:00"), "nextday", "self", false).readyTo)).toBe("2027-02-09");
    // Ordered on a holiday (Thu 20 May, Vesak): counting starts as if after the cut-off
    expect(fmt(estimateDates(sg("2027-05-20T10:00:00"), "nextday", "self", false).readyTo)).toBe("2027-05-22");
  });
  it("a proof adds up to a day, courier up to two more", () => {
    const e = estimateDates(sg("2027-01-04T10:00:00"), "2day", "courier", true);
    expect(fmt(e.readyFrom)).toBe("2027-01-05");
    expect(fmt(e.readyTo)).toBe("2027-01-07"); // 2 + 1 for the proof
    expect(fmt(e.deliveredBy)).toBe("2027-01-09"); // +2 working days
  });
});

describe("float frame outer size", () => {
  it("adds the 0.5 cm gap and the face on each side", () => {
    expect(floatOuterCm(40, 60, "gold")).toEqual({ widthCm: 42.6, heightCm: 62.6 });
    expect(floatOuterCm(40, 60, "smooth-white")).toEqual({ widthCm: 43.4, heightCm: 63.4 });
    expect(floatOuterCm(33.3, 50, "natural-black-oak")).toEqual({ widthCm: 36.7, heightCm: 53.4 });
  });
  it("shows nothing for a frame without measurements", () => {
    expect(floatOuterCm(40, 60, "new-frame")).toBeNull();
    expect(floatOuterCm(40, 60, null)).toBeNull();
  });
});

describe("estimate wording", () => {
  const sg = (iso: string) => new Date(`${iso}+08:00`);
  it("reads the same on the page and in emails", () => {
    expect(estimateText(sg("2027-01-04T10:00:00"), "standard", "self", false)).toBe("ready to collect Thu, 7 Jan to Sat, 9 Jan");
    expect(estimateText(sg("2027-01-04T10:00:00"), "2day", "scheduled", true)).toBe("ready Tue, 5 Jan to Thu, 7 Jan, then delivered on a date we arrange with you");
    expect(estimateText(sg("2027-01-04T10:00:00"), "standard", "courier", false)).toBe("ready Thu, 7 Jan to Sat, 9 Jan, delivered by Tue, 12 Jan");
  });
});

describe("rolled with extra canvas for stretching later", () => {
  const base = { widthCm: 40, heightCm: 60, finishing: "rolled" as const, wrap: "mirror" as const, quantity: 1, delivery: "self" as const };
  it("charges the extra area, same allowance as stretching", () => {
    const plain = priceCanvasOrder(base, polycotton, null);
    const for1 = priceCanvasOrder({ ...base, rollFor: "1in" }, polycotton, null);
    const for15 = priceCanvasOrder({ ...base, rollFor: "1.5in" }, polycotton, null);
    expect(plain.ok && for1.ok && for15.ok).toBe(true);
    if (plain.ok && for1.ok && for15.ok) {
      expect(for1.unitSGD).toBeGreaterThan(plain.unitSGD);
      expect(for15.unitSGD).toBeGreaterThan(for1.unitSGD);
    }
  });
  it("says so on the order", () => {
    const d = describeCanvasOrder({ ...base, rollFor: "1in", wrap: "white" }, "Datajet Polycotton Canvas", null, 200);
    expect(d).toContain('Extra canvas for stretching on 1" bars (+3.8 cm each side, 47.6 × 67.6 cm printed)');
    expect(d).toContain("Plain white border");
    expect(describeCanvasOrder(base, "Datajet Polycotton Canvas", null, 200)).not.toContain("Extra canvas");
  });
  it("adds the extra canvas to the printed size, keeping the image size", () => {
    expect(printedSizeCm({ ...base, widthCm: 35, heightCm: 50, rollFor: "1in" })).toEqual({ widthCm: 42.6, heightCm: 57.6 });
    expect(printedSizeCm({ ...base, widthCm: 35, heightCm: 50, rollFor: "1.5in" })).toEqual({ widthCm: 45, heightCm: 60 });
    expect(printedSizeCm({ ...base, widthCm: 35, heightCm: 50 })).toEqual({ widthCm: 35, heightCm: 50 });
  });
  it("takes a custom width of extra canvas, kept within 1 to 15 cm a side", () => {
    const c = { ...base, widthCm: 35, heightCm: 50, rollFor: "custom" as const };
    expect(printedSizeCm({ ...c, rollCustomCm: 6 })).toEqual({ widthCm: 47, heightCm: 62 });
    expect(printedSizeCm({ ...c, rollCustomCm: 40 })).toEqual({ widthCm: 65, heightCm: 80 });
    expect(printedSizeCm({ ...c, rollCustomCm: 0.2 })).toEqual({ widthCm: 37, heightCm: 52 });
    const small = priceCanvasOrder({ ...c, rollCustomCm: 2 }, polycotton, null);
    const big = priceCanvasOrder({ ...c, rollCustomCm: 10 }, polycotton, null);
    expect(small.ok && big.ok && big.unitSGD > small.unitSGD).toBe(true);
    expect(describeCanvasOrder({ ...c, rollCustomCm: 6 }, "Datajet Polycotton Canvas", null, 200)).toContain("Extra canvas 6 cm each side, custom (47 × 62 cm printed)");
  });
  it("sizes delivery by the printed sheet", () => {
    // 105 cm short side fits a courier tube; with 7.6 cm extra canvas it doesn't.
    expect(deliveryQuote({ ...base, widthCm: 105, heightCm: 150 }).courierSGD).not.toBeNull();
    expect(deliveryQuote({ ...base, widthCm: 105, heightCm: 150, rollFor: "1in" }).courierSGD).toBeNull();
  });
});
