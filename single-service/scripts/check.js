'use strict';
const fs = require('node:fs'),
  path = require('node:path'),
  { spawnSync } = require('node:child_process');
for (const directory of ['src', 'test', 'scripts']) {
  for (const file of fs
    .readdirSync(path.join(__dirname, '..', directory))
    .filter((name) => name.endsWith('.js'))) {
    const result = spawnSync(
      process.execPath,
      ['--check', path.join(__dirname, '..', directory, file)],
      { stdio: 'inherit' },
    );
    if (result.status !== 0) process.exit(result.status || 1);
  }
}
console.log('JavaScript syntax checks passed');
