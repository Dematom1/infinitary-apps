# The kept merge train check's budget

This row belongs to the table of budgets in `docs/test-cohorts.md`.

| File | Depends on | Budget |
| --- | --- | --- |
| `src/core/orchestrator/settleOwners.keptMergeTrain.bounded.test.ts` | real git in the kept merge fixture's project folder for each of the bounded check's 192 sequences, at the run's own priority | 200 s for its one case (Mac fastest 39.2 s, on a loaded host) |
