import { createHash } from "node:crypto";
import { lstat, readFile, realpath, rm, writeFile } from "node:fs/promises";
import path from "node:path";

export type ExecutorVerdict = "PASS" | "READY_FOR_INDEPENDENT_VERIFICATION" | "HOLD" | "BLOCKED" | "FAIL" | "UNKNOWN";

export interface OperationalReadinessOptions {
  workspaceRoot: string;
  proofRoot: string;
  dependencyStage?: string;
  env?: NodeJS.ProcessEnv;
}

export interface OperationalReadinessReport {
  dependency: "NOT_REQUIRED" | "OFFLINE_STAGED";
  proof: "WRITABLE";
  optionalMcp: "NOT_CONFIGURED" | "OPTIONAL_IDENTITY_UNAVAILABLE" | "AVAILABLE";
}

const sha256 = (value: Buffer | string) => createHash("sha256").update(value).digest("hex");
const physical = async (value: string) => {
  const s = await lstat(value);
  const resolved=path.resolve(value);
  const real=await realpath(value);
  const comparable=(v:string)=>process.platform==='win32'?v.toLowerCase():v;
  if (s.isSymbolicLink()||comparable(real)!==comparable(resolved)) throw new Error("OPERATIONAL_READINESS_SYMLINK_DENIED");
  return resolved;
};

export function classifyOptionalMcpStartup(error: unknown, requiredExternalIdentity = false): "OPTIONAL_IDENTITY_UNAVAILABLE" | "REQUIRED_EXTERNAL_IDENTITY_UNAVAILABLE" | "AVAILABLE" {
  if (!error) return "AVAILABLE";
  return requiredExternalIdentity ? "REQUIRED_EXTERNAL_IDENTITY_UNAVAILABLE" : "OPTIONAL_IDENTITY_UNAVAILABLE";
}

export function parseExecutorVerdict(text: string): ExecutorVerdict {
  // The handoff format permits either `RESULT: PASS` or the canonical
  // report layout `RESULT:\nPASS`.  Parse only the exact field, so prose
  // mentioning HOLD/PASS cannot change the executor state.
  if((text.match(/^RESULT:/gm)??[]).length!==1)return "UNKNOWN";
  const match = text.match(/^RESULT:[ \t]*(?:\r?\n[ \t]*)?([A-Z_]+)[ \t]*\r?$/m);
  if (!match) return "UNKNOWN";
  const value = match[1];
  return ["PASS", "READY_FOR_INDEPENDENT_VERIFICATION", "HOLD", "BLOCKED", "FAIL"].includes(value)
    ? value as ExecutorVerdict : "UNKNOWN";
}

export function executorBlocked(exitCode: number, finalText: string): boolean {
  return exitCode !== 0 || ["HOLD", "BLOCKED", "FAIL", "UNKNOWN"].includes(parseExecutorVerdict(finalText));
}

async function assertWritable(root: string): Promise<void> {
  await physical(root);
  const probe = path.join(root, `.gacm-readiness-${process.pid}-${Date.now()}.tmp`);
  await writeFile(probe, "readiness\n", { flag: "wx" });
  await rm(probe, { force: true });
}

async function assertOfflineStage(workspaceRoot: string, stage: string): Promise<void> {
  const workspace = path.resolve(workspaceRoot);
  const staged = await physical(stage);
  if (staged === workspace || staged.startsWith(workspace + path.sep) || workspace.startsWith(staged + path.sep))
    throw new Error("OFFLINE_DEPENDENCY_STAGE_MUST_BE_ISOLATED");
  const lockfile = path.join(workspace, "package-lock.json");
  const lockDigest = sha256(await readFile(lockfile));
  const marker = path.join(staged, "lockfile.sha256");
  const recorded = (await readFile(marker, "utf8")).trim();
  if (recorded !== lockDigest) throw new Error("OFFLINE_DEPENDENCY_LOCKFILE_MISMATCH");
  await physical(path.join(staged, "node_modules"));
}

