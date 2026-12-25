import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {open} from 'node:fs/promises';
import path from 'node:path';
import {canonical} from './batch-coordinator.js';
import {physicalAttachmentPath} from './project-authority-registry.js';
import {recordVercelLinkedProject,priorRecord} from './vercel-linked-native.js';
import {digest,type Qualification} from './hosted-decision.js';

async function retain(proof:string,value:unknown){
 const id=digest(value);
 const file=path.join(proof,'HOSTED-EVIDENCE-'+id+'.json');
 const h=await open(file,'wx',0o600);
 try{await h.writeFile(canonical(value));await h.sync()}finally{await h.close()}
 return id;
}

export async function captureProvider(team:string,project:string,deployment:string){
 assert.match(team,/^team_[a-zA-Z0-9]+$/);
 assert.match(project,/^prj_[a-zA-Z0-9]+$/);
 assert.match(deployment,/^dpl_[a-zA-Z0-9]+$/);
 assert.ok(process.platform==='win32'&&process.env.APPDATA&&path.isAbsolute(process.env.APPDATA));
 const cli=physicalAttachmentPath(path.join(process.env.APPDATA,'npm','node_modules','vercel','dist','index.js'),'file');
 const read=(...args:string[])=>JSON.parse(execFileSync(process.execPath,[cli,...args,'--scope',team,'--non-interactive'],
  {encoding:'utf8',windowsHide:true,timeout:60000,cwd:path.dirname(cli),stdio:['ignore','pipe','ignore'],maxBuffer:8388608}));
 const get=(url:string)=>read('api',url,'--raw','--method','GET');
 const account=get('/v2/teams/'+team);
 assert.ok(account.id===team&&account.membership?.confirmed===true&&account.membership.role==='OWNER'&&
  account.billing.plan==='pro'&&account.billing.currency?.toUpperCase()==='USD','HOSTED_OWNER_BILLING_REQUIRED');
 const {period,invoiceItems}=account.billing;
 const periodStart=new Date(period.start).toISOString(),periodEnd=new Date(period.end).toISOString();
 const date=(n:number)=>new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Los_Angeles'}).format(n);
 const asOf=new Date().toISOString();
 const charges=read('usage','--format','json','--from',date(period.start),'--to',date(Date.parse(asOf)),'--breakdown','daily');
 assert.ok(charges.context===account.slug&&charges.pricingUnit==='USD'&&charges.period.from===periodStart&&
  Date.parse(charges.period.to)>=Date.parse(asOf)&&Date.parse(asOf)<period.end&&charges.chargeCount>0,'HOSTED_PERIOD_DRIFT');
 // A requested interval is not a provider watermark. Require an actual
 // itemized bucket for every billing day including the current partial day.
 // The signed residual risk covers delayed charges, not missing days.
 const days=charges.breakdown?.data;
 const observed=Date.parse(asOf);
 const queryEnd=Date.parse(charges.period.to);
 assert.ok(period.start<=observed&&observed<period.end&&queryEnd<=period.end&&
  charges.breakdown.period==='daily'&&Array.isArray(days)&&days.length>0,'HOSTED_CYCLE_INVALID');
 const dates=new Set<string>();
 let dailyTotal=0;
 for(const day of days){
  assert.ok(!dates.has(day.periodKey)&&day.services.length&&Number.isFinite(day.totals.effectiveCost));
  dates.add(day.periodKey);
  dailyTotal+=day.totals.effectiveCost;
 }
 for(let day=Date.parse(date(period.start));day<=Date.parse(date(observed));day+=86400000){
  assert.ok(dates.delete(new Date(day).toISOString().slice(0,10)),'HOSTED_USAGE_DAY_MISSING');
 }
 assert.ok(!dates.size&&Math.abs(dailyTotal-charges.totals.effectiveCost)<1e-8,'HOSTED_USAGE_BUCKET_DRIFT');
 const meteredCostsUsd:number[]=[];
 let total=0;
 for(const item of charges.services){
  assert.ok(typeof item.name==='string'&&item.pricingUnit==='USD'&&Number.isFinite(item.effectiveCost)&&item.effectiveCost>=0);
  total+=item.effectiveCost;
  if(item.name!=='Pro')meteredCostsUsd.push(item.effectiveCost);
 }
 assert.ok(meteredCostsUsd.length&&Math.abs(total-charges.totals.effectiveCost)<1e-8,'HOSTED_PARTIAL_USAGE');
 const rates=invoiceItems.buildCpuMinutes.matrix;
 const usdPerCpuMinute=Math.max(...[rates.defaultUnitPrice,...Object.values(rates.dimensionPrices)].map(Number));
 const includedAllocationUsd=invoiceItems.includedAllocationUsd.quantity;
 assert.ok(Number.isFinite(usdPerCpuMinute)&&usdPerCpuMinute>0&&Number.isFinite(includedAllocationUsd)&&includedAllocationUsd>0);
 const live=get('/v9/projects/'+project+'?teamId='+team);
 const d=get('/v13/deployments/'+deployment+'?teamId='+team);
 const domains=get('/v9/projects/'+project+'/domains?teamId='+team);
 const productionDomains=domains.domains.filter((row:{gitBranch?:string;redirect?:string;customEnvironmentId?:string})=>row.gitBranch==null&&row.redirect==null&&row.customEnvironmentId==null).map((x:{name:string;verified:boolean;gitBranch?:string})=>{
  assert.ok(x.verified===true&&!x.gitBranch&&d.alias.includes(x.name),'HOSTED_DOMAIN_UNPROVEN');
  return x.name;
 }).sort();
 assert.ok(!domains.pagination?.next&&productionDomains.length&&live.id===project&&live.accountId===team&&
  live.targets.production.id===deployment&&d.id===deployment&&d.projectId===project&&(d.ownerId??d.teamId)===team&&
  d.readyState==='READY'&&d.target==='production'&&d.gitSource.type==='github'&&d.gitSource.repoId===live.link.repoId&&
  !d.deletedAt&&!d.archivedAt,'HOSTED_PRIOR_UNAVAILABLE');
 // Vercel Instant Rollback requires prior assignment to a production domain.
 // Verify the alias API independently of the deployment's alias list.
 const assignments=productionDomains.map((domain:string)=>{
  assert.match(domain,/^[a-z0-9.-]+$/);
  const alias=get('/v4/aliases/'+domain+'?teamId='+team);
  assert.ok(alias.alias===domain&&alias.projectId===project&&alias.deploymentId===deployment&&
   alias.deployment?.id===deployment&&Number.isSafeInteger(alias.updatedAt)&&alias.updatedAt<=Date.now()&&
   !alias.deletedAt,'HOSTED_ALIAS_HISTORY_UNPROVEN');
  return {domain,projectId:alias.projectId,deploymentId:alias.deploymentId,assignedAt:alias.updatedAt};
 });
 const validUntil=new Date(Math.min(period.end,Date.parse(asOf)+3600000)).toISOString();
 const usage={teamId:team,asOf,periodStart,periodEnd,currency:'USD',includedAllocationUsd,meteredCostsUsd,
  chargeCount:charges.chargeCount,usdPerCpuMinute,queryEnd:charges.period.to,lastProviderDay:days.at(-1).periodKey,delayedMetering:true};
 const {type,repoId,sha,ref}=d.gitSource;
 const recovery={id:d.id,projectId:project,teamId:team,readyState:d.readyState,target:d.target,
  gitSource:{type,repoId,sha,ref},routingTargetId:live.targets.production.id,productionDomains,
  assignments,operatorRole:account.membership.role,operation:'instant-rollback',buildCount:0,validUntil};
 return {usage,recovery};
}

