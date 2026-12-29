import { describe, expect, it, vi } from "vitest";
import {
  fakeCrewmate,
  fakeCrewTimersEachTest,
  reboot,
  tick,
} from "../../../tests/helpers/crewHarness";
import { APPROVED, approved, cleanFacts } from "../../../tests/helpers/crewHarnessGit";
import { ForgeWriteError, type MergeAnswer, unconfirmedMerge } from "../forge";
import { TaskService } from "../tasks/taskService";
import { createChangeDelivery } from "./changeDelivery";
import { KeptApproval } from "./keptApproval";

// Integration budget (docs/test-cohorts.md): 192 sequences, each on a fresh kept merge fixture,
// fastest of three Mac runs 39.2 s on a loaded host; five times, rounded up to a whole 5 s, is 200 s.

// This file chains real git and is not about the utility-QoS clamp, so what
// the product spawns runs at this run's own priority (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

fakeCrewTimersEachTest();

// Intent: outside issue #2354. A required merge train takes a second request after the direct
// one is refused. The rule, in one sentence: under the captain's kept approval, the train
// request never leaves once the approval is withdrawn, and one that left is never sent again
// at that version unless the host's own answer says it took nothing, whatever later happens,
// restarts included.
//
// Bounded check: both kinds of pull request, the approval standing or withdrawn between the two
// requests, every end of a train request that leaves, and every sequence of two later events, run on
// the real settle owners over a stand-in forge that sends twice. A bounded check rather than a
// spec check: these orders are few enough to run on the real code itself.

const ANSWERS = [
  "queued",
  "unconfirmed",
  "refused",
  "the app quits before the answer",
  "the app quits before it saves the queued answer",
] as const;
type Answer = (typeof ANSWERS)[number];
const EVENTS = [
  "nothing",
  "the app restarts",
  "the host cannot be read",
  "its merge lands",
] as const;
type Event = (typeof EVENTS)[number];

/** Waits for a run whose unreadable host is retried on the fake clock. */
async function finish(running: Promise<void>): Promise<void> {
  let done = false;
  const ended = running.finally(() => {
    done = true;
  });
  while (!done) await tick();
  await ended;
}

async function run(referenced: boolean, withdrawn: boolean, answer: Answer, events: Event[]) {
  const h = await approved({ referenced });
  let supervisor = h.supervisor;
  const sent: string[] = [];
  h.forge.mergeSendsAgain = true;
  h.forge.hostQueue = true;
  h.forge.putIn = async (_change, head, _way, beforeSend): Promise<MergeAnswer> => {
    // The direct request was refused; the approval may end while the host's settings are read.
    if (withdrawn) supervisor.withdrawMergeApproval(h.taskId);
    beforeSend?.();
    sent.push(head);
    if (answer === "refused") throw new ForgeWriteError("failed", "refused", "405 Not Allowed");
    if (answer === "unconfirmed") return unconfirmedMerge("GitLab did not confirm the train");
    // Only the first send goes unanswered: a second one must end, so the rule reports it.
    if (answer === "the app quits before the answer" && sent.length === 1)
      return new Promise<never>(() => {});
    h.forge.inQueue = true;
    return { queued: true };
  };
  const restart = async (quit: boolean) => {
    // A quit leaves the send unanswered, so nothing of the old run is waited for.
    if (!quit) await supervisor.disposeAll();
    const tasks = new TaskService({ db: h.db, strict: true });
    const delivery = createChangeDelivery({
      tasks,
      repos: h.repos,
      forgeFor: () => h.forge,
      validateRange: async () => {},
      lineageFacts: async () => cleanFacts,
    });
    const resumed = fakeCrewmate();
    supervisor = reboot(
      { paths: h.paths, db: h.db, workspace: h.workspace },
      vi.fn(async () => resumed),
      {
        repos: h.repos,
        tasks,
        mergePullRequest: (id, guard, beforeDispatch) =>
          delivery.merges.merge(id, guard, beforeDispatch),
        mergeReview: (id, reviewId, guard) => delivery.reviews.mergeReview(id, reviewId, guard),
        reviewGate: (id, reviewId) => delivery.reviews.reviewGate(id, reviewId),
        readPull: (id, number, mergeTask, place) =>
          delivery.merges.pullState(id, number, mergeTask, place),
      },
    );
    supervisor.setFirstmateHooks({ notifyOp: vi.fn(), retryConverse: vi.fn() });
  };
  const unsaved = answer === "the app quits before it saves the queued answer" && !withdrawn;
  // The app stops between the host's answer and the write that records it.
  const stopped = unsaved
    ? vi.spyOn(KeptApproval.prototype, "afterAttempt").mockReturnValueOnce(undefined)
    : undefined;
  supervisor.cardActions.act(h.card.id, "merge");
  const quit = unsaved || (answer === "the app quits before the answer" && !withdrawn);
  await vi.waitFor(() => {
    const now = h.authorization();
    if (withdrawn) expect(now?.status).toBe("revoked");
    else if (stopped) expect(stopped).toHaveBeenCalled();
    else if (quit) expect(sent).toHaveLength(1);
    else if (answer === "refused") expect(sent).toHaveLength(1);
    else expect(now?.waiting).toBeDefined();
  });
  await tick();
  // What the approval keeps once the host has answered, or once the send has left.
  const marked = h.authorization()?.attempt?.unconfirmed === true;
  h.crewmate.finishPrompt();
  await tick();
  stopped?.mockRestore();
  if (quit) await restart(true);
  for (const event of events) {
    if (event === "the app restarts") await restart(false);
    if (event === "the host cannot be read") h.forge.unreadable.add(7);
    if (event === "its merge lands") h.forge.merged = true;
    await finish(supervisor.settling.kept.runMergeAuthorization(h.taskId));
    h.forge.unreadable.delete(7);
  }
  await supervisor.disposeAll();
  return { sent, marked };
}

describe("a kept merge whose train request left (bounded check, #2354)", () => {
  it("is never sent after a withdrawal, nor sent again unless the host took nothing", async () => {
    const broken: string[] = [];
    let cases = 0;
    // A withdrawn approval sends nothing, so no answer of the host is ever heard.
    for (const referenced of [false, true])
      for (const withdrawn of [false, true])
        for (const answer of withdrawn ? ANSWERS.slice(0, 1) : ANSWERS)
          for (const first of EVENTS)
            for (const second of EVENTS) {
              cases++;
              const { sent, marked } = await run(referenced, withdrawn, answer, [first, second]);
              const name = `${referenced ? "numbered" : "own"}, ${withdrawn ? "withdrawn" : "standing"}, ${answer}, ${first} / ${second}`;
              if (withdrawn) {
                if (sent.length !== 0) broken.push(`${name}: sent ${sent.length} times`);
                continue;
              }
              if (answer === "refused") {
                if (marked) broken.push(`${name}: kept as unconfirmed after a refusal`);
              } else if (sent.length !== 1 || sent[0] !== APPROVED) {
                broken.push(`${name}: sent ${sent.length} times`);
              }
            }
    expect(cases).toBe(192);
    expect(broken).toEqual([]);
  }, 200_000);
});
