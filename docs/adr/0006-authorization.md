# 0006. Separate account, membership and authority

Status: Accepted

A numeric workspace rank cannot distinguish editing records from editing schema. Use named capability sets and resource restrictions through common domain operations. Apply the same rules to derived reads and direct reads.

Keep account identity when the last membership ends. Give every instance administrator an installation-wide workspace directory and audited self-assignment without implicit record access. Apply [the security model](../security-model.md) to grants, grant expiry, tokens and background identities. Preserve legacy unrestricted access through explicit migration mappings rather than silently changing existing roles.
