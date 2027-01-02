import { describe, expect, it } from "vitest";
import { quotePaperPrint } from "../src/data/pricing/paper";
import { borderText, cleanBorderCm, cleanFramingPrefs, describeFramingPrefs, framingSummary, describePaperOrder, fitImageCm, imageLimitsCm, marginsCm, paperDeliveryQuote, pricePaperCart, pricePaperLine, sheetSizeCm, standardSheet } from "../src/lib/paper-order";

const paper = { id: "p", name: "Test Paper", sellPricePerSqm: 60, maxPrintWidthCm: 111, maxPrintLengthCm: 1000 };

describe("paper order", () => {
  it("prices the sheet, border included, with the calculator's formula", () => {
    const withBorder = pricePaperLine({ widthCm: 40, heightCm: 30, borderCm: 3, quantity: 1 }, paper);
    const q = quotePaperPrint({ paper, widthCm: 46, heightCm: 36, quantity: 1 });
    expect(withBorder.ok && q.ok && withBorder.unitSGD).toBe(q.ok ? q.perPrintCharged : -1);
  });
  it("multiplies whole-dollar prints by quantity", () => {
    const p = pricePaperLine({ widthCm: 60, heightCm: 40, borderCm: 0, quantity: 3 }, paper);
    expect(p.ok && p.subtotalSGD).toBe(p.ok ? p.unitSGD * 3 : -1);
  });
  it("applies the S$30 minimum once per order", () => {
    const small = { cfg: { widthCm: 10, heightCm: 10, borderCm: 0, quantity: 1 }, paper };
    const one = pricePaperCart([small], "self", "standard");
    expect(one.ok && one.itemsSGD).toBe(30);
    expect(one.ok && one.minimumTopUpSGD).toBeGreaterThan(0);
    const many = pricePaperCart([small, small, small], "self", "standard");
    expect(many.ok && many.minimumTopUpSGD).toBe(many.ok ? Math.max(0, 30 - many.lineSGD.reduce((a, b) => a + b, 0)) : -1);
  });
  it("adds express as a percentage and blocks express by courier", () => {
    const l = { cfg: { widthCm: 60, heightCm: 40, borderCm: 0, quantity: 1 }, paper };
    const p = pricePaperCart([l], "scheduled", "2day");
    expect(p.ok && p.expressSGD).toBe(p.ok ? Math.ceil(p.itemsSGD * 0.3) : -1);
    expect(pricePaperCart([l], "courier", "2day").ok).toBe(false);
  });
  it("couriers rolled sheets up to 110 cm on the short side", () => {
    expect(paperDeliveryQuote([{ widthCm: 100, heightCm: 150, borderCm: 5 }]).courierSGD).toBe(15);
    expect(paperDeliveryQuote([{ widthCm: 40, heightCm: 60, borderCm: 0 }]).scheduledSGD).toBe(30);
    expect(paperDeliveryQuote([{ widthCm: 102, heightCm: 150, borderCm: 5 }]).courierSGD).toBeNull();
  });
  it("rejects sheets wider than the roll, border included", () => {
    expect(pricePaperLine({ widthCm: 105, heightCm: 150, borderCm: 0, quantity: 1 }, paper).ok).toBe(true);
    expect(pricePaperLine({ widthCm: 105, heightCm: 150, borderCm: 5, quantity: 1 }, paper).ok).toBe(false);
    expect(imageLimitsCm(paper, 5).short).toBe(101);
  });
  it("keeps borders within what we offer", () => {
    expect(cleanBorderCm(0)).toBe(0);
    expect(cleanBorderCm(0.4)).toBe(1);
    expect(cleanBorderCm(99)).toBe(15);
    expect(sheetSizeCm({ widthCm: 40, heightCm: 30, borderCm: 2.5 })).toEqual({ widthCm: 45, heightCm: 35 });
  });
  it("describes the print for the studio", () => {
    expect(describePaperOrder({ widthCm: 40, heightCm: 30, borderCm: 3, quantity: 1 }, "Photo Rag", 312.4)).toBe("40 × 30 cm · Photo Rag · 3 cm white border (46 × 36 cm sheet) · 312 PPI");
  });

  describe("standard sheet sizing", () => {
    const a3p = standardSheet("A3", "portrait");
    const a3l = standardSheet("A3", "landscape");
    const fitsInside = (img: { widthCm: number; heightCm: number }, sheet: { widthCm: number; heightCm: number }, m: number) =>
      img.widthCm <= sheet.widthCm - 2 * m + 1e-9 && img.heightCm <= sheet.heightCm - 2 * m + 1e-9;
    const shapes: [string, number, number][] = [["3:2", 6000, 4000], ["2:3", 4000, 6000], ["4:3", 4000, 3000], ["square", 5000, 5000], ["panorama 3:1", 9000, 3000]];
    for (const [label, pw, ph] of shapes) {
      for (const sheet of [a3p, a3l]) {
        it(`fits a ${label} image on A3 ${sheet.orientation} without distortion`, () => {
          const img = fitImageCm(pw, ph, sheet, 0)!;
          expect(fitsInside(img, sheet, 0)).toBe(true);
          // keeps the shape (within the 0.1 cm rounding)
          expect(Math.abs(img.widthCm / img.heightCm - pw / ph)).toBeLessThan(0.01 * (pw / ph) + 0.01);
          // touches the sheet on at least one axis
          expect(Math.min(sheet.widthCm - img.widthCm, sheet.heightCm - img.heightCm)).toBeLessThan(0.2);
        });
      }
    }
    it("keeps the minimum margin inside the sheet, not outside", () => {
      const img = fitImageCm(6000, 4000, a3l, 2)!;
      expect(fitsInside(img, a3l, 2)).toBe(true);
      const cfg = { ...img, borderCm: 2, quantity: 1, sheet: a3l };
      expect(sheetSizeCm(cfg)).toEqual({ widthCm: 42, heightCm: 29.7 });
      const m = marginsCm(cfg);
      expect(m.x).toBeGreaterThanOrEqual(2);
      expect(m.y).toBeGreaterThanOrEqual(2);
    });
    it("prices on the fixed sheet, so a margin never adds cost", () => {
      const none = pricePaperLine({ ...fitImageCm(6000, 4000, a3l, 0)!, borderCm: 0, quantity: 1, sheet: a3l }, paper);
      const wide = pricePaperLine({ ...fitImageCm(6000, 4000, a3l, 5)!, borderCm: 5, quantity: 1, sheet: a3l }, paper);
      const q = quotePaperPrint({ paper, widthCm: 42, heightCm: 29.7, quantity: 1 });
      expect(none.ok && none.unitSGD).toBe(q.ok ? q.perPrintCharged : -1);
      expect(wide.ok && wide.unitSGD).toBe(none.ok ? none.unitSGD : -2);
    });
    it("returns no fit when the margin leaves no room", () => {
      expect(fitImageCm(6000, 4000, standardSheet("A4", "portrait"), 15)).toBeNull();
    });
    it("decides courier on the sheet", () => {
      const a1 = standardSheet("A1", "landscape");
      expect(paperDeliveryQuote([{ widthCm: 80, heightCm: 50, borderCm: 0, sheet: a1 }]).shortCm).toBe(59.4);
    });
    it("describes sheet, image and margin for the studio", () => {
      const d = describePaperOrder({ widthCm: 38, heightCm: 25.3, borderCm: 2, quantity: 1, sheet: a3l }, "Photo Rag", 300);
      expect(d).toBe("A3 landscape sheet (42 × 29.7 cm), min 2 cm margin · image 38 × 25.3 cm, centred · Photo Rag · 300 PPI");
    });
  });
});

