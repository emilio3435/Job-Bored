# Review Checklist: Job-Bored Invariants

Goal: Catch recurring Job-Bored regressions before code reaches CI or desktop packaging.

Success means:
- Every changed file satisfies each applicable check below before committing.
- Add a new bullet only after a real bug or CI regression happens twice or causes high-impact rework.

Stop when: Every applicable check passes locally or has an explicit exception noted in the PR body.

## Checks

1. Preserve auth and session boundaries: clear local sign-in state before token revocation, accept a held session token only after Google confirms the exact same account, scope pending stars to their account and Sheet, and clear accessibility live regions on session end.
2. Keep hosted server images reproducible and verified: stage assets with `node scripts/stage-server-image-assets.mjs`, keep `server/Dockerfile` and `server/Dockerfile.render` on non-root `USER node` with system Chromium, and run `tests/holes-host-image-assets.test.mjs`.
3. Keep desktop and workflow contracts green: preserve `id: pw-cache` on the Playwright cache step in `.github/workflows/desktop-mac.yml`, pin every action in `desktop-mac.yml` to a 40-char SHA, keep `.github/workflows/hermes-pytest.yml` on `ubuntu-24.04` while Python 3.9 is in the matrix, and run `node --test tests/release-check/workflow.test.mjs tests/gfx-desk-d-workflow.test.mjs`.
4. Keep root and `server/` dependencies lockfile-reproducible via `npm ci` on Node 24 across `.nvmrc`, `.node-version`, `package.json`, and CI (`tests/node-contract.test.mjs`, `tests/dependency-governance.test.mjs`).
5. Verify signed-in top bar bounds at tablet widths and skip per-frame refits under `prefers-reduced-motion`.
6. Use a lowercase Conventional Commit subject without a trailing period for PR titles so `pr-lint.yml` passes on the first try.
7. Keep `docs/ci/flake-quarantine.json` valid and unexpired (`node scripts/ci-maintenance.mjs --check-quarantine`); never quarantine contract, security, or runtime-governance tests.
