import type { NamedCheck } from "./checkNames.ts";
import { type Said, said } from "./i18n/said.ts";

/**
 * What the checks that did not pass say in one line, for every place that says it to a person:
 * the Batches card, a held batch in Settings and a merge card's Batch check. No failed check is
 * called the first unless the host's own times say so, and a cancelled one is never said to have
 * failed, nor to be harmless. `running` is whether other checks still run.
 */
export function checksLead(named: NamedCheck, running = false): Said {
  if ("count" in named) {
    const { count } = named;
    if (named.how === "cancelled") return said("uiChecksNoneFailed", { count });
    if (named.how === "failed") return said("uiChecksFailedCount", { count });
    return said("uiChecksNotPassed", { count });
  }
  const { check, more } = named;
  if (running) return said("uiChecksFailedRunning", { check });
  if (more === 0) return said("uiChecksFailed", { check });
  return more === 1
    ? said("uiChecksFailedFirst", { check })
    : said("uiChecksFailedFirstMore", { check, count: more });
}
