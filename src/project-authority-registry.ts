import path from 'node:path';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { createHash, createPublicKey, verify } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { trustedAuthorityRoot } from './trusted-storage.js';
import { canonical } from './batch-coordinator.js';
export const PROJECT_AUTHORITY_REGISTRY_V1 = "GACM_PROJECT_AUTHORITY_REGISTRY_V1" as const;
export type ProjectAuthorityRecord = {
  projectId: string; repository: string; repositoryRole: "GACM_GOVERNANCE" | "GACM_APPLICATION" | "PROJECT";
  authorizedBranch: string; authorizedSha: string; localAuthoritativeCheckout: string; executionWorkspace: string;
  governanceRepository: string; stagingIdentity?: string; productionIdentity?: string;
  approvedProviders: Array<{ provider: string; credentialProvenanceRef: string }>;
  verificationContract: string; releaseContract: string; modelPolicy: { model: "gpt-5.6-luna"; reasoningEffort: "medium" };
  acceptedReleaseIdentity?: string;
};
export function validateProjectAuthorityRecord(record: ProjectAuthorityRecord): void {
  if (!record.projectId || !record.repository || !record.repositoryRole || !record.authorizedBranch ||
      !/^[a-f0-9]{40}$/i.test(record.authorizedSha) || !record.localAuthoritativeCheckout || !record.executionWorkspace ||
      !record.governanceRepository || !record.verificationContract || !record.releaseContract ||
      record.modelPolicy?.model !== "gpt-5.6-luna" || record.modelPolicy.reasoningEffort !== "medium" ||
      !Array.isArray(record.approvedProviders)) throw new Error("INVALID_PROJECT_AUTHORITY_RECORD");
  for (const provider of record.approvedProviders) if (!provider.provider || !provider.credentialProvenanceRef) throw new Error("INVALID_PROVIDER_PROVENANCE");
}

/** Reusable owner attachment; deliberately does not grant execution or pin a branch/SHA. */
export const PROJECT_ATTACHMENT_V1 = "GACM_PROJECT_ATTACHMENT_V1" as const;
export const ATTACHED_PROJECT_SCOPE = "SIGNED_LOCAL_BATCH_ONLY" as const;
export const PROJECT_ID_PATTERN = /^[a-z][a-z0-9-]{2,63}$/;
const RESERVED_IDS = new Set(["prysm","gacm","sandbox","analytics","constructor","prototype"]);
export type ProjectAttachmentBody = {
  schema: typeof PROJECT_ATTACHMENT_V1;
  projectId: string;
  repository: string;
  repositoryRoot: string;
  executionRoot: string;
  governanceRepository: string;
  scope: typeof ATTACHED_PROJECT_SCOPE;
  registeredAt: string;
};
export type ProjectAttachment = ProjectAttachmentBody & { signature: string };
export type VerifiedProjectAttachment = {record: ProjectAttachment; digest: string};

