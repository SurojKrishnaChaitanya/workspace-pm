## What and why

<!-- One or two sentences. -->

## Checklist

- [ ] `npm run format:check`, `npm run lint`, `npm run typecheck` and `npm test` pass
- [ ] New or changed behaviour has tests
- [ ] **New database model?** It uses `schema.plugin(tenantPlugin)`, or it is added to `GLOBAL_MODELS` in `src/tenancy/model-registry.test.ts` with a written reason
- [ ] **New route inside a workspace?** It is under `/api/w/:slug` (so it is covered by the isolation suite) and checks the user's role
- [ ] No secrets, tokens or real data in the code, tests or screenshots