describe("deeper bottom border", () => {
  it("fit sizing: adds the deeper bottom to the sheet height only", () => {
    const cfg = { widthCm: 40, heightCm: 30, borderCm: 2, bottomCm: 6, quantity: 1 };
    expect(sheetSizeCm(cfg)).toEqual({ widthCm: 44, heightCm: 38 });
    expect(marginsCm(cfg)).toMatchObject({ x: 2, top: 2, bottom: 6 });
    expect(borderText(cfg)).toBe("2 cm white border, 6 cm at the bottom (44 × 38 cm sheet)");
  });
  it("is ignored when not deeper than the border", () => {
    const cfg = { widthCm: 40, heightCm: 30, borderCm: 5, bottomCm: 3, quantity: 1 };
    expect(sheetSizeCm(cfg)).toEqual({ widthCm: 50, heightCm: 40 });
    expect(borderText(cfg)).toBe("5 cm white border (50 × 40 cm sheet)");
  });
  it("works with no side border", () => {
    const cfg = { widthCm: 40, heightCm: 30, borderCm: 0, bottomCm: 5, quantity: 1 };
    expect(sheetSizeCm(cfg)).toEqual({ widthCm: 40, heightCm: 35 });
    expect(borderText(cfg)).toBe("5 cm white border at the bottom only (40 × 35 cm sheet)");
  });
  it("costs more than an even border, priced on the sheet", () => {
    const even = pricePaperLine({ widthCm: 40, heightCm: 30, borderCm: 2, quantity: 1 }, paper);
    const deep = pricePaperLine({ widthCm: 40, heightCm: 30, borderCm: 2, bottomCm: 8, quantity: 1 }, paper);
    expect(even.ok && deep.ok && deep.unitSGD > even.unitSGD).toBe(true);
  });
  it("standard sizing: keeps the bottom margin deeper, same sheet and price", () => {
    const sheet = standardSheet("A3", "portrait");
    const fit = fitImageCm(3000, 2000, sheet, 2, 7)!;
    const cfg = { ...fit, borderCm: 2, bottomCm: 7, quantity: 1, sheet };
    const m = marginsCm(cfg);
    expect(Math.abs(m.bottom - m.top - 5)).toBeLessThanOrEqual(0.11);
    expect(m.top).toBeGreaterThanOrEqual(2);
    expect(m.x).toBeGreaterThanOrEqual(2);
    expect(fit.heightCm).toBeLessThanOrEqual(42 - 2 - 7);
    const even = pricePaperLine({ ...fitImageCm(3000, 2000, sheet, 2)!, borderCm: 2, quantity: 1, sheet }, paper);
    const deep = pricePaperLine(cfg, paper);
    expect(even.ok && deep.ok && even.unitSGD === deep.unitSGD).toBe(true);
    expect(borderText(cfg)).toBe("A3 portrait sheet (29.7 × 42 cm), min 2 cm margin, 7 cm at the bottom");
  });
});

