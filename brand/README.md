# EchoFlow Logo

echoflow-logo.svg is the single source for the blue cloud and code mark. Keep the current silhouette and palette when refining its paths.

Run bun run brand:assets from the repository root after changing the SVG. The generator updates desktop and mobile images, native application icons, browser icons, and the documentation wordmarks. Run bun run check:brand-assets to verify that the vector copies and raster derivatives still match the source.

Desktop web surfaces load desktop/public/app-icon.svg. Native packaging and React Native use raster formats generated from the same SVG.
