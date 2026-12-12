#!/bin/bash
# Final integrated floor for PAINT, run on the M1 (pinned Playwright Chromium lives there).
# Regenerates only the screenshot baselines the repaint changed and prints them as a base64 tarball.
set -u
FAILED=""
note() { [ "$2" = "0" ] || FAILED="$FAILED $1"; }
D=.paint-floor; mkdir -p $D
npm ci > $D/ci.txt 2>&1; rc=$?; echo "NPM_CI_EXIT=$rc"; note NPM_CI $rc
npm --prefix server ci > $D/ci-server.txt 2>&1; rc=$?; echo "SERVER_CI_EXIT=$rc"; note SERVER_CI $rc
npm run lint:repo > $D/lint.txt 2>&1; rc=$?; echo "LINT_EXIT=$rc"; note LINT $rc; tail -1 $D/lint.txt
npm run typecheck:repo > $D/typecheck.txt 2>&1; rc=$?; echo "TYPECHECK_EXIT=$rc"; note TYPECHECK $rc
npm test > $D/unit.txt 2>&1; rc=$?; echo "TEST_EXIT=$rc"; note TEST $rc
grep -E "^ℹ (tests|pass|fail|skipped|todo)" $D/unit.txt | tr '\n' ' '; echo
grep -E "^✖" $D/unit.txt | sed -E 's/ \([0-9.]+ms\)//' | sort -u
npm run test:contract:all > $D/contract.txt 2>&1; rc=$?; echo "CONTRACT_EXIT=$rc"; note CONTRACT $rc
for s in smoke journey onboarding; do
  npm run test:e2e-$s > $D/e2e-$s.txt 2>&1; rc=$?; echo "SUITE_${s}_EXIT=$rc"; note e2e-$s $rc
  grep -E "^ +[0-9]+ (passed|failed|flaky|skipped|did not run)" $D/e2e-$s.txt
  grep -E "^ +[0-9]+\) " $D/e2e-$s.txt | sort -u | head -20
done
if [ "${PAINT_UPDATE_SNAPSHOTS:-0}" = "1" ]; then npm run test:e2e-visual -- --update-snapshots=changed > $D/e2e-visual.txt 2>&1; else npm run test:e2e-visual > $D/e2e-visual.txt 2>&1; fi; rc=$?; echo "SUITE_visual_EXIT=$rc (update=${PAINT_UPDATE_SNAPSHOTS:-0})"; note e2e-visual $rc
grep -E "^ +[0-9]+ (passed|failed|flaky|skipped|did not run)" $D/e2e-visual.txt
grep -E "^ +[0-9]+\) " $D/e2e-visual.txt | sort -u | head -20
echo "SNAPSHOT_STATUS:"; git status --short tests | head -40
if [ "${PAINT_UPDATE_SNAPSHOTS:-0}" = "1" ]; then echo "<<<SNAPSHOTS-BEGIN"; tar czf - tests/e2e-visual/*-snapshots | base64 -b 76; echo "SNAPSHOTS-END>>>"; fi
echo "FLOOR_FAILED=${FAILED:- none}"
[ -z "$FAILED" ]
