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
export type LinkedObservation={repository:string;branch:string;remoteSha:string;binding:unknown;team:unknown;project:unknown;deployment:unknown;domains:unknown};
export type PriorHosting={deploymentId:string;gitCommit:string;productionDomains:readonly string[]};
export function hold(reason:string){
 return {status:'HOLD' as const,linkStatus:'HOLD' as const,reason,executionAuthorized:false as const,zeroSpendAdmission:'HOLD' as const,usageProof:'NOT_ESTABLISHED' as const};
}
const label=(v:unknown)=>typeof v==='string'&&/^[\w.-]{1,100}$/.test(v)?v:null;
const domain=(v:unknown):v is string=>typeof v==='string'&&v.length<=253&&v.split('.').length>=2&&v.split('.').every(part=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(part));
const aliasesOf=(v:unknown):v is string[]=>Array.isArray(v)&&v.length>0&&v.every(domain);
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
 if(d.target!=='production'||d.readyState!=='READY'||d.aliasAssigned!==true||!aliasesOf(d.alias))return failLinked('PRODUCTION_TARGET_OR_ALIASES_UNPROVEN');
 if(source.type!=='github'||source.repoId!==link.repoId||!commit(source.sha)||typeof source.ref!=='string'||!source.ref||/[\s\x00-\x1f\x7f]/.test(source.ref))return failLinked('GIT_SOURCE_UNPROVEN');
 const listed=row(input.domains);
 const pagination=row(listed.pagination); if(!Array.isArray(listed.domains)||pagination.next!==null||!Number.isSafeInteger(pagination.count)||pagination.count!==listed.domains.length)return failLinked('PRODUCTION_DOMAIN_LIST_UNPROVEN');
 const productionDomains:string[]=[];
 for(const value of listed.domains){
  const x=row(value);
  // Do not require old branch deployment aliases to be reassigned. Only configured, verified production domains are in scope.
  if(x.gitBranch!=null||x.redirect!=null||x.customEnvironmentId!=null)continue;
  if(x.verified!==true||!domain(x.name))return failLinked('PRODUCTION_DOMAIN_UNVERIFIED');
  productionDomains.push(x.name);
 }
 const domains=[...new Set(productionDomains)].sort();
 if(!domains.length||domains.some(name=>!(d.alias as string[]).includes(name)))return failLinked('PRODUCTION_DOMAIN_NOT_ASSIGNED');
 const prior={deploymentId:target,gitCommit:source.sha,productionDomains:domains};
 const sameCommit=input.remoteSha===prior.gitCommit;
 const observed={...linked,deployedRef:source.ref,prior,gitRefRollback:sameCommit?'SOURCE_MATCH_ONLY':'NOT_EQUIVALENT_TO_HOSTED_ROLLBACK'};
 if(p.autoAssignCustomDomains!==true||[p.paused,p.isPaused,p.blocked,p.isBlocked,p.pausedAt,p.blockedAt,team.paused,team.blocked,row(team.billing).blocked].some(v=>v!==undefined&&v!==false&&v!==null))return {...observed,reason:'PRODUCTION_CONFIGURATION_HOLD'};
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
 if(!previous||!validId(previous.deploymentId,'dpl')||!commit(previous.gitCommit)||!aliasesOf(previous.productionDomains))return fail('PRIOR_HOSTING_REQUIRED');
 if(previous.deploymentId===result.prior.deploymentId)return fail('NEW_DEPLOYMENT_NOT_OBSERVED');
 if(previous.productionDomains.some(alias=>!result.prior.productionDomains.includes(alias)))return fail('PREVIOUS_PRODUCTION_DOMAIN_MISSING');
 return {...result,reason:'HOSTED_CANDIDATE_VERIFIED',previous:{...previous,productionDomains:[...previous.productionDomains]},
  gitRefRollback:input.remoteSha===previous.gitCommit?'SOURCE_MATCH_ONLY':'NOT_EQUIVALENT_TO_HOSTED_ROLLBACK',productAcceptance:false as const};
}
