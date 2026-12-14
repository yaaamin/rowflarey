# 0009. Persist bounded jobs

Status: Accepted

Use Durable Object alarms for base jobs. Persist progress, cancellation, retry timing and failures. Reserve capacity for edits and prevent maintenance starvation. Small changes stay synchronous. Snapshot bulk selection at submission, then recheck authority and revisions per batch. Report skips and conflicts. Never silently include later matches.

Track dependencies explicitly. Show stale values with progress in the app. Delay dependent automations until values are current. Consistent exports must wait or report that they cannot proceed.

Assume at-least-once execution. Deduplicate internal writes transactionally. Persist external step identities and distinguish uncertain delivery from confirmed failure. Avoid blindly resending email or other irreversible actions. Match AI results to current input revisions and validate output. Keep external AI optional.
