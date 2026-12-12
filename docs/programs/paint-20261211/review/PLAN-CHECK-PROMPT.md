Sol review assignment: PLAN CHECK (read-only). Apply your Sol review block.

Repo worktree: /Users/emilionunezgarcia/Job-Bored/.claude/worktrees/paint-integration (branch feat/paint-integration, at main 6c92adea; the branch origin/feat/pipeline-card-scan @ a60b07d6 and current origin/main will be merged in before fan-out).

Review this one frozen file: docs/programs/paint-20261211/SPEC-PAINT-20261211.md
(sha256 f08dd75d7e9a14b836724090938c727d59c281e7242b38c49912056ec730939f). The design reference it names is docs/programs/paint-20261211/direction/direction-board.dc.html.

It is the plan for a ten-lane visual repaint of JobBored (vanilla HTML/CSS/JS, no build step) by parallel Opus lanes, with one serial foundation lane (F0) first. §0 holds the owner's locked decisions; do not re-litigate them or the visual taste. This is a productive program: do not ask for more process, more tests or more gates than the plan needs to be safe. Check the plan against the actual repository, and report only what would make lanes collide, break a contract, or build on a false premise:

1. Fence collisions: does any file in §4 appear in two lanes, or does a lane's mission require editing a file that another lane or F0 owns (index.html, package.json, tokens-v2.css, style.css, partials)? Check the real files: for example which stylesheet actually holds the styles each lane is told to repaint, and whether a lane's mascot swap or host placement lands in a file outside its fence.
2. Substrate gaps: does §3 give every lane what it needs before it starts (tokens, kit classes, <jb-bean>, .jb-empty, hosts, stub files, capture --theme)? Is anything a parallel lane needs missing from F0, so two lanes would invent it separately?
3. False premises about the repo: verify the claims in §1, §3 and §8 against the code (the lint:tokens behaviour and baseline, index.html include and size rules, the link-order test, classic-script constraints, the jb-v2 default, where the top bar and regions are built, what tests pin CSS text). Does the "flip primitives for Night" approach hold given how tokens-v2.css and style.css aliases are consumed? Does any existing test or tool hard-pin a value in §2.2/§2.3 (hex values, radii, shadow tokens, tools/check-jb-ui-budget.mjs) in a way the plan does not acknowledge?
4. Peer contracts 0.9 and 0.10: is any lane's fence or mission in conflict with them?
5. Floor: are the commands in §7 real (package.json scripts, tests/e2e-* configs, tools/paint-capture.mjs exists in the worktree), and is "no lane commits the lint baseline or screenshot baselines; the integrator regenerates once" workable given how those checks run?
6. Toy contracts §3.5: is there a real, read-only data source in the app for each (stage-change/write events, Today queue count, weekly brief numbers) that a self-contained file can use without editing dawn*.js/today*.js? Name the event or global if you find it; say so plainly if one does not exist.

Do not run test suites or write files. Reading files and running read-only commands (git, grep, node -e on small snippets) is enough.

Output: the verdict line first, then findings as a short list, each with: tag (blocking | ship-later | nit), the spec section, the file and line that proves it, and the smallest change to the spec that fixes it. Keep it under 900 words.
