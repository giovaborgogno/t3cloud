# threadcloud landing

Next.js App Router workspace with strict TypeScript and Bun. The build exports a static site. `app/cloud.tsx` has the cloud and computer characters, `app/live.tsx` moves their eyes, and `app/wall.tsx` and `app/dots.tsx` draw on canvas. The server's sign-in page uses `clouds.png`, `computers.png` and `desk.png` from `public/`.

## Develop

From the repository root, run `bun install --frozen-lockfile` and `bun run --cwd apps/landing dev`. Run `bun run --cwd apps/landing typecheck` to check the landing. For a static build, run `bun run --cwd apps/landing build`. Files go to `apps/landing/out`.

## Deploy on Vercel

1. Select **Next.js** and set **Root Directory** to `apps/landing`. Include files outside the root directory for the shared Bun lockfile.

Canonical links, social cards, robots.txt and sitemap.xml use the Vercel production domain. Set `SITE_URL` to an absolute HTTPS URL to override it. Preview builds include a noindex directive.

## Visits

Vercel Web Analytics counts visits, countries and referrers without cookies. Clicks that leave for Railway or GitHub count as visits to `/go/railway` and `/go/github`, because the Hobby plan has no custom events. Those pages don't exist.
