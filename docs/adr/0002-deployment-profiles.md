# 0002. Separate deployment guarantees

Status: Accepted

Support native Cloudflare and simple self-hosting with the same Worker bundle. Keep infrastructure-specific configuration, scheduling and file storage outside business operations. Support native or emulated R2 and optional S3-compatible external stores only.

Local persistence cannot safely support arbitrary replica counts. Qualify active-passive recovery separately before offering the [high availability profile](../deployment-profiles.md). Do not require distributed services for a single-server installation.
