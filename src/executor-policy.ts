/**
 * Signed executor model policy (Charter systemic correction F).
 *
 * The owner chooses, inside the signed plan, which Codex model/effort starts a
 * tranche and which model/effort to escalate to. Because the policy is part of
 * the frozen plan digest, nothing can change it without a new owner signature.
 *
 * Escalation happens ONLY after an independent-verifier FAIL (a product defect a
 * stronger model may fix). Usage limits, authentication, sandbox, missing inputs,
 * scope/authority, verifier infrastructure and unknown failures already stop the
 * batch for owner intervention and never escalate. The tranche attempt bound
 * (max 3) still ends the tranche in HOLD for intervention.
 *
 * Plans without `executorPolicy` keep their exact legacy behaviour.
 */
export type ExecutorChoice={model:string;reasoningEffort:string};
export type ExecutorPolicy={
 schema:'GACM_EXECUTOR_POLICY_V1';
 start:ExecutorChoice;
 /** Optional. When absent, every attempt uses `start`. */
 escalateTo?:ExecutorChoice;
 /** Independent-verifier FAILs in this tranche before escalating. Default 1. */
 escalateAfterFailures?:1|2;
};
export type PolicyPlanShape={model:string;reasoningEffort:string;executorPolicy?:ExecutorPolicy;executionKind?:'DETERMINISTIC_IDENTITY_V1'};

/** The established default executor. Anything else is a non-default executor and
 * inherits the restricted scope previously applied to Terra. */
export const DEFAULT_EXECUTOR:Readonly<ExecutorChoice>=Object.freeze({model:'gpt-5.6-luna',reasoningEffort:'medium'});
/** Models frozen into a new unsigned attached draft that names none. The owner still signs both. */
const PREPARED_START:Readonly<ExecutorChoice>=Object.freeze({model:'gpt-6.2-sol',reasoningEffort:'medium'});
const PREPARED_ESCALATION:Readonly<ExecutorChoice>=Object.freeze({model:'gpt-6.3-astra',reasoningEffort:'medium'});
/** Escalates after the first independent FAIL, so a three-attempt tranche gets one Sol and at most two Astra attempts. */
export function preparedExecutorPolicy(maxAttempts:readonly number[]):ExecutorPolicy{
 return {schema:'GACM_EXECUTOR_POLICY_V1',start:{...PREPARED_START},
  // A plan without a second attempt can never reach the escalation model, so do not ask the owner to sign for it.
  ...(maxAttempts.some(n=>n>1)?{escalateTo:{...PREPARED_ESCALATION},escalateAfterFailures:1 as const}:{})};
}
/** What the owner is asked to approve. Plans without a policy keep the established wording. */
export function describeExecutors(p:PolicyPlanShape):string{
 const start=`model ${p.model}, effort ${p.reasoningEffort}`,x=p.executorPolicy;
 if(!x?.escalateTo)return start;
 return `${start}, moving to model ${x.escalateTo.model}, effort ${x.escalateTo.reasoningEffort} after ${x.escalateAfterFailures??1} failed independent check(s) in a tranche`;
}
const MODEL_ID=/^[a-z0-9][a-z0-9._-]{1,63}$/;
const EFFORT=/^[a-z]{3,12}$/;

const same=(a:ExecutorChoice,b:ExecutorChoice)=>a.model===b.model&&a.reasoningEffort===b.reasoningEffort;
const validChoice=(c:unknown):c is ExecutorChoice=>!!c&&typeof c==='object'&&!Array.isArray(c)&&
 Object.keys(c).sort().join(',')==='model,reasoningEffort'&&
 typeof (c as ExecutorChoice).model==='string'&&MODEL_ID.test((c as ExecutorChoice).model)&&
 typeof (c as ExecutorChoice).reasoningEffort==='string'&&EFFORT.test((c as ExecutorChoice).reasoningEffort);

/** Structural validation. Model existence/effort support is verified against the installed Codex catalog at preflight. */
export function assertExecutorPolicy(p:PolicyPlanShape):void{
 const legacy={model:p.model,reasoningEffort:p.reasoningEffort};
 if(p.executionKind==='DETERMINISTIC_IDENTITY_V1'){if(p.model!=='deterministic'||p.reasoningEffort!=='none'||p.executorPolicy!==undefined)throw Error('DETERMINISTIC_EXECUTOR_IDENTITY_DENIED');return;}
 if(p.executorPolicy===undefined){
  // Legacy plans: exactly the previously authorized pair set.
  if(!['gpt-5.6-luna','gpt-5.6-terra'].includes(p.model)||p.reasoningEffort!=='medium')throw Error('UNAUTHORIZED_MODEL_OR_EFFORT');
  return;
 }
 const x=p.executorPolicy;
 if(!x||typeof x!=='object'||Array.isArray(x)||x.schema!=='GACM_EXECUTOR_POLICY_V1'||
    Object.keys(x).some(k=>!['schema','start','escalateTo','escalateAfterFailures'].includes(k)))throw Error('INVALID_EXECUTOR_POLICY');
 if(!validChoice(x.start)||(x.escalateTo!==undefined&&!validChoice(x.escalateTo)))throw Error('INVALID_EXECUTOR_POLICY_MODEL_OR_EFFORT');
 // plan.model/reasoningEffort stay the STARTING executor so every existing consumer (status, receipts, review) remains truthful.
 if(!validChoice(legacy)||!same(legacy,x.start))throw Error('EXECUTOR_POLICY_START_MISMATCH');
 if(x.escalateTo&&same(x.start,x.escalateTo))throw Error('EXECUTOR_POLICY_ESCALATION_NOT_DIFFERENT');
 if(x.escalateAfterFailures!==undefined&&(x.escalateTo===undefined||![1,2].includes(x.escalateAfterFailures)))
  throw Error('INVALID_EXECUTOR_POLICY_ESCALATION_THRESHOLD');
}

