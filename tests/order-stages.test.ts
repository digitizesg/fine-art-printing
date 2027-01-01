import { describe, expect, it } from "vitest";
import { STAGES, EMAIL_BY_DEFAULT, hasCustomerEmail, parseHistory, stageEmailContent, formatDeliveryDate } from "../src/lib/order-stages";

const base = { reference: "FAP-2027-0001", customerName: "Sam Tan", studioAddress: "120 Lower Delta Road", studioHours: "Mon–Fri 10am–6pm", whatsapp: "+65 8875 3330", reviewUrl: "https://example.com/review" };

describe("order stages", () => {
  it("has an email for every stage except new and proof approved", () => {
    for (const s of STAGES) expect(stageEmailContent({ ...base, stage: s }) !== null).toBe(hasCustomerEmail(s));
    expect(hasCustomerEmail("new")).toBe(false);
    expect(hasCustomerEmail("proof_approved")).toBe(false);
  });
  it("only pre-ticks emails for stages that have one", () => {
    for (const s of EMAIL_BY_DEFAULT) expect(hasCustomerEmail(s)).toBe(true);
  });
  it("greets by first name and includes the reference", () => {
    const c = stageEmailContent({ ...base, stage: "ready" })!;
    expect(c.paragraphs[0]).toBe("Hi Sam,");
    expect(c.subject).toContain("FAP-2027-0001");
    expect(c.details).toContainEqual(["Studio", "120 Lower Delta Road"]);
  });
  it("adds tracking and delivery date only when given", () => {
    expect(stageEmailContent({ ...base, stage: "dispatched" })!.details.map((d) => d[0])).not.toContain("Tracking");
    expect(stageEmailContent({ ...base, stage: "dispatched", tracking: "NV123" })!.details).toContainEqual(["Tracking", "NV123"]);
    const booked = stageEmailContent({ ...base, stage: "delivery_booked", deliveryDate: "2027-01-08" })!;
    expect(booked.details).toContainEqual(["Delivery date", "Friday 8 January"]);
  });
  it("falls back to Hello without a name", () => {
    expect(stageEmailContent({ ...base, customerName: null, stage: "completed" })!.paragraphs[0]).toBe("Hello,");
  });
  it("formats dates without time-zone drift", () => {
    expect(formatDeliveryDate("2027-12-31")).toBe("Friday 31 December");
  });
  it("drops unknown history entries", () => {
    expect(parseHistory([{ stage: "ready", at: "x", by: null, emailed: true }, { stage: "bogus" }, null]).length).toBe(1);
    expect(parseHistory(null)).toEqual([]);
  });
});
