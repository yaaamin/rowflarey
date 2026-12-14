# Bound web and REST queries

Status: Planned
Phase: 4
Blocked by: 06

Replace complete ID collection in `base/store.ts` and `api-v1.ts`. Cover stable ordering, filter formulas, deferred counts, grouped windows and sparse jumps. Preserve public offsets. Compare typed projections with the existing query plan and document write cost, storage and CPU. Record a decision on single-object feasibility before advertising scale.
