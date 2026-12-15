import { expect, it } from "vitest";
import { relativeTime } from "../../src/web/notifications";

it("describes recent times briefly", () => {
  const now = Date.UTC(2026, 0, 2, 12);
  expect(relativeTime(now - 10_000, now)).toBe("just now");
  expect(relativeTime(now - 5 * 60_000, now)).toBe("5 min ago");
  expect(relativeTime(now - 3 * 3_600_000, now)).toBe("3 h ago");
  expect(relativeTime(now - 3 * 86_400_000, now)).not.toMatch(/ago$/);
});
