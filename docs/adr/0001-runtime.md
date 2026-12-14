# 0001. Keep the Workers runtime

Status: Accepted

Native Cloudflare deployment is mandatory. Use Hono and Workers APIs in the application. Keep Miniflare for local D1, R2 and Durable Objects until direct workerd hosting can provide equivalent persistence, alarms and bindings. Keep cron dispatch in the self-hosted launcher.

Use Bun for dependency management and scripts with `bun.lock` as the only package lock. Keep Node.js 22 for the existing tools and launcher. Run Vitest with `bun run test`. Bun does not replace workerd. Pin compatible Wrangler and Miniflare releases because Docker exports Wrangler's runtime options.
