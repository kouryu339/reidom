# Orbit conversation frontend

- Source: [Orbit Runtime `f9ed10e`](https://github.com/kouryu339/orbit-runtime/commit/f9ed10e9d3808db54b62cd9f885aa41e8df09c8f), the narrow-panel Svelte layout update.
- Source archive SHA-256: `4c1d3452a7287998502541ed08d838093e820d4e962025326755b40feec1f8e2`.
- Locally built from the upstream source, not a new Orbit release. The supported and tested Reidom host runtime remains v0.5.5.
- Uses the upstream lockfiles (Svelte 5.57.0). Bundle and license checksums are recorded in `manifest.json`.

From that checkout, run `npm ci` in both `ui/lit` and `ui/svelte`.
Run `npm run build` in `ui/lit` for the shared contracts, then run
`npm run check:styles`, `npm run build:library`, and `npm run verify:library`
in `ui/svelte`. Vendor the generated standalone entry and its third-party notices
from `ui/svelte/dist-library`, preserving the upstream license and release README.