export async function preserveProvider(proof:string,team:string,project:string,deployment:string){
 const {usage,recovery}=await captureProvider(team,project,deployment);
 const usageId=await retain(proof,usage);
 const recoveryId=await retain(proof,recovery);
 const {readProviderPair}=await import('./hosted-native.js');
 const records=await readProviderPair(proof,usageId,recoveryId);
 assert.equal(canonical(records),canonical({usage,recovery}),'HOSTED_READBACK_DRIFT');
 return {usage,recovery,usageId,recoveryId};
}

export async function issueHosted(proof:string,app:string,branch:string,candidate:string,tree:string,releaseId:string){
 const {readLive}=await import('./vercel-linked-native.js');
 const first=await readLive(app,branch);
 assert.equal(proof,first.store.proof);
 const o=first.observation;
 assert.ok(o.linkStatus==='PASS'&&'prior' in o&&o.prior&&'deployedRef' in o);
 const {teamId:team,projectId:project,repoId,prior}=o;
 const deployment=prior.deploymentId,domains=prior.productionDomains;
 const {usage,recovery,usageId,recoveryId}=await preserveProvider(proof,team,project,deployment);
 assert.ok(recovery.gitSource.repoId===repoId&&recovery.gitSource.sha===prior.gitCommit&&
  recovery.gitSource.ref===o.deployedRef&&canonical(domains)===canonical(recovery.productionDomains));
 const {asOf:measuredAt,periodStart,periodEnd,includedAllocationUsd:includedUsd,usdPerCpuMinute}=usage;
 const {validUntil}=recovery;
 const usedUsd=usage.meteredCostsUsd.reduce((sum,x)=>sum+x,0);
 // Vercel build step limit and elastic CPU ceiling. This is a metering estimate only.
 const maxBuildMinutes=45,maxBuildCpus=30;
 const estimatedBuildUsd=maxBuildMinutes*maxBuildCpus*usdPerCpuMinute;
 assert.ok(includedUsd-usedUsd>=estimatedBuildUsd&&Date.now()<Date.parse(validUntil),'HOSTED_INSUFFICIENT_HEADROOM');
 const {observationDigest:observation}=await recordVercelLinkedProject(app,branch);
 const retained=await priorRecord(proof,observation);
 assert.equal(canonical(retained.observation),canonical(o),'HOSTED_CAPTURE_DRIFT');
 const billingEvidence=await retain(proof,{schema:'HOSTED_CAPACITY_READBACK_V1',team,project,candidate,tree,
  measuredAt,periodStart,periodEnd,includedUsd,usedUsd,estimatedBuildUsd,currency:'USD',provider:'vercel',
  complete:true,maxBuildMinutes,maxBuildCpus,usdPerCpuMinute,sourceDigest:usageId});
 const rollback='VERIFIED_OWNER_INSTANT_ROUTING_ONLY';
 const rollbackEvidence=await retain(proof,{schema:'HOSTED_RECOVERY_READBACK_V1',team,project,deployment,
  observation,eligible:true,method:rollback,ownerOperated:true,rebuild:false,validUntil,domains,sourceDigest:recoveryId});
 const q:Qualification={schema:'HOSTED_OPERATOR_QUALIFICATION_V1',observation,releaseId,candidate,tree,team,project,
  repoId,deployment,domains:[...domains],measuredAt,validUntil,billingEvidence,rollbackEvidence,includedUsd,usedUsd,
  estimatedBuildUsd,rollback,currency:'USD',builds:1,upgrades:false,additionalServices:false};
 return {observation,qualification:await retain(proof,q)};
}
