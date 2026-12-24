# Contributing

Use Node.js 24 and npm 11. Follow [local setup](README.md#run-locally), then run

```sh
npm run typecheck
npm test
npm run test:game-tools
```

Build before testing the generated extension bridges. Optional native integration tests need the relevant local editor or compiler. List what ran and any unavailable prerequisites. For UI changes include the route, interaction steps, viewport and light and dark screenshots using a sample project. For storage changes include a restart test and a rollback procedure.

Keep browser features in `apps/studio`, account and storage endpoints in `apps/server`, reusable formats in `packages`, and editor adapters in `extensions`. Keep translated UI strings clear, use the existing tokens and primitives, and avoid dependencies that make an offline workflow require an external service.

Use synthetic fixtures. Never include account exports, personal paths, logs with tokens, private design files or service credentials. Contributions must have a clear redistribution license. Report security-sensitive issues privately as described in [SECURITY.md](SECURITY.md).
