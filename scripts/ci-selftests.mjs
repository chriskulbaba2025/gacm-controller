// Match the Windows qualification runner. Some legacy programs use top-level
// assertions rather than node:test, so every file runs as a standalone process.
import {readdirSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const files = readdirSync(new URL('../src/', import.meta.url), {withFileTypes:true})
  .filter(entry => entry.isFile() && entry.name.endsWith('selftest.ts'))
  .map(entry => 'src/' + entry.name).sort();

console.log('Selftest inventory (' + files.length + ' files)\n' + files.join('\n'));
if (files.length < 43) throw Error('Selftest inventory shrank. Review all missing files.');
if (process.argv.includes('--list')) process.exit(0);
console.log('::notice::CI uses disposable Git repositories. Codex catalog, Windows sandbox and junction checks require installed Codex. Unavailable host checks are reported as skips and require separate local Windows qualification.');
const failures = [];
for (const file of files) {
  console.log('::group::' + file);
  // Both launch tests use injected inert children. Their CLI existence check
  // needs a real executable path, but must never dispatch a model.
  const env = ['src/prysm-candidate-binding-selftest.ts','src/integrated-launch-selftest.ts'].includes(file)
    ? {...process.env, PRYSM_GACM_CODEX_CLI_JS:process.execPath} : process.env;
  const result = spawnSync(process.execPath, ['--import','tsx',file,'--ci-fixtures'],
    {cwd:root, env, stdio:'inherit', timeout:240000, windowsHide:true});
  console.log('::endgroup::');
  if (result.error || result.status !== 0 || result.signal) {
    failures.push(file);
    console.error('::error file=' + file + '::' + String(result.error ?? result.signal ?? ('Exit ' + result.status)));
  } else {
    console.log('OK ' + file);
  }
}
console.log('Selftest files completed successfully: ' + (files.length - failures.length) + '/' + files.length);
if (failures.length) throw Error('Selftests failed: ' + failures.join(', '));
