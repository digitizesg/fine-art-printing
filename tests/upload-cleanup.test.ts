import { describe, it, expect } from "vitest";
import { protectedFolders, shouldDelete } from "../src/lib/upload-cleanup";

const now = new Date("2027-01-20T00:00:00Z");
const daysAgo = (d: number) => new Date(now.getTime() - d * 86400000).toISOString();
const A = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
const lines = (g: string) => [{ upload: { filePath: `${g}/original.jpg`, previewPath: `${g}/preview.jpg` } }, { kind: "service" }];

describe("upload cleanup", () => {
  it("never deletes files in a paid order, however old", () => {
    const keep = protectedFolders([{ status: "paid", created_at: daysAgo(400), line_items: lines(A) }], now);
    expect(shouldDelete(A, daysAgo(400), keep, now)).toBe(false);
  });
  it("protects a recent pending order, not an old one or an abandoned one", () => {
    expect(protectedFolders([{ status: "pending", created_at: daysAgo(1), line_items: lines(A) }], now).has(A)).toBe(true);
    expect(protectedFolders([{ status: "pending", created_at: daysAgo(3), line_items: lines(A) }], now).has(A)).toBe(false);
    expect(protectedFolders([{ status: "abandoned", created_at: daysAgo(1), line_items: lines(A) }], now).has(A)).toBe(false);
  });
  it("deletes unclaimed uploads only after 7 days", () => {
    const keep = new Set<string>();
    expect(shouldDelete(B, daysAgo(6), keep, now)).toBe(false);
    expect(shouldDelete(B, daysAgo(8), keep, now)).toBe(true);
    expect(shouldDelete(B, null, keep, now)).toBe(false);
  });
  it("keeps a file if any live order uses it, even when another order for it was abandoned", () => {
    const keep = protectedFolders(
      [
        { status: "abandoned", created_at: daysAgo(10), line_items: lines(A) },
        { status: "paid", created_at: daysAgo(9), line_items: lines(A) },
      ],
      now,
    );
    expect(shouldDelete(A, daysAgo(10), keep, now)).toBe(false);
  });
});
