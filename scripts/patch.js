import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';

// The patches only touch dev tools. A project that installs this package has no patch-package, so it skips them.
if (existsSync('node_modules/patch-package')) {
  const run = spawnSync('npx', ['patch-package'], { stdio: 'inherit', shell: true });
  process.exitCode = run.status ?? 1;
}
