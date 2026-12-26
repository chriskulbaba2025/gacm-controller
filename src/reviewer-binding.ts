type Binding = {
  independentReviewer?: { model:string; effort:string };
  executionKind?: string;
  model:string;
  reasoningEffort:string;
  preparationProtocol?:string;
  permitsProductionMutation:boolean;
  permitsPushMergeDeployPublish:boolean;
  permitsSubagents:boolean;
  maxProviderSpendUsd:number;
};

// A reviewer is never a fallback executor. The identity must be in the plan
// before the frozen digest is reviewed. Legacy grants retain their original rule.
export function assertReviewerBinding(plan:Binding):void {
  const r=plan.independentReviewer;
  if(r===undefined)return;
  if(!r || Object.keys(r).sort().join(',')!=='effort,model' ||
     r.model!=='gpt-6.2-sol' || r.effort!=='medium' ||
     plan.executionKind!=='DETERMINISTIC_IDENTITY_V1' ||
     plan.preparationProtocol!=='GACM_CANONICAL_PREPARATION_V1' ||
     plan.model!=='deterministic'||plan.reasoningEffort!=='none' ||
     plan.permitsProductionMutation!==false || plan.permitsPushMergeDeployPublish!==false ||
     plan.permitsSubagents!==false || plan.maxProviderSpendUsd!==0)
    throw Error('INDEPENDENT_REVIEWER_BINDING_DENIED');
}

export function matchesIndependentReviewer(plan:Binding,receipt:{model?:unknown;effort?:unknown}):boolean {
  assertReviewerBinding(plan);
  const expected=plan.independentReviewer??{model:plan.model,effort:plan.reasoningEffort};
  return receipt.model===expected.model && receipt.effort===expected.effort;
}
