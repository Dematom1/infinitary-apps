import { checkSnapshotSummary } from "@shared/checkSnapshot";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GitLabForge } from "../src/core/forge/providers/gitlab/gitlabForge";
import {
  GITLAB_STUB_KEY,
  GITLAB_STUB_PROJECT,
  type GitLabStub,
  startGitLabStub,
} from "./e2e/gitlabStub";
import { type FakeForge, insertDirectPrTask, setup } from "./helpers/prCiHarness";

// Integration cohort (docs/test-cohorts.md): a real `git init` for the task's
// project at the run's own priority, as in src/core/orchestrator/mergeReviews.test.ts.
vi.mock("../src/core/utilityQos", async (importOriginal) =>
  (await import("./helpers/unclampedQos")).unclampedQos(importOriginal),
);

const HEAD = "4f1c2a9e8b7d6c5f4e3d2c1b0a9f8e7d6c5b4a39";

// A user's report on a self-hosted GitLab: a merge request from a branch in
// the same project, a project that intentionally has no hosted CI, and a
// head-bound absence declaration refused as a fork. Expected: "accept a valid
// head-bound absence declaration for a verified same-project merge request,
// while continuing to reject forks and unknown identity" - the forge's own
// test pins which merge requests it names as the project's.
describe("a same-project GitLab merge request, through the real GitLab forge and its stand-in", () => {
  let gitlab: GitLabStub | undefined;
  afterEach(async () => {
    await gitlab?.close();
    gitlab = undefined;
  });

  it("stores a head-bound absence declaration by number and for the task's own, and the merge card's gate passes", async () => {
    const branch = "fm/task-ab12cd34";
    const host = "gitlab.example.com";
    gitlab = await startGitLabStub(host);
    gitlab.headOf((name) => {
      if (name !== branch) throw new Error(`no branch ${name}`);
      return HEAD;
    });
    gitlab.setPipelines([]);
    const split = GITLAB_STUB_PROJECT.lastIndexOf("/");
    const forge = new GitLabForge(
      {
        kind: "gitlab",
        host,
        owner: GITLAB_STUB_PROJECT.slice(0, split),
        name: GITLAB_STUB_PROJECT.slice(split + 1),
        dir: "/r",
      },
      { token: async () => GITLAB_STUB_KEY, apiBaseUrl: gitlab.url },
    );
    const { service, tasks, repos } = setup({
      forgeFor: () => forge as unknown as FakeForge,
      knownHosts: () => [{ host, kind: "gitlab" }],
    });
    await insertDirectPrTask(tasks, repos, { branch });
    const task = tasks.get("ab12cd34");
    if (!task?.repoId) throw new Error("the task was not seeded");
    repos.configure(task.repoId, {
      origin: `https://${host}/${GITLAB_STUB_PROJECT}.git`,
    });
    const opened = await forge.openChange({ branch, title: "fix: the meter", body: "Why" });
    const absentChecks = {
      headSha: HEAD,
      evidence:
        "The project has no pipeline configuration; GitLab lists no pipeline for this head.",
      localGate: "The project's local checks passed at this version.",
    };

    expect(
      await service.checkTool.checkForCrew(task.id, { pull: opened.number, absentChecks }),
    ).toContain("Absence evidence stored for this version.");
    expect(await service.checkTool.checkForCrew(task.id, { absentChecks })).toContain(
      "Absence evidence stored for this version.",
    );
    const reviews = tasks.get(task.id)?.delivery?.mergeReviews ?? [];
    expect(reviews.map((review) => review.absentChecks?.headSha)).toEqual([HEAD, HEAD]);
    for (const review of reviews)
      expect(await service.reviews.reviewGate(task.id, review.id)).toBeUndefined();
  });
});

