# t3cloud landing

Next.js App Router workspace with strict TypeScript and Bun. The build exports a static site with a scroll-driven walkthrough. The page submits access requests directly to Formspree.

## Develop

From the repository root, run `bun install --frozen-lockfile` and `bun run --cwd apps/landing dev`. Run `bun run --cwd apps/landing typecheck` to check the landing. For a static build, run `bun run --cwd apps/landing build`. Files go to `apps/landing/out`.

## Deploy on Vercel

1. Select **Next.js** and set **Root Directory** to `apps/landing`. Include files outside the root directory for the shared Bun lockfile.
2. Connect a dashboard form using the [Formspree integration](https://vercel.com/marketplace/formspree). It provides `NEXT_PUBLIC_FORM`. Alternatively set `FORMSPREE_FORM_ID` to the public ID at the end of the form URL.
3. Redeploy after changes. Use the same variable in Preview and in `apps/landing/.env.local` for local development. The email field stays visible in unconfigured builds with submission disabled.

Email addresses appear in Formspree’s **Submissions** inbox. Requests do not create accounts or send invitations.

Canonical links, social cards, robots.txt and sitemap.xml use the Vercel production domain. Set `SITE_URL` to an absolute HTTPS URL to override it. Preview builds include a noindex directive.
