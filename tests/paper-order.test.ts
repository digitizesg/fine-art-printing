import { describe, expect, it } from "vitest";
import { quotePaperPrint } from "../src/data/pricing/paper";
import { cleanBorderCm, describePaperOrder, imageLimitsCm, paperDeliveryQuote, pricePaperCart, pricePaperLine, sheetSizeCm } from "../src/lib/paper-order";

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
    expect(paperDeliveryQuote([{ widthCm: 100, heightCm: 150, borderCm: 5 }]).courierSGD).toBe(20);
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
});