const gitHubRemote = /^(?:https:\/\/github\.com\/|git@github\.com:)[A-Za-z0-9][A-Za-z0-9-]{0,99}\/[A-Za-z0-9_.-]{1,100}(?:\.git)?$/i;
export function assertAttachmentId(id: string): void {
  if (typeof id !== "string" || !PROJECT_ID_PATTERN.test(id) || RESERVED_IDS.has(id))
    throw Error("INVALID_OR_RESERVED_ATTACHMENT_ID");
}
export function assertGitHubRemote(remote: string): void {
  if (typeof remote !== "string" || !gitHubRemote.test(remote) ||
    /\/(?:\.|\.\.)(?:\.git)?$/.test(remote)) throw Error("ATTACHMENT_GITHUB_REMOTE_REQUIRED");
}
export function normalizeProjectRemote(remote:string):string {
  return remote.trim().replace(/\.git$/i,"").toLowerCase();
}
export function sameProjectRemote(a: string, b: string): boolean {
  return normalizeProjectRemote(a) === normalizeProjectRemote(b);
}
const pathKey = (v: string) => process.platform === "win32" ? path.resolve(v).toLowerCase() : path.resolve(v);
function samePath(a: string,b: string): boolean { return pathKey(a)===pathKey(b); }
function containsPath(a: string,b: string): boolean {
  const root=pathKey(a), child=pathKey(b);
  return child===root || child.startsWith(root.endsWith(path.sep)?root:root+path.sep);
}
export function physicalAttachmentPath(p: string,kind: "directory"|"file"): string {
  if (typeof p !== "string" || !path.isAbsolute(p)) throw Error("ATTACHMENT_PATH_NOT_ABSOLUTE");
  const abs=path.resolve(p), s=lstatSync(abs);
  if(s.isSymbolicLink() || (kind==="directory"?!s.isDirectory():!s.isFile()) ||
      !samePath(realpathSync.native(abs),abs)) throw Error("ATTACHMENT_PHYSICAL_PATH_DENIED");
  return abs;
}
export function assertAttachmentBody(value: unknown): asserts value is ProjectAttachmentBody {
  if (!value || typeof value!=="object" || Array.isArray(value)) throw Error("INVALID_ATTACHMENT_BODY");
  const b=value as ProjectAttachmentBody;
  if(Object.keys(b).sort().join(",")!=="executionRoot,governanceRepository,projectId,registeredAt,repository,repositoryRoot,schema,scope" ||
    b.schema!==PROJECT_ATTACHMENT_V1 || b.scope!==ATTACHED_PROJECT_SCOPE ||
    typeof b.registeredAt!=="string" || !Number.isFinite(Date.parse(b.registeredAt)))
    throw Error("INVALID_ATTACHMENT_BODY");
  assertAttachmentId(b.projectId);
  assertGitHubRemote(b.repository);
  assertGitHubRemote(b.governanceRepository);
  if(typeof b.repositoryRoot!=="string" || typeof b.executionRoot!=="string" ||
    !path.isAbsolute(b.repositoryRoot) || !path.isAbsolute(b.executionRoot)) throw Error("ATTACHMENT_PATH_NOT_ABSOLUTE");
}
export function assertAttachmentPaths(b: ProjectAttachmentBody,authorityRoot: string): void {
  const root=physicalAttachmentPath(authorityRoot,"directory");
  const source=physicalAttachmentPath(b.repositoryRoot,"directory");
  const execution=physicalAttachmentPath(b.executionRoot,"directory");
  if(containsPath(source,execution)||containsPath(execution,source)||
    containsPath(source,root)||containsPath(root,source)||
    containsPath(execution,root)||containsPath(root,execution))
    throw Error("ATTACHMENT_ROOTS_OVERLAP");
}
export function attachmentRegistryPaths(env: NodeJS.ProcessEnv=process.env) {
  const configured=trustedAuthorityRoot(env);
  if(!configured)throw Error("ATTACHMENT_TRUSTED_ROOT_REQUIRED");
  const root=physicalAttachmentPath(configured,"directory");
  const keyDir=physicalAttachmentPath(path.join(root,"keys"),"directory");
  const key=physicalAttachmentPath(path.join(keyDir,"owner-public.pem"),"file");
  return {root,key,projects:path.join(root,"projects")};
}
export function readProjectAttachment(id: string,env: NodeJS.ProcessEnv=process.env): VerifiedProjectAttachment {
  assertAttachmentId(id);
  const locations=attachmentRegistryPaths(env);
  const registry=physicalAttachmentPath(locations.projects,"directory");
  const recordPath=physicalAttachmentPath(path.join(registry,id+".json"),"file");
  const record=JSON.parse(readFileSync(recordPath,"utf8")) as ProjectAttachment;
  if(!record||typeof record.signature!=="string")throw Error("ATTACHMENT_SIGNATURE_REQUIRED");
  const {signature,...body}=record;
  assertAttachmentBody(body);
  if(body.projectId!==id)throw Error("ATTACHMENT_ID_MISMATCH");
  if(!verify(null,Buffer.from(canonical(body)),createPublicKey(readFileSync(locations.key)),Buffer.from(signature,"base64")))
    throw Error("ATTACHMENT_SIGNATURE_INVALID");
  assertAttachmentPaths(body,locations.root);
  return {record,digest:createHash("sha256").update(canonical(record)).digest("hex")};
}
export function attachedBatchStorage(env: NodeJS.ProcessEnv=process.env) {
  const {root,key}=attachmentRegistryPaths(env);
  const dir=(name:string)=>physicalAttachmentPath(path.join(root,name),"directory");
  return {root,key,approvals:dir("approvals"),contracts:dir("contracts"),recipes:dir("recipes"),proof:dir("proof"),
    authority:physicalAttachmentPath(path.join(dir("authority"),"CANONICAL-AUTHORITY.md"),"file")};
}
export type AttachmentGit = (cwd:string,args:string[])=>Promise<string>;
export async function inspectProjectAttachment(id: string, branch?: string, git: AttachmentGit = defaultGit) {
  const verified=readProjectAttachment(id);
  const {record:r}=verified;
  const [top,remote,localHead,localBranch,dirty]=await Promise.all([
    git(r.repositoryRoot,["rev-parse","--show-toplevel"]),git(r.repositoryRoot,["remote","get-url","origin"]),
    git(r.repositoryRoot,["rev-parse","HEAD"]),git(r.repositoryRoot,["branch","--show-current"]),
    git(r.repositoryRoot,["status","--porcelain=v1"])
  ]);
  if(!samePath(top,r.repositoryRoot)||!sameProjectRemote(remote,r.repository))throw Error("ATTACHED_SOURCE_IDENTITY_DRIFT");
  const approvedBranch=branch??localBranch;
  if(!approvedBranch||approvedBranch.startsWith("-")||/[\x00-\x20\x7f]/.test(approvedBranch))throw Error("ATTACHED_BRANCH_REQUIRED");
  await git(r.repositoryRoot,["check-ref-format","refs/heads/"+approvedBranch]);
  const result=await git(r.repositoryRoot,["ls-remote","origin","refs/heads/"+approvedBranch]);
  const parts=result.trim().split(/\s+/);
  if(parts.length!==2||! /^[a-f0-9]{40}$/.test(parts[0])||parts[1]!=="refs/heads/"+approvedBranch)
    throw Error("ATTACHED_REMOTE_REF_NOT_FOUND");
  // A changed or revoked enrollment is not silently accepted during discovery.
  if(readProjectAttachment(id).digest!==verified.digest)throw Error("ATTACHMENT_CHANGED_DURING_DISCOVERY");
  return {project:id,repository:r.repository,governanceRepository:r.governanceRepository,
    repositoryRoot:r.repositoryRoot,executionRoot:r.executionRoot,projectAttachmentDigest:verified.digest,
    approvedBranch,startSha:parts[0],localHead,localBranch,localDirty:Boolean(dirty),scope:r.scope,
    executionAuthorized:false};
}
const defaultGit: AttachmentGit = async(cwd,args) => {
  const {stdout}=await promisify(execFile)("git",["-C",cwd,...args],{windowsHide:true,timeout:30_000,
    maxBuffer:2_000_000,env:{...process.env,GIT_TERMINAL_PROMPT:"0"}});
  return String(stdout).trim();
};
