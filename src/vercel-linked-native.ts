/** Read only Vercel transport plus content-addressed, protected evidence. */
import assert from 'node:assert/strict';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {lstatSync,readFileSync} from 'node:fs';
import {open} from 'node:fs/promises';
import {canonical} from './batch-coordinator.js';
import {attachedBatchStorage,physicalAttachmentPath,readProjectAttachment} from './project-authority-registry.js';
import {inspectAttachedBatchProject} from './batch-live.js';
import {protectedFile} from './release-evidence.js';
import {readProductionRoutes,checkVercelLinkedSettlement,commit,githubName,hold,observeVercelLinkedProject,row,validId} from './vercel-linked-release.js';
import type {LinkedObservation,PriorHosting} from './vercel-linked-release.js';

const sha=(v:string|Buffer)=>createHash('sha256').update(v).digest('hex');
const hash=/^[a-f0-9]{64}$/;
const ID=/^[A-Za-z0-9][\w-]{2,100}$/;
export async function readLive(project:string,branch:string){
 assert.ok(ID.test(project)&&typeof branch==='string'&&branch.length>0&&branch.length<200&&!/[\s\x00-\x20\x7f]/.test(branch),'INVALID_BRANCH_OR_PROJECT');
 const store=attachedBatchStorage(),attachment=readProjectAttachment(project),info=await inspectAttachedBatchProject(project,branch);
 const {repositoryRoot,repository,governanceRepository}=attachment.record;
 assert.ok(info.projectAttachmentDigest===attachment.digest&&info.repository===repository&&info.repositoryRoot===repositoryRoot&&
  info.governanceRepository===governanceRepository&&info.approvedBranch===branch&&commit(info.startSha)&&commit(info.governanceCommit)&&
  hash.test(info.governanceDigest)&&githubName(repository),'ATTACHED_IDENTITY_DRIFT');
 const authority={project,repository,governanceRepository,projectAttachmentDigest:attachment.digest,
  governanceCommit:info.governanceCommit,governanceDigest:info.governanceDigest,branch,startSha:info.startSha};
 const directory=physicalAttachmentPath(path.join(repositoryRoot,'.vercel'),'directory');
 const file=physicalAttachmentPath(path.join(directory,'project.json'),'file');
 assert.equal(lstatSync(file).nlink,1,'VERCEL_BINDING_UNAVAILABLE');
 const binding=row(JSON.parse(readFileSync(file,'utf8'))),{orgId,projectId}=binding;
 assert.ok(validId(orgId,'team')&&validId(projectId,'prj'),'VERCEL_BINDING_UNAVAILABLE');
 assert.ok(process.platform==='win32'&&process.env.APPDATA&&path.isAbsolute(process.env.APPDATA),'VERCEL_CLI_UNAVAILABLE');
 const cli=physicalAttachmentPath(path.join(process.env.APPDATA,'npm','node_modules','vercel','dist','index.js'),'file');
 const opts={encoding:'utf8' as const,shell:false,windowsHide:true,timeout:60000,maxBuffer:8*1024*1024,stdio:['ignore','pipe','ignore'] as ['ignore','pipe','ignore']};
 // Deliberately fixed installed authenticated CLI and read-only GET; never reveal tokens, full provider objects or raw error bodies.
 const get=(route:string):unknown=>JSON.parse(execFileSync(process.execPath,[cli,'api',route,'--raw','--method','GET','--scope',orgId,'--non-interactive'],{...opts,cwd:path.dirname(cli)}));
 const team=get('/v2/teams/'+orgId),provider=row(get('/v9/projects/'+projectId+'?teamId='+orgId));
 const id=row(row(provider.targets).production).id;
 const deployment=validId(id,'dpl')?get('/v13/deployments/'+id+'?teamId='+orgId):undefined;
 const domains=get('/v9/projects/'+projectId+'/domains?teamId='+orgId);
 const routes=validId(id,'dpl')?readProductionRoutes(orgId,projectId,id,domains,get):undefined;
 const input:LinkedObservation={routes,repository,branch,remoteSha:info.startSha,binding,team,project:provider,deployment,domains};
 const latest=await inspectAttachedBatchProject(project,branch);
 assert.ok(latest.projectAttachmentDigest===attachment.digest&&latest.startSha===info.startSha&&latest.governanceCommit===info.governanceCommit&&latest.governanceDigest===info.governanceDigest,'ATTACHED_CURRENTNESS_DRIFT');
 return {store,authority,input,observation:{...observeVercelLinkedProject(input),authority}};
}
export async function inspectVercelLinkedProject(project:string,branch:string){
 try{return (await readLive(project,branch)).observation}
 catch{return hold('VERCEL_AUTHORITY_BINDING_OR_READBACK_UNAVAILABLE')}
}
type RecordValue={schema:'GACM_VERCEL_HOSTING_OBSERVATION_V1';observedAt:string;observation:Awaited<ReturnType<typeof readLive>>['observation']};
const recordPath=(proof:string,id:string)=>path.join(proof,'VERCEL-OBSERVATION-'+id+'.json');
export async function recordVercelLinkedProject(project:string,branch:string){
 const x=await readLive(project,branch),o=x.observation;
 // Capture real prior identity even if old production was promoted from another branch; never turn it into release authority.
 assert.ok(o.linkStatus==='PASS'&&'prior' in o&&o.prior,'VERCEL_PRIOR_IDENTITY_UNPROVEN');
 const record:RecordValue={schema:'GACM_VERCEL_HOSTING_OBSERVATION_V1',observedAt:new Date().toISOString(),observation:o};
 const bytes=canonical(record)+'\n',id=sha(bytes),file=recordPath(x.store.proof,id);
 const h=await open(file,'wx',0o600);try{await h.writeFile(bytes);await h.sync()}finally{await h.close()}
 return {...o,observationDigest:id,observedAt:record.observedAt,releaseAuthorized:false};
}
export async function priorRecord(proof:string,id:string){
 assert.match(id,hash,'VERCEL_OBSERVATION_DIGEST_REQUIRED');
 const raw=await protectedFile(proof,recordPath(proof,id));assert.equal(sha(raw),id,'VERCEL_OBSERVATION_DIGEST_DRIFT');
 const r=JSON.parse(raw.toString()) as RecordValue;
 assert.ok(r.schema==='GACM_VERCEL_HOSTING_OBSERVATION_V1'&&r.observation.linkStatus==='PASS'&&'prior' in r.observation&&r.observation.prior&&Number.isFinite(Date.parse(r.observedAt)),'VERCEL_OBSERVATION_INVALID');
 return r;
}
export async function settleVercelLinkedProject(project:string,branch:string,expectedSha:string,expectedDomain:string,priorDigest:string){
 assert.ok(commit(expectedSha)&&hash.test(priorDigest),'VERCEL_SETTLEMENT_ARGS');
 const x=await readLive(project,branch),r=await priorRecord(x.store.proof,priorDigest),o=x.observation,previous=r.observation;
 assert.ok('prior' in previous&&previous.prior&&'teamId' in previous&&'projectId' in previous&&'repoId' in previous&&
  'teamId' in o&&'projectId' in o&&'repoId' in o&&previous.teamId===o.teamId&&previous.projectId===o.projectId&&previous.repoId===o.repoId&&
  previous.authority.project===project&&previous.authority.repository===x.authority.repository&&previous.authority.branch===branch&&
  previous.authority.projectAttachmentDigest===x.authority.projectAttachmentDigest,'VERCEL_SETTLEMENT_SCOPE_DRIFT');
 const result=checkVercelLinkedSettlement(x.input,expectedSha,expectedDomain,previous.prior as PriorHosting);
 return {...result,authority:x.authority,priorObservationDigest:priorDigest,productAcceptance:false,releaseAuthorized:false};
}