describe("merging a checked GitLab request", () => {
  let gitlab: GitLabStub | undefined;
  afterEach(async () => {
    await gitlab?.close();
    gitlab = undefined;
  });

  async function openRequest(gitlab: GitLabStub) {
    const branch = "fm/task-ab12cd34";
    gitlab.headOf((name) => {
      if (name !== branch) throw new Error(`no branch ${name}`);
      return HEAD;
    });
    const split = GITLAB_STUB_PROJECT.lastIndexOf("/");
    const forge = new GitLabForge(
      {
        kind: "gitlab",
        host: "gitlab.com",
        owner: GITLAB_STUB_PROJECT.slice(0, split),
        name: GITLAB_STUB_PROJECT.slice(split + 1),
        dir: "/r",
      },
      {
        token: async () => GITLAB_STUB_KEY,
        apiBaseUrl: gitlab.url,
      },
    );
    const { service, tasks, repos } = setup({ forgeFor: () => forge as unknown as FakeForge });
    await insertDirectPrTask(tasks, repos, { branch });
    const task = tasks.get("ab12cd34");
    if (!task?.repoId) throw new Error("the task was not seeded");
    repos.configure(task.repoId, { origin: `https://gitlab.com/${GITLAB_STUB_PROJECT}.git` });
    const change = await forge.openChange({
      branch,
      title: "fix: the meter reads on time",
      body: "Why",
    });
    return { service, tasks, task, change };
  }

  it.each(["merged", "removed"] as const)(
    "#2354: an approved request waits on a required merge train until %s, without resending",
    async (outcome) => {
      gitlab = await startGitLabStub("gitlab.com");
      gitlab.requireMergeTrain();
      const { service, task, change } = await openRequest(gitlab);
      await service.checkTool.checkForCrew(task.id);
      const approval = {
        head: HEAD,
        prNumber: change.number,
        unattended: true,
        beforeDispatch: () => undefined,
      };
      const sent = await service.merges.merge(task.id, approval);
      expect(sent).toMatchObject({ ok: false, stop: "host-queue", queued: { head: HEAD } });
      if (!sent.queued) throw new Error(sent.text);
      const waiting = { ...approval, handed: () => ({ answered: false, removed: false }) };
      expect(await service.merges.merge(task.id, waiting)).toMatchObject({ stop: "host-queue" });
      gitlab.finishTrain(sent.queued.number, outcome);
      expect(await service.merges.merge(task.id, waiting)).toMatchObject(
        outcome === "merged"
          ? { ok: true, receipt: { head: HEAD } }
          : { ok: false, stop: "host-removed" },
      );
      expect(gitlab.requests().filter((call) => call.endsWith("/merge"))).toHaveLength(2);
    },
  );

  // Intent: INA-7's review of #2354: a request GitLab is merging is neither closed nor sent again.
  it("#2354: waits on a request its train holds locked", async () => {
    gitlab = await startGitLabStub("gitlab.com");
    gitlab.requireMergeTrain();
    const { service, task, change } = await openRequest(gitlab);
    await service.checkTool.checkForCrew(task.id);
    const approval = {
      head: HEAD,
      prNumber: change.number,
      unattended: true,
      beforeDispatch: () => undefined,
    };
    const sent = await service.merges.merge(task.id, approval);
    if (!sent.queued) throw new Error(sent.text);
    gitlab.lockTrain(sent.queued.number);
    const waiting = { ...approval, handed: () => ({ answered: false, removed: false }) };
    expect(await service.merges.merge(task.id, waiting)).toMatchObject({ stop: "host-queue" });
    expect(gitlab.requests().filter((call) => call.endsWith("/merge"))).toHaveLength(2);
  });

  // Intent: docs/delivery-rigor.md, the last look runs right before each merge request leaves.
  it("#2354: sends nothing to the train once the approval ends after the direct refusal", async () => {
    gitlab = await startGitLabStub("gitlab.com");
    gitlab.requireMergeTrain();
    const { service, task, change } = await openRequest(gitlab);
    await service.checkTool.checkForCrew(task.id);
    let looks = 0;
    const answer = await service.merges.merge(task.id, {
      head: HEAD,
      prNumber: change.number,
      unattended: true,
      beforeDispatch: () => (++looks > 1 ? "its approval ended" : undefined),
    });
    expect(answer).toMatchObject({ ok: false, text: expect.stringContaining("approval ended") });
    expect(gitlab.requests().filter((call) => call.endsWith("/merge"))).toHaveLength(1);
  });

  it("INF-4557: reads passed, names the job as allowed to fail, and merges", async () => {
    gitlab = await startGitLabStub("gitlab.com");
    gitlab.setPipelines([
      {
        status: "success",
        jobs: [
          { name: "test", status: "success" },
          { name: "lint", status: "failed", allow_failure: true },
        ],
      },
    ]);
    const { service, tasks, task } = await openRequest(gitlab);
    const said = await service.checkTool.checkForCrew(task.id);
    expect(said).toContain("- lint: completed / failed, allowed to fail, so it holds nothing");
    const delivery = tasks.get(task.id)?.delivery;
    expect(delivery?.ciWatch).toBeUndefined();
    if (!delivery?.checks) throw new Error("the checks were not recorded");
    expect(checkSnapshotSummary(delivery.checks)).toMatchObject({
      overall: "green",
      words: "2 passed · 1 allowed to fail",
    });
    expect(await service.checks.readForOffer(task.id)).toEqual({
      overall: "green",
      recorded: true,
    });
    expect((await service.merges.merge(task.id)).ok).toBe(true);
    expect(gitlab.merges()).toHaveLength(1);
  });
});
