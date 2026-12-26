/** Full provider observations only. A missing summary field is not a negative. */
type Row = Record<string, unknown>;
export function row(value: unknown): Row {
 return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Row : {};
}
export function validId(value: unknown, prefix: 'team' | 'prj' | 'dpl'): value is string {
 return typeof value === 'string' && new RegExp('^'+prefix+'_[A-Za-z0-9_-]{1,128}$').test(value);
}
export function commit(value: unknown): value is string {
 return typeof value === 'string' && /^[a-f0-9]{40}$/.test(value) && !/^0+$/.test(value);
}
export function githubName(remote: string): string {
 const m=/^(?:https:\/\/github\.com\/|git@github\.com:)([a-z0-9][a-z0-9-]{0,99}\/[a-z0-9_.-]{1,100})$/i.exec(remote);
 return m?.[1]?.replace(/\.git$/i,'').toLowerCase()??'';
}
export type LinkedObservation={repository:string;branch:string;remoteSha:string;binding:unknown;team:unknown;project:unknown;deployment:unknown;domains:unknown;routes?:ReturnType<typeof readProductionRoutes>};
export type PriorHosting={deploymentId:string;productionDomains:readonly string[]}&
 ({source?:never;gitCommit:string}|{source:'cli';createdAt:number;gitCommit?:never});
export function hold(reason:string){
 return {status:'HOLD' as const,linkStatus:'HOLD' as const,reason,executionAuthorized:false as const,zeroSpendAdmission:'HOLD' as const,usageProof:'NOT_ESTABLISHED' as const};
}
const label=(v:unknown)=>typeof v==='string'&&/^[\w.-]{1,100}$/.test(v)?v:null;
const domain=(v:unknown):v is string=>typeof v==='string'&&v.length<=253&&v.split('.').length>=2&&v.split('.').every(part=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(part));
const aliasesOf=(v:unknown):v is string[]=>Array.isArray(v)&&v.length>0&&v.every(domain);
/** HOSTED-ROUTING-01. The v13 alias summary can be empty for an active deployment.
 * Verify each production route and pin the project again after the reads. */
export function readProductionRoutes(team:string,project:string,id:string,listed:unknown,get:(url:string)=>unknown){
 if(!validId(team,'team')||!validId(project,'prj')||!validId(id,'dpl'))throw Error('INVALID_ROUTING_SCOPE');
 const names=productionNames(listed);
 if(!names.length)throw Error('PRODUCTION_DOMAIN_LIST_UNPROVEN');
 const assignments=names.map(name=>{
  const a=row(get('/v4/aliases/'+name+'?teamId='+team));
  if(a.alias!==name||a.projectId!==project||a.deploymentId!==id||row(a.deployment).id!==id||
   (a.teamId!=null&&a.teamId!==team)||a.deletedAt!=null||a.redirect!=null||
   typeof a.updatedAt!=='number'||!Number.isSafeInteger(a.updatedAt)||a.updatedAt<=0||a.updatedAt>Date.now())
   throw Error('HOSTED_ALIAS_HISTORY_UNPROVEN');
  return {domain:name,projectId:project,deploymentId:id,assignedAt:a.updatedAt};
 });
 const last=row(get('/v9/projects/'+project+'?teamId='+team));
 if(last.id!==project||last.accountId!==team||row(row(last.targets).production).id!==id)
  throw Error('HOSTED_TARGET_DRIFT');
 return assignments;
}

function productionNames(value:unknown){
 const listed=row(value),page=row(listed.pagination);
 if(!Array.isArray(listed.domains)||page.next!==null||page.count!==listed.domains.length)return [];
 const names:string[]=[];
 for(const item of listed.domains){
  const x=row(item);
  if(x.gitBranch!=null||x.redirect!=null||x.customEnvironmentId!=null)continue;
  if(x.verified!==true||!domain(x.name)||names.includes(x.name))return [];
  names.push(x.name);
 }
 return names.sort();
}

