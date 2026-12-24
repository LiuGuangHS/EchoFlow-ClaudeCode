# EchoFlow Brand And Logo

`product.json` is the single source of truth for EchoFlow AgentMates brand identity, package names, repository/docs URLs, and multi-version compatibility identities. Run `bun run brand:generate` to regenerate runtime constants, packaging identity files, and brand assets. Run `bun run brand:check` to verify all of them plus the brand policy audit.

`echoflow-logo.svg` is the single source for the blue cloud mark. Keep the current silhouette and palette when refining its paths. `generate-brand-assets.ts` also writes the `EchoFlow` / `AgentMates` wordmarks from `product.json`.

Desktop web surfaces load `desktop/public/app-icon.svg`. Native packaging and React Native use raster formats generated from the same SVG.

Compatibility boundary: `legacyDesktopNames`, `legacyRepoUrls`, `legacyCliCommands`, and `storageName` / `configDir` exist only for multi-version upgrades and persistence validation. Upstream legacy tokens live solely in `src/shared/brandCompatibility.ts` and are scheduled for removal.
