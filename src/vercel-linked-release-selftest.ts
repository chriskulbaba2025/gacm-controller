import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readProductionRoutes,recoveryMatches,observeVercelLinkedProject as observe,checkVercelLinkedSettlement as settle} from './vercel-linked-release.js';

const sha='a'.repeat(40),old='b'.repeat(40);
function fixture(org:string,repo:string,repoId:number){
 const orgId='team_'+org,projectId='prj_'+repo,id='dpl_'+repo,productionDomains=[repo+'.example.org',repo+'.example.net'];
 return {repository:'https://github.com/'+org+'/'+repo+'.git',branch:'main',remoteSha:sha,binding:{orgId,projectId},
  team:{team:{id:orgId,billing:{plan:'pro'},defaultContinuousUsageKind:'metered'}},
  project:{id:projectId,accountId:orgId,autoAssignCustomDomains:true,targets:{production:{id}},ssoProtection:{deploymentType:'all_except_custom_domains'},
   link:{type:'github',org,repo,repoId,productionBranch:'main'}},
  domains:{domains:[...productionDomains.map(name=>({name,verified:true,gitBranch:null})),{name:'branch.example.com',verified:true,gitBranch:'old'}],pagination:{next:null,count:productionDomains.length+1}},
  deployment:{id,projectId,ownerId:orgId,target:'production',readyState:'READY',aliasAssigned:true,alias:[...productionDomains,'auto-branch.example.com'],
   gitSource:{type:'github',repoId,ref:'main',sha}},productionDomains};
}
for(const app of [fixture('orchard','pears',12),fixture('harbor','boats',34)]){
 test('HOSTED-ROUTING-01 '+app.repository,()=>{
  const {orgId,projectId}=app.binding,id='dpl_prior',createdAt=100;
  const d={...app.deployment,id,alias:[],source:'cli',gitSource:null,createdAt};
  const project={...app.project,targets:{production:{id}}};
  const routesFor=(patch:object={},last:unknown=project)=>readProductionRoutes(orgId,projectId,id,app.domains,url=>{
   if(url==='/v9/projects/'+projectId+'?teamId='+orgId)return last;
   const name=url.split('/')[3]!.split('?')[0]!;
   assert.ok(app.productionDomains.includes(name));
   assert.equal(url,'/v4/aliases/'+name+'?teamId='+orgId);
   return {alias:name,projectId,deploymentId:id,deployment:{id},updatedAt:200,...patch};
  });
  const routes=routesFor(),input={...app,project,deployment:d,routes};
  const result=observe(input);
  assert.equal(result.status,'HOLD');assert.equal(result.reason,'CLI_ROUTING_PRIOR_ONLY');
  assert.ok('prior' in result&&result.prior);assert.equal(result.prior.gitCommit,undefined);
  const prior=result.prior;
  const manual=observe({...input,project:{...project,autoAssignCustomDomains:false}});
  assert.equal(manual.reason,'PRODUCTION_CONFIGURATION_HOLD');
  assert.ok('prior' in manual);assert.deepEqual(manual.prior,prior);
  assert.equal(manual.status,'HOLD');
  assert.ok(recoveryMatches(prior,null,app.project.link.repoId,d));
  for(const patch of [{id:'dpl_other'},{createdAt:101},{source:'git'},{gitSource:app.deployment.gitSource}])
   assert.ok(!recoveryMatches(prior,null,app.project.link.repoId,{...d,...patch}));
  for(const patch of [{deployment:{id:'dpl_else'}},{deploymentId:'dpl_else'},{teamId:'team_else'},{projectId:'prj_else'},
   {alias:'else.test'},{redirect:'else.test'},{deletedAt:100},{updatedAt:0},{updatedAt:Date.now()+99999}])
   assert.throws(()=>routesFor(patch),/HOSTED_ALIAS_HISTORY_UNPROVEN/);
  assert.throws(()=>routesFor({},app.project),/HOSTED_TARGET_DRIFT/);
  for(const patch of [{routes:undefined},{routes:routes.slice(1)},{routes:[routes[0]!,routes[0]!]},{routes:routes.map(a=>({...a,projectId:'prj_other'}))},
   ...[{source:'unknown'},{deletedAt:100},{archivedAt:100},{createdAt:0},{alias:['wrong.example.org']},{gitSource:app.deployment.gitSource}].map(x=>({deployment:{...d,...x}}))])
   assert.ok(!('prior' in observe({...input,...patch})));
  const name=app.productionDomains[0]!;
  assert.equal(settle(input,sha,name,prior).status,'HOLD');
  assert.equal(settle(app,sha,name,prior).status,'PASS');
  assert.equal(settle(app,old,name,prior).status,'HOLD');
  assert.equal(settle({...app,deployment:{...app.deployment,alias:[]},routes:routes.map(r=>({...r,deploymentId:app.deployment.id}))},sha,name,prior).status,'PASS');
 });
 test(app.repository+' authoritative project and deployment source',()=>{
  const current=observe(app);assert.equal(current.status,'PASS');assert.equal(current.linkStatus,'PASS');
  assert.equal(current.executionAuthorized,false);assert.equal(current.zeroSpendAdmission,'HOLD');assert.equal(current.usageProof,'NOT_ESTABLISHED');
  const prior={deploymentId:'dpl_previous',gitCommit:old,productionDomains:app.productionDomains};
  const check=(deployment:unknown)=>settle({...app,deployment},sha,app.productionDomains[0]!,prior);
  const verified=check(app.deployment);assert.equal(verified.status,'PASS');assert.equal(verified.executionAuthorized,false);
  assert.equal(verified.zeroSpendAdmission,'HOLD');if('productAcceptance' in verified)assert.equal(verified.productAcceptance,false);
  assert.equal(settle(app,sha,'missing.example.org',prior).status,'HOLD');
  assert.equal(settle(app,old,app.productionDomains[0]!,prior).status,'HOLD');
  assert.equal(settle(app,sha,app.productionDomains[0]!,{...prior,deploymentId:app.deployment.id}).status,'HOLD');
  const d=app.deployment,g=d.gitSource;
  // Branch-specific generated aliases are not configured production domains and are deliberately not a gate.
  assert.equal(check({...d,alias:app.productionDomains}).status,'PASS');
  for(const patch of [{target:'preview'},{id:'dpl_wrong'},{projectId:'prj_other'},{ownerId:'team_other'},{teamId:'team_other'},
   {readyState:'BUILDING'},{aliasAssigned:false},{alias:d.alias.slice(0,1)},{gitSource:undefined,meta:g},
   ...[{sha:old},{sha:'abc'},{ref:'other'},{repoId:99},{type:'gitlab'}].map(change=>({gitSource:{...g,...change}}))])
   assert.equal(check({...d,...patch}).status,'HOLD');
  const promoted=observe({...app,deployment:{...d,gitSource:{...g,ref:'acceptance/previous',sha:old}}});
  assert.equal(promoted.linkStatus,'PASS');assert.equal(promoted.reason,'DEPLOYED_REF_MISMATCH_ROLLBACK_IDENTITY_HOLD');
  assert.ok('prior' in promoted&&promoted.prior?.gitCommit===old&&promoted.prior?.deploymentId===d.id);
  assert.ok('gitRefRollback' in promoted&&promoted.gitRefRollback==='NOT_EQUIVALENT_TO_HOSTED_ROLLBACK');
  const project=(patch:object)=>observe({...app,project:{...app.project,...patch}});
  assert.equal(project({link:undefined}).reason,'GITHUB_LINK_UNPROVEN');assert.equal(project({link:null}).reason,'LINK_ABSENT');
  for(const patch of [{paused:true},{blocked:true},{autoAssignCustomDomains:false},{accountId:'team_other'},{link:{...app.project.link,repo:'other'}},{link:{...app.project.link,productionBranch:'other'}}])
   assert.equal(project(patch).status,'HOLD');
  for(const pagination of [undefined,{}, {next:'more',count:app.domains.domains.length},{next:0,count:app.domains.domains.length},{next:null},{next:null,count:1}]) { const incomplete={...app,domains:{domains:app.domains.domains,pagination}}; assert.equal(observe(incomplete).reason,'PRODUCTION_DOMAIN_LIST_UNPROVEN'); assert.equal(settle(incomplete,sha,app.productionDomains[0]!,prior).status,'HOLD'); }
  assert.equal(observe({...app,team:{...app.team.team,defaultContinuousUsageKind:'included'}}).zeroSpendAdmission,'HOLD');
 });
}
