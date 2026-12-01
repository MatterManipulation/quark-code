// A repository's name cut in its middle, as the thread list and the header's
// switcher cut it: the end where names differ stays.
import { expect, test } from "vitest";
import { middleCut } from "../../ui/middle.tsx";

/** Each character drawn one pixel wide. */
const width = (text: string) => text.length;

test("a name cut in its middle keeps the end that tells it apart", () => {
  expect(middleCut("test-3", 10, width)).toBe("test-3");
  expect(middleCut("test-3", 4, width)).toBe("te…3");
  expect(middleCut("service.pay.invoices-requestor", 14, width)).toBe("serv…requestor");
  // Less room than the end: its start goes, never its last letters.
  expect(middleCut("payments-service-3", 10, width)).toBe("…service-3");
  expect(middleCut("payments-service-3", 6, width)).toBe("…ice-3");
});
