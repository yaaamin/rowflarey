# 0010. Separate infrastructure recovery and portable export

Status: Accepted

Storage snapshots support same-profile recovery. A logical archive must restore across Cloudflare and self-hosting. Include a versioned manifest, checksums, metadata, memberships, schema, records, links, views, dashboards, jobs, automations and attachments. Protect credentials with separately recoverable keys. Do not include live session credentials.

Coordinate a write pause or verified consistent checkpoints across D1, bases and file references. Abort an inconsistent capture. Restore into isolation with triggers, email and outbound calls disabled. Verify counts, references, permissions, decryption and attachment checksums before promotion. Measure recovery against [profile targets](../deployment-profiles.md).
