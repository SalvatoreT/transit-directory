# Suggested Commands (current)

## Install & Dev

- `yarn install`
- `yarn dev` (vinext dev server)
- `yarn build` (vinext production build to `dist/`)
- `yarn preview` (vinext start in Node; cannot load `cloudflare:` modules, so it fails for this app)
- `yarn build && yarn wrangler dev -c dist/server/wrangler.json --local` (run the built worker in workerd with local D1/KV/Durable Objects)
- `yarn deploy` (build + deploy to Cloudflare Workers)
- `yarn generate-types` (regenerate `worker-configuration.d.ts`)

## Tests

- `yarn test` (vitest)

## D1 / data

- `yarn wrangler d1 migrations create gtfs_data <message>` -- create a new migration.
- `yarn wrangler d1 migrations apply gtfs_data --local` -- apply unapplied migrations locally.
- `yarn wrangler d1 migrations apply gtfs_data --remote` -- apply unapplied migrations to production.
- `yarn wrangler d1 execute gtfs_data --local --command "<SQL>"` -- run SQL against local D1.
- `yarn wrangler workflows trigger import-511-workflow '{"id":"<operator_id>"}'` -- trigger the GTFS import for one agency (the "Trigger 511 Import" GitHub Action does the same for one or all operators).
- `curl "http://127.0.0.1:8787/cdn-cgi/handler/scheduled"` -- trigger the cron handler locally while `yarn wrangler dev` runs.

## Formatting

- `yarn lint` -- check formatting with Prettier.
- `yarn format` -- format code with Prettier.