describe("framing quote preferences", () => {
  it("keeps known answers and describes them", () => {
    const p = cleanFramingPrefs({ frame: "natural", mat: "white", glazing: "antireflection", notes: "  For a hallway, about S$200  " });
    expect(p).toEqual({ frame: "natural", mat: "white", glazing: "antireflection", notes: "For a hallway, about S$200" });
    expect(describeFramingPrefs(p)).toBe("Frame: Natural wood · Mat: White · Glazing: Anti-reflection · Notes: For a hallway, about S$200");
  });
  it("turns unknown or missing answers into Help me choose", () => {
    const p = cleanFramingPrefs({ frame: "gold-leaf", glazing: 3 });
    expect(describeFramingPrefs(p)).toBe("Frame: Help me choose · Mat: Help me choose · Glazing: Help me choose");
    expect(cleanFramingPrefs(null).frame).toBe("help");
  });
  it("caps the note", () => {
    expect(cleanFramingPrefs({ notes: "x".repeat(900) }).notes.length).toBe(500);
  });
});

describe("framing summary", () => {
  it("lists chosen options", () => {
    expect(framingSummary({ frame: "black", mat: "offwhite", glazing: "antireflection" })).toBe("Black frame · Off-white mat · Anti-reflection glazing");
    expect(framingSummary({ frame: "natural", mat: "none", glazing: "clear" })).toBe("Natural wood frame · No mat · Clear acrylic glazing");
  });
  it("groups Help me choose answers", () => {
    expect(framingSummary({ frame: "black", mat: "help", glazing: "help" })).toBe("Black frame · we'll advise on mat and glazing");
    expect(framingSummary({ frame: "help", mat: "help", glazing: "help" })).toBe("We'll advise on frame, mat and glazing");
  });
});
