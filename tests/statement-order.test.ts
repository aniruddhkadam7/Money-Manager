import { describe, expect, it } from "vitest";
import { inOrder, madeAt } from "@/components/statements/use-statement-checks";

// Two statements of one account ending the same day: one downloaded in the morning, one in the evening.
const morning = { id: "morning", periodEnd: "2026-12-01", uploadedAt: "2026-12-01T09:20:00Z", filename: "2026-12-01-02-50-02-Account_01 Dec 2026-01 Dec 2026_XX2018.pdf" };
const evening = { id: "evening", periodEnd: "2026-12-01", uploadedAt: "2026-12-01T15:19:00Z", filename: "2026-12-01-08-48-57-Account_29 Nov 2026-01 Dec 2026_XX2018.pdf" };
const before = { id: "before", periodEnd: "2026-11-29", uploadedAt: "2026-12-01T20:00:00Z", filename: "statement.pdf" };
// The morning one has 1 transaction on 1 Dec; the evening one has those and 3 more.
const onLastDay = (i: { id: string }) => ({ morning: 1, evening: 4, before: 5 })[i.id] ?? 0;
const last = (xs: { id: string }[]) => xs.at(-1)!.id;

describe("which statement's closing balance counts", () => {
  it("the one ending latest, whatever order they were uploaded in", () => {
    expect(inOrder([evening, before], onLastDay).map((i) => i.id)).toEqual(["before", "evening"]);
  });

  it("for two ending the same day: the later snapshot, even when it was uploaded first", () => {
    const eveningUploadedFirst = { ...evening, uploadedAt: "2026-12-01T08:00:00Z" };
    expect(last(inOrder([eveningUploadedFirst, morning], onLastDay))).toBe("evening");
    expect(last(inOrder([morning, eveningUploadedFirst], onLastDay))).toBe("evening");
  });

  it("then by when the bank made the file, then by upload time", () => {
    const same = () => 2;
    const eveningUploadedFirst = { ...evening, uploadedAt: "2026-12-01T08:00:00Z" };
    expect(last(inOrder([eveningUploadedFirst, morning], same))).toBe("evening");
    const a = { id: "a", periodEnd: "2026-12-01", uploadedAt: "2026-12-01T10:00:00Z", filename: "x.pdf" };
    const b = { id: "b", periodEnd: "2026-12-01", uploadedAt: "2026-12-01T11:00:00Z", filename: "y.pdf" };
    expect(last(inOrder([b, a], same))).toBe("b");
  });

  it("reads when Kotak made a statement from its file name", () => {
    expect(madeAt(evening.filename)).toBe("2026-12-01T08:48:57");
    expect(madeAt("94XXXXXXXXXXX767.pdf")).toBe("");
  });
});
