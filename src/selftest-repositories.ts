/** Test-only substitute for fixed host checkouts. Never imported by the controller.
 * Each selftest has its own process and disposable repositories. No remote contact. */
import {execFileSync} from 'node:child_process';
import {mkdtempSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {GACM_REPOSITORIES, PROJECTS, PRYSM_BINDINGS} from './config.js';

export function useTestRepositories(...groups: ('prysm'|'candidate'|'gacm'|'other')[]) {
  if (!process.argv.includes('--ci-fixtures')) return;
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'gacm-ci-')));
  process.once('exit', () => rmSync(base, {recursive:true, force:true, maxRetries:3}));
  console.log('CI repository fixtures only: ' + groups.join(', '));
  function repo(name:string, cfg:{expectedRemote:string; authoritativeRef?:string}) {
    const root = path.join(base, name);
    const git = (...args:string[]) => execFileSync('git', ['-C',root,...args],
      {encoding:'utf8',windowsHide:true}).trim();
    execFileSync('git', ['init','-q','-b',cfg.authoritativeRef ?? 'main',root]);
    git('config','user.email','selftest@example.invalid');
    git('config','user.name','Selftest');
    git('remote','add','origin',cfg.expectedRemote);
    git('commit','--allow-empty','-qm','fixture parent');
    writeFileSync(path.join(root, 'README.md'), name + '\n');
    git('add','README.md');
    git('commit','-qm','fixture head');
    return {root,authoritativeSha:git('rev-parse','HEAD')};
  }
  for (const [key,cfg] of Object.entries(PROJECTS)) {
    cfg.proofRoot = path.join(base,'proof-'+key);
    cfg.executionRoot = path.join(base,'work-'+key);
  }
  if (groups.includes('prysm')) {
    const pinned = repo('prysm', PROJECTS.prysm);
    Object.assign(PROJECTS.prysm, pinned);
    Object.assign(PRYSM_BINDINGS.prysm, pinned);
  }
  if (groups.includes('candidate')) {
    const offline = PRYSM_BINDINGS.prysm_candidate_offline_test;
    Object.assign(offline, repo('candidate', offline));
  }
  if (groups.includes('gacm')) {
    for (const cfg of Object.values(GACM_REPOSITORIES)) {
      Object.assign(cfg, repo(cfg.role, cfg));
      if (cfg.authoritativeParentSha) {
        cfg.authoritativeParentSha = execFileSync('git',['-C',cfg.root,'rev-parse','HEAD^'],{encoding:'utf8'}).trim();
      }
    }
    PROJECTS.gacm.root = GACM_REPOSITORIES.GACM_GOVERNANCE.root;
  }
  if (groups.includes('other')) {
    for (const key of ['sandbox','analytics'] as const) Object.assign(PROJECTS[key],repo(key,PROJECTS[key]));
  }
}
