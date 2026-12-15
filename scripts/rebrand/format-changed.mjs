#!/usr/bin/env node
// Formats the files whose line wrapping moved because QAPAQ is longer than B89. Only touches the
// ones that were already formatted before the rebrand. Called by `rebrand.py --finish`, which
// sends [[old path, new path], ...] through stdin.
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as prettier from 'prettier';

const root = fileURLToPath(new URL('../../', import.meta.url));
const base = process.argv[2] ?? 'HEAD';
const ignorePath = join(root, '.prettierignore');
const toLf = (text) => text.replaceAll('\r\n', '\n');
let formatted = 0;

for (const [before, after] of JSON.parse(readFileSync(0, 'utf8'))) {
  const file = join(root, after);
  const { ignored, inferredParser } = await prettier.getFileInfo(file, { ignorePath });
  if (ignored || !inferredParser) continue;
  const current = readFileSync(file, 'utf8');
  const original = spawnSync('git', ['show', `${base}:${before}`], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 1 << 28,
  }).stdout;
  if (toLf(current) === original) continue;
  const options = { ...(await prettier.resolveConfig(file)), filepath: file };
  try {
    if (!(await prettier.check(original, options))) continue;
    const result = toLf(await prettier.format(toLf(current), options));
    if (result === toLf(current)) continue;
    writeFileSync(file, current.includes('\r\n') ? result.replaceAll('\n', '\r\n') : result);
    formatted += 1;
  } catch (error) {
    console.error(`${after}: ${error.message.split('\n')[0]}`);
    process.exitCode = 1;
  }
}
console.log(`${formatted} files reformatted.`);
