# 0007. Detect conflicts and resume synchronization

Status: Accepted

Record the new revision and ordered change event in the same base transaction as the mutation. Publish after commit. Require sufficient prior cell versions or original values to prove disjoint edits before merging. Return a structured conflict if a touched value changed or the evidence expired. Apply the same rule to undo.

Resume WebSockets with a bounded change sequence. Reauthorize replay. If history expired or permissions changed, discard affected cache entries and refresh authorized windows. Keep the durable audit log independent of this retention period. SQLite remains authoritative.
