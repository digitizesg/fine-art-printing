import { describe, it, expect } from "vitest";
import { shopDeliveryQuote, shopDeliverySGD, normaliseShopDelivery } from "../src/lib/shop-delivery";

describe("shop delivery matches the order pages", () => {
  it("paper-only orders pay the paper rates", () => {
    const q = shopDeliveryQuote([{ substrate: "paper", widthCm: 40, heightCm: 50, borderCm: 2 }]);
    expect(q.courierSGD).toBe(15);
    expect(q.scheduledSGD).toBe(30);
  });
  it("anything with canvas pays the canvas rates", () => {
    const q = shopDeliveryQuote([
      { substrate: "paper", widthCm: 30, heightCm: 40 },
      { substrate: "canvas", widthCm: 60, heightCm: 40, finishing: "1in" },
    ]);
    expect(q.courierSGD).toBe(20);
    expect(q.scheduledSGD).toBe(50);
  });
  it("stretched canvas over 75 cm can't go by courier; rolled can up to 110 cm short side", () => {
    expect(shopDeliveryQuote([{ substrate: "canvas", widthCm: 90, heightCm: 60, finishing: "1.5in" }]).courierSGD).toBeNull();
    expect(shopDeliveryQuote([{ substrate: "canvas", widthCm: 150, heightCm: 100, finishing: "none" }]).courierSGD).toBe(20);
    expect(shopDeliveryQuote([{ substrate: "canvas", widthCm: 73, heightCm: 50, finishing: "float" }]).courierSGD).toBeNull(); // 77 cm with the frame
  });
  it("oversized pieces are S$90 scheduled", () => {
    const q = shopDeliveryQuote([{ substrate: "paper", widthCm: 240, heightCm: 100 }]);
    expect(q.oversized).toBe(true);
    expect(shopDeliverySGD(q, "scheduled")).toBe(90);
  });
  it("old carts' 'local' means scheduled", () => {
    expect(normaliseShopDelivery("local")).toBe("scheduled");
    expect(normaliseShopDelivery("nonsense")).toBe("self");
  });
});