type Manifest = {dependencies?:Record<string,string>;devDependencies?:Record<string,string>;optionalDependencies?:Record<string,string>;peerDependencies?:Record<string,string>;workspaces?:unknown};
type LockEntry = {version?:string;integrity?:string;link?:boolean};
type Lock = {lockfileVersion?:number;packages?:Record<string,LockEntry>};
async function existsPhysical(p:string):Promise<boolean>{
  try{await lstat(p);}catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return false;throw e;}
  await physical(p);return true;
}
async function assertWorkspaceDependencies(workspaceRoot:string,stage?:string):Promise<OperationalReadinessReport["dependency"]>{
  const workspace=path.resolve(workspaceRoot);
  const manifestPath=path.join(workspace,'package.json'),lockPath=path.join(workspace,'package-lock.json');
  const hasManifest=await existsPhysical(manifestPath),hasLock=await existsPhysical(lockPath);
  if(!hasManifest&&!hasLock){if(stage)throw Error('OFFLINE_DEPENDENCY_STAGE_WITHOUT_MANIFEST');return 'NOT_REQUIRED';}
  if(!hasManifest)throw Error('REQUIRED_DEPENDENCY_MANIFEST_UNAVAILABLE');
  const pkg=JSON.parse(await readFile(manifestPath,'utf8')) as Manifest;
  if(!pkg||typeof pkg!=='object'||Array.isArray(pkg))throw Error('REQUIRED_DEPENDENCY_MANIFEST_INVALID');
  if(pkg.workspaces)throw Error('WORKSPACE_DEPENDENCY_LAYOUT_REQUIRES_EXPLICIT_VERIFICATION');
  const required={...(pkg.dependencies??{}),...(pkg.devDependencies??{}),...(pkg.optionalDependencies??{}),...(pkg.peerDependencies??{})};
  const names=Object.keys(required);
  if(!hasLock){if(names.length||stage)throw Error('REQUIRED_DEPENDENCY_LOCKFILE_UNAVAILABLE');return 'NOT_REQUIRED';}
  const lock=JSON.parse(await readFile(lockPath,'utf8')) as Lock;
  if(!lock||!lock.packages||!Number.isInteger(lock.lockfileVersion)||!Object.hasOwn(lock.packages,''))throw Error('REQUIRED_DEPENDENCY_LOCKFILE_INVALID');
  if(stage)await assertOfflineStage(workspace,stage);
  if(!names.length&&Object.keys(lock.packages).length===1&&!stage)return 'NOT_REQUIRED';
  const modules=path.join(workspace,'node_modules');
  if(!await existsPhysical(modules))throw Error('REQUIRED_DEPENDENCY_WORKSPACE_UNAVAILABLE');
  const installedLockPath=path.join(modules,'.package-lock.json');
  if(!await existsPhysical(installedLockPath))throw Error('REQUIRED_DEPENDENCY_WORKSPACE_UNAVAILABLE');
  const installedLock=JSON.parse(await readFile(installedLockPath,'utf8')) as Lock;
  if(!installedLock.packages||!Number.isInteger(installedLock.lockfileVersion))throw Error('REQUIRED_DEPENDENCY_INSTALLED_LOCKFILE_INVALID');
  for(const name of names){
    if(!/^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+$/i.test(name)||name.split('/').some(x=>x==='.'||x==='..'))throw Error('INVALID_DEPENDENCY_NAME');
    const key='node_modules/'+name,entry=lock.packages[key],record=installedLock.packages[key];
    const manifest=path.join(modules,...name.split('/'),'package.json');
    if(!await existsPhysical(manifest))throw Error('REQUIRED_DEPENDENCY_WORKSPACE_UNAVAILABLE:'+name);
    const installed=JSON.parse(await readFile(manifest,'utf8')) as {name?:string;version?:string};
    if(entry?.link||record?.link||installed.name!==name||!installed.version||installed.version!==entry?.version||installed.version!==record?.version||(entry.integrity!==undefined&&record.integrity!==entry.integrity))throw Error('REQUIRED_DEPENDENCY_IDENTITY_MISMATCH:'+name);
  }
  return 'OFFLINE_STAGED';
}

export async function assertOperationalReadiness(options: OperationalReadinessOptions): Promise<OperationalReadinessReport> {
  const env = options.env ?? process.env;
  await assertWritable(options.proofRoot);
  const dependency=await assertWorkspaceDependencies(options.workspaceRoot,options.dependencyStage);
  // No native trusted external-identity receipt is provided by this local adapter.
  // Absence of a startup error is not authentication evidence.
  if(env.GACM_REQUIRED_EXTERNAL_IDENTITY==='1')throw Error('REQUIRED_EXTERNAL_IDENTITY_UNAVAILABLE');
  const mcp=env.GACM_OPTIONAL_MCP_STARTUP_ERROR?'OPTIONAL_IDENTITY_UNAVAILABLE':'NOT_CONFIGURED';
  return { dependency, proof: "WRITABLE", optionalMcp: mcp };
}
