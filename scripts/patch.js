import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';

// The patches only touch dev tools. A project that installs this package has no patch-package, so it skips them.
const tool = 'node_modules/patch-package/index.js';
if (existsSync(tool)) {
  const run = spawnSync(process.execPath, [tool], { stdio: 'inherit' });
  process.exitCode = run.status ?? 1;
}