/** Every executor the signed plan may use. */
export function policyChoices(p:PolicyPlanShape):ExecutorChoice[]{
 const start={model:p.model,reasoningEffort:p.reasoningEffort};
 return p.executorPolicy?.escalateTo?[start,p.executorPolicy.escalateTo]:[start];
}
export function usesNonDefaultExecutor(p:PolicyPlanShape):boolean{
 return policyChoices(p).some(c=>!same(c,DEFAULT_EXECUTOR));
}
export function usesModel(p:PolicyPlanShape,model:string):boolean{
 return policyChoices(p).some(c=>c.model===model);
}

/** Executor for the next attempt, given independent-verifier FAILs already counted in this tranche. */
export function executorForAttempt(p:PolicyPlanShape,modelFixableFailures:number):ExecutorChoice&{escalated:boolean}{
 const start={model:p.model,reasoningEffort:p.reasoningEffort};
 const x=p.executorPolicy;
 if(!x?.escalateTo)return {...start,escalated:false};
 return modelFixableFailures>=(x.escalateAfterFailures??1)?{...x.escalateTo,escalated:true}:{...start,escalated:false};
}
/** Executors that attempt N could legitimately use (for launch dry-runs). */
export function possibleExecutorsForAttempt(p:PolicyPlanShape,attempt:number):ExecutorChoice[]{
 const c=policyChoices(p);
 if(c.length===1||attempt<=1)return [c[0]];
 const threshold=p.executorPolicy?.escalateAfterFailures??1;
 return attempt-1>=threshold?c:[c[0]];
}
/** Only an allowed executor of this plan may appear in a receipt. */
export function isPolicyExecutor(p:PolicyPlanShape,model:string,effort:string):boolean{
 return policyChoices(p).some(c=>c.model===model&&c.reasoningEffort===effort);
}

/** An independent FAIL is model-fixable only when it is (or is not contradicted as) a product defect. */
export function verificationFailIsModelFixable(r:{status:string;failureClass?:string}):boolean{
 return r.status==='FAIL'&&(r.failureClass===undefined||r.failureClass==='PRODUCT_DEFECT');
}

export type ModelCatalogEntry={slug:string;visibility?:string;supportedEfforts:string[]};
/** Parse `codex debug models` output. Throws on anything unexpected (fail closed). */
export function parseCodexModelCatalog(raw:string):ModelCatalogEntry[]{
 let j:unknown;try{j=JSON.parse(raw);}catch{throw Error('EXECUTOR_MODEL_CATALOG_UNPARSEABLE');}
 const models=(j as {models?:unknown})?.models;
 if(!Array.isArray(models)||!models.length)throw Error('EXECUTOR_MODEL_CATALOG_EMPTY');
 return models.map(m=>{
  const x=m as {slug?:unknown;visibility?:unknown;supported_reasoning_levels?:unknown};
  if(typeof x.slug!=='string'||!Array.isArray(x.supported_reasoning_levels))throw Error('EXECUTOR_MODEL_CATALOG_INVALID');
  const efforts=x.supported_reasoning_levels.map(e=>typeof e==='string'?e:(e as {effort?:unknown})?.effort).filter((e):e is string=>typeof e==='string');
  return {slug:x.slug,visibility:typeof x.visibility==='string'?x.visibility:undefined,supportedEfforts:efforts};
 });
}
export type ModelAvailability={schema:'GACM_EXECUTOR_MODEL_AVAILABILITY_V1';status:'READY'|'HOLD';reason?:string;
 choices:Array<ExecutorChoice&{available:boolean;effortSupported:boolean;visibility?:string}>};
/** Pure check: every executor the plan may use exists in the installed catalog with that effort. */
export function evaluateModelAvailability(p:PolicyPlanShape,catalog:ModelCatalogEntry[]):ModelAvailability{
 const choices=policyChoices(p).map(c=>{const e=catalog.find(m=>m.slug===c.model);
  return {...c,available:!!e,effortSupported:!!e&&e.supportedEfforts.includes(c.reasoningEffort),visibility:e?.visibility};});
 const missing=choices.find(c=>!c.available),effort=choices.find(c=>c.available&&!c.effortSupported);
 return {schema:'GACM_EXECUTOR_MODEL_AVAILABILITY_V1',choices,
  status:missing||effort?'HOLD':'READY',
  ...(missing?{reason:'EXECUTOR_MODEL_UNAVAILABLE:'+missing.model}:effort?{reason:'EXECUTOR_EFFORT_UNSUPPORTED:'+effort.model+':'+effort.reasoningEffort}:{})};
}