export function cliSource(d:Row){
 if(d.source!=='cli'||d.gitSource!=null||typeof d.createdAt!=='number'||!Number.isSafeInteger(d.createdAt)||
  d.createdAt<=0||d.createdAt>Date.now())return null;
 return {source:'cli' as const,createdAt:d.createdAt};
}
export function recoveryMatches(prior:PriorHosting,ref:string|null,repoId:number,raw:unknown){
 const r=row(raw),git=row(r.gitSource);
 if(r.id!==prior.deploymentId)return false;
 if(prior.source==='cli')return ref===null&&r.source==='cli'&&r.gitSource==null&&cliSource(r)?.createdAt===prior.createdAt;
 return r.source!=='cli'&&!!ref&&git.type==='github'&&git.repoId===repoId&&commit(prior.gitCommit)&&git.sha===prior.gitCommit&&git.ref===ref;
}
export function observeVercelLinkedProject(input:LinkedObservation){
 const binding=row(input.binding),envelope=row(input.team),p=row(input.project),d=row(input.deployment);
 const team=row('team' in envelope?envelope.team:envelope),link=row(p.link),source=row(d.gitSource);
 const target=row(row(p.targets).production).id,repository=githubName(input.repository);
 const context={...hold('OBSERVATION_INCOMPLETE'),repository,branch:input.branch,remoteSha:input.remoteSha,
  plan:label(row(team.billing).plan),defaultContinuousUsageKind:label(team.defaultContinuousUsageKind),
  protection:p.ssoProtection===null?null:label(row(p.ssoProtection).deploymentType)??'UNKNOWN',autoAssignCustomDomains:p.autoAssignCustomDomains===true};
 const fail=(reason:string)=>({...context,reason});
 if(!repository||!input.branch||!commit(input.remoteSha)||!validId(binding.orgId,'team')||!validId(binding.projectId,'prj')||
  team.id!==binding.orgId||p.accountId!==team.id||p.id!==binding.projectId)return fail('TEAM_OR_PROJECT_IDENTITY_UNPROVEN');
 if(p.link===null)return fail('LINK_ABSENT');
 if(link.type!=='github'||typeof link.org!=='string'||typeof link.repo!=='string'||
  (link.org+'/'+link.repo).toLowerCase()!==repository||typeof link.repoId!=='number'||!Number.isSafeInteger(link.repoId)||link.repoId<=0)return fail('GITHUB_LINK_UNPROVEN');
 if(link.productionBranch!==input.branch)return fail('PRODUCTION_BRANCH_MISMATCH');
 // Link is established even when the current production deployment was promoted from a different ref.
 const linked={...context,linkStatus:'PASS' as const,teamId:binding.orgId,projectId:binding.projectId,repoId:link.repoId,productionBranch:input.branch};
 const failLinked=(reason:string)=>({...linked,reason});
 if(!validId(target,'dpl')||d.id!==target||d.projectId!==p.id||
  (d.ownerId===undefined&&d.teamId===undefined)||[d.ownerId,d.teamId].some(id=>id!==undefined&&id!==team.id))return failLinked('DEPLOYMENT_IDENTITY_MISMATCH');
 if(d.target!=='production'||d.readyState!=='READY'||d.aliasAssigned!==true||d.deletedAt!=null||d.archivedAt!=null)return failLinked('PRODUCTION_TARGET_OR_ALIASES_UNPROVEN');
 const domains=productionNames(input.domains),aliases=d.alias,routes=input.routes;
 if(!domains.length)return failLinked('PRODUCTION_DOMAIN_LIST_UNPROVEN');
 if(routes!==undefined&&(!Array.isArray(routes)||routes.length!==domains.length||domains.some((name,i)=>{
  const a=routes[i];
  return a?.domain!==name||a.projectId!==p.id||a.deploymentId!==target||!Number.isSafeInteger(a.assignedAt)||a.assignedAt<=0||a.assignedAt>Date.now();
 })))return failLinked('PRODUCTION_DOMAIN_NOT_ASSIGNED');
 if(aliasesOf(aliases)){
  if(domains.some(name=>!aliases.includes(name)))return failLinked('PRODUCTION_DOMAIN_NOT_ASSIGNED');
 }else if(!routes||!(aliases==null||(Array.isArray(aliases)&&!aliases.length)))return failLinked('PRODUCTION_TARGET_OR_ALIASES_UNPROVEN');
 const blocked=p.autoAssignCustomDomains!==true||[p.paused,p.isPaused,p.blocked,p.isBlocked,p.pausedAt,p.blockedAt,team.paused,team.blocked,row(team.billing).blocked].some(v=>v!==undefined&&v!==false&&v!==null);
 if(d.source==='cli'){
  const cli=cliSource(d);
  if(!cli||!routes)return failLinked('CLI_ROLLBACK_UNPROVEN');
  // Routing can be verified while automatic promotion is disabled. Admission still refuses it.
  // The only recovery operation is routing to this immutable ID. Never infer a Git ref.
  return {...linked,reason:blocked?'PRODUCTION_CONFIGURATION_HOLD':'CLI_ROUTING_PRIOR_ONLY',deployedRef:null,gitRefRollback:'NOT_EQUIVALENT_TO_HOSTED_ROLLBACK',
   prior:{deploymentId:target,...cli,productionDomains:domains} as PriorHosting,routes};
 }
 if(source.type!=='github'||source.repoId!==link.repoId||!commit(source.sha)||typeof source.ref!=='string'||!source.ref||/[\s\x00-\x1f\x7f]/.test(source.ref))return failLinked('GIT_SOURCE_UNPROVEN');
 const prior:PriorHosting={deploymentId:target,gitCommit:source.sha,productionDomains:domains};
 const sameCommit=input.remoteSha===prior.gitCommit;
 const observed={...linked,deployedRef:source.ref,prior,gitRefRollback:sameCommit?'SOURCE_MATCH_ONLY':'NOT_EQUIVALENT_TO_HOSTED_ROLLBACK'};
 if(blocked)return {...observed,reason:'PRODUCTION_CONFIGURATION_HOLD'};
 // A valid previously promoted deployment is real rollback evidence, not proof that the production ref is currently deployed.
 if(source.ref!==input.branch)return {...observed,reason:'DEPLOYED_REF_MISMATCH_ROLLBACK_IDENTITY_HOLD'};
 if(!sameCommit)return {...observed,reason:'REMOTE_AND_HOSTED_SOURCE_DIFFER'};
 return {...observed,status:'PASS' as const,reason:'LINK_AND_CURRENT_SOURCE_VERIFIED'};
}
export function checkVercelLinkedSettlement(input:LinkedObservation,expectedSha:string,expectedDomain:string,previous:PriorHosting){
 const result=observeVercelLinkedProject(input);
 if(result.status!=='PASS')return result;
 const fail=(reason:string)=>({...result,status:'HOLD' as const,reason});
 if(!commit(expectedSha)||result.prior.gitCommit!==expectedSha)return fail('CANDIDATE_SHA_MISMATCH');
 if(!domain(expectedDomain)||!result.prior.productionDomains.includes(expectedDomain))return fail('EXPECTED_DOMAIN_MISSING');
 if(!previous||!validId(previous.deploymentId,'dpl')||(previous.source==='cli'?
  !cliSource(row(previous))||previous.gitCommit!==undefined:!commit(previous.gitCommit))||!aliasesOf(previous.productionDomains))return fail('PRIOR_HOSTING_REQUIRED');
 if(previous.deploymentId===result.prior.deploymentId)return fail('NEW_DEPLOYMENT_NOT_OBSERVED');
 if(previous.productionDomains.some(alias=>!result.prior.productionDomains.includes(alias)))return fail('PREVIOUS_PRODUCTION_DOMAIN_MISSING');
 return {...result,reason:'HOSTED_CANDIDATE_VERIFIED',previous:{...previous,productionDomains:[...previous.productionDomains]},
  gitRefRollback:input.remoteSha===previous.gitCommit?'SOURCE_MATCH_ONLY':'NOT_EQUIVALENT_TO_HOSTED_ROLLBACK',productAcceptance:false as const};
}
