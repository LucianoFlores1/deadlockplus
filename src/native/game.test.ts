import { describe, expect, it } from "vitest";
import { parseLogStamp } from "./game";

describe("parseLogStamp", () => {
  it("interpreta la marca del log en hora local del año actual", () => {
    const now = new Date(2026, 10, 13, 19, 0, 0);
    expect(parseLogStamp("11/13 18:57:18", now)).toBe(new Date(2026, 10, 13, 18, 57, 18).getTime());
  });

  it("una marca de diciembre leída en enero es del año anterior", () => {
    const now = new Date(2027, 0, 1, 0, 5, 0);
    expect(parseLogStamp("12/31 23:58:00", now)).toBe(new Date(2026, 11, 31, 23, 58, 0).getTime());
  });

  it("devuelve null si no hay marca o está mal formada", () => {
    expect(parseLogStamp(null)).toBeNull();
    expect(parseLogStamp("ayer")).toBeNull();
  });
});