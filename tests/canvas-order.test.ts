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
  it("24 MP image: tags sharpest (300+) and largest sharp (150+), opens on 60 cm", () => {
    const list = suggestSizes(6000, 4000, 152.4, 2000);
    // 6000 px / 300 ppi = 50.8 cm; / 150 ppi = 101.6 cm.
    expect(list.find((s) => s.tag === "sharpest")!.widthCm).toBe(50);
    expect(list.find((s) => s.tag === "largest")!.widthCm).toBe(100);
    expect(list.every((s) => s.ppi >= 100)).toBe(true);
    expect(defaultSize(list)!.widthCm).toBe(60);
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
      expect(p.deliverySGD).toBe(30);
      expect(p.totalSGD).toBe(p.unitSGD * 3 + 30);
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
