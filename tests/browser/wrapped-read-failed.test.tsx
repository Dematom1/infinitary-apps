import * as m from "@shared/i18n/messages.generated";
import type { UsageWrapped, UsageWrappedQuery } from "@shared/usageWrapped";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { type Answer, type FakeBridge, fakeBridge } from "./bridge";
import { seededHome } from "./freshHome";
import { openSize, openWindow } from "./window";

// INF-20929's approved plan, part wrapped-steps: "When a read still fails, the
// view tries once more by itself, then shows a Try again button and a plain
// reason the core gives as a typed fact". The first mate's Wrapped read had
// failed on a long record with no reason shown and no second read for ten minutes.

const DAY = 86_400_000;
/** The words of the record process's own refusal, which the view never shows. */
const REFUSED = "the record reader did not answer in time";

function numbers(query: UsageWrappedQuery): UsageWrapped {
  const at = new Date(2026, 11, 27, 23).getTime();
  const dates = Array.from({ length: 7 }, (_, index) => {
    const day = new Date(at - (6 - index) * DAY);
    return `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`;
  });
  return {
    query,
    since: new Date(2026, 0, 1).getTime(),
    at,
    firstDay: dates[0] as string,
    lastDay: dates[6] as string,
    finished: 7,
    bestDay: 1,
    models: [],
    longestRunDays: 7,
    days: dates.map((date) => ({ date, finished: 1 })),
  };
}

const failed = () => document.querySelector<HTMLElement>("[data-wrapped-failed]");
const retry = () => document.querySelector<HTMLButtonElement>("[data-wrapped-retry]");
const reads = (bridge: FakeBridge) => bridge.requests("inf:usage:wrapped").length;

/** Opens Wrapped at a home whose record process refuses while `refusing` says so. */
async function openWrapped(
  refusing: () => boolean,
  reason: Answer<"inf:usage:wrapped-refusal"> = { reason: null },
): Promise<FakeBridge> {
  const bridge = fakeBridge(await seededHome());
  bridge.answer("inf:usage:wrapped", (query) => {
    if (refusing()) throw new Error(REFUSED);
    return numbers(query);
  });
  bridge.answer("inf:usage:wrapped-refusal", reason);
  await openSize();
  await openWindow(bridge);
  await userEvent.click(page.getByRole("button", { name: "Settings", exact: true }));
  await userEvent.click(page.getByRole("tab", { name: "Usage", exact: true }));
  await expect.poll(() => document.querySelector("[data-usage-wrapped-open]")).not.toBeNull();
  await userEvent.click(document.querySelector("[data-usage-wrapped-open]") as Element);
  return bridge;
}

test("Wrapped reads a failed period once more by itself, then says why and offers Try again, which draws the picture", async () => {
  let refusing = true;
  const bridge = await openWrapped(() => refusing, { reason: "slow" });

  await expect.poll(() => failed()?.dataset.wrappedFailed).toBe("slow");
  const said = failed()?.querySelector('[role="alert"]')?.textContent;
  expect(said).toContain(m.settingsUsageWrappedReadFailed());
  expect(said).toContain(m.settingsUsageWrappedReasonSlow());
  expect(document.body.textContent).not.toContain(REFUSED);
  expect(reads(bridge)).toBe(2);

  // By the keyboard: the button leaves with the failure, and focus stays in the view.
  refusing = false;
  retry()?.focus();
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => document.querySelector("[data-wrapped-shown]")).not.toBeNull();
  expect(failed()).toBeNull();
  expect(reads(bridge)).toBe(3);
  expect(document.activeElement?.closest("[data-wrapped-view]")).not.toBeNull();
  expect(bridge.unanswered).toEqual([]);
});

test("a read that fails once draws the picture on the view's own second read, with nothing said", async () => {
  let refusals = 1;
  const bridge = await openWrapped(() => refusals-- > 0);
  await expect.poll(() => document.querySelector("[data-wrapped-shown]")).not.toBeNull();
  expect(reads(bridge)).toBe(2);
  expect(failed()).toBeNull();
  expect(bridge.requests("inf:usage:wrapped-refusal")).toEqual([]);
});

test("a first mate too old to say why leaves the reason out and still offers Try again", async () => {
  const bridge = await openWrapped(
    () => true,
    () => {
      throw new Error("Unknown channel");
    },
  );
  await expect.poll(() => bridge.requests("inf:usage:wrapped-refusal").length).toBe(1);
  await expect.poll(retry).not.toBeNull();
  expect(failed()?.querySelector('[role="alert"]')?.textContent).toBe(
    m.settingsUsageWrappedReadFailed(),
  );
});
