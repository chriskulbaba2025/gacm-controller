import {assertPlan,frozenDigest,type BatchPlan,type BatchState} from './batch-coordinator.js';
export type ProductRunState = "ELIGIBLE" | "BLOCKED" | "DISPATCHED" | "COMPLETE" | "HOLD";
export type BlockKind = "SHARED" | "PRODUCT_ONLY";
export interface ProductScheduleEntry {
  product: string;
  priority: number;
  approved: boolean;
  state: ProductRunState;
  block?: BlockKind;
  dispatchCount: number;
}

export interface ScheduleDecision {
  action: "DISPATCH" | "STOP_SHARED_BLOCK" | "NO_ELIGIBLE_PRODUCT";
  product?: string;
  reason: string;
}

export function nextProduct(entries: readonly ProductScheduleEntry[], allowNextAfterProductBlock: boolean): ScheduleDecision {
  const deny=(reason:string):ScheduleDecision=>({action:"NO_ELIGIBLE_PRODUCT",reason});
  const ordered=[...entries].sort((a,b)=>a.priority-b.priority);
  if(new Set(ordered.map(e=>e.product)).size!==ordered.length||new Set(ordered.map(e=>e.priority)).size!==ordered.length||
    ordered.some(e=>!e.product||!Number.isSafeInteger(e.priority)||!Number.isSafeInteger(e.dispatchCount)||e.dispatchCount<0||
      !["ELIGIBLE","BLOCKED","DISPATCHED","COMPLETE","HOLD"].includes(e.state)))return deny("AMBIGUOUS_PRODUCT_SCHEDULE");
  if(ordered.some(e=>e.state==="DISPATCHED"))return deny("ACTIVE_PRODUCT_EXECUTION");
  const shared=ordered.find(e=>e.state==="HOLD"&&e.block!=="PRODUCT_ONLY"||e.state==="BLOCKED"&&e.block!=="PRODUCT_ONLY");
  if(shared)return {action:"STOP_SHARED_BLOCK",reason:"SHARED_PREREQUISITE_BLOCKED:"+shared.product};
  for(const e of ordered){
    if(e.state==="COMPLETE")continue;
    if(e.state==="BLOCKED"||e.state==="HOLD"){
      if(e.block!=="PRODUCT_ONLY"||!allowNextAfterProductBlock)return deny("PRODUCT_ONLY_BLOCK_POLICY_DENIED");
      continue;
    }
    if(!e.approved)return deny("PRODUCT_APPROVAL_UNAVAILABLE:"+e.product);
    if(e.dispatchCount!==0)return deny("PRODUCT_DISPATCH_ALREADY_RECORDED:"+e.product);
    if(e.state==="ELIGIBLE")return {action:"DISPATCH",product:e.product,reason:"NEXT_APPROVED_NATIVE_PLAN"};
  }
  return deny("NO_APPROVED_UNDISPATCHED_PRODUCT");
}


/** An operator-invoked sequence of existing, independently signed local plans.
 * This does not create authorization, a new queue, or a release mechanism. */
const productOrder=[["PRYSM","production-prysm"],["GENSEN","gensen-voice"],["EMANATE","emanate"]] as const;
export type ProductOnlyHold={batchId:string;frozenDigest:string;reason:string;classification:"PRODUCT_ONLY"};
export type SchedulePolicy={allowNextAfterProductBlock?:boolean;productOnlyHolds?:readonly ProductOnlyHold[]};
export type NativeProductInspection={state:BatchState|null;proofExists:boolean;approved:boolean;current:boolean};
export interface NativeScheduleAdapters {
  busy():Promise<boolean>;
  inspect(plan:BatchPlan):Promise<NativeProductInspection>;
  dispatchFresh(plan:BatchPlan):Promise<BatchState>;
}
export type NativeScheduleResult={decision:ScheduleDecision;state?:BatchState};
export async function executeNextProductPlan(plans:readonly BatchPlan[],adapters:NativeScheduleAdapters,policy:SchedulePolicy={}):Promise<NativeScheduleResult>{
  const deny=(reason:string):NativeScheduleResult=>({decision:{action:"NO_ELIGIBLE_PRODUCT",reason}});
  if(!Array.isArray(plans)||plans.length!==productOrder.length||new Set(plans.map(p=>p.batchId)).size!==plans.length)return deny("AMBIGUOUS_PRODUCT_PLANS");
  const ordered=productOrder.map(([product,project],i)=>({product,project,priority:i+1,plan:plans.find(p=>p.project===project) as BatchPlan|undefined}));
  if(ordered.some(e=>!e.plan))return deny("EXACT_PRODUCT_PLAN_SET_REQUIRED");
  for(const {plan:p} of ordered){
    try{assertPlan(p!);}catch{return deny("INVALID_SIGNED_PLAN_SHAPE");}
    if(!p!.projectAttachmentDigest||p!.businessDispatch||p!.standingAuthority||p!.maxProviderSpendUsd!==0||(p!.estimatedProviderSpendUsd??0)!==0)return deny("SCHEDULER_LOCAL_ZERO_SPEND_ATTACHED_PLANS_ONLY");
  }
  if(await adapters.busy())return deny("GLOBAL_EXECUTION_LOCK_BUSY");
  const entries:ProductScheduleEntry[]=[];
  for(const {product,priority,plan:p} of ordered){
    const plan=p!,i=await adapters.inspect(plan),s=i.state;
    if(s&&(s.batchId!==plan.batchId||s.frozenDigest!==frozenDigest(plan)))return deny("SCHEDULE_STATE_IDENTITY_MISMATCH:"+product);
    if(s?.phase==="COMPLETE"){
      if(s.inFlight||s.trancheIndex!==plan.tranches.length||s.accepted.map(x=>x.trancheId).join(",")!==plan.tranches.map(x=>x.id).join(","))return deny("INVALID_TERMINAL_PROOF:"+product);
      entries.push({product,priority,approved:true,state:"COMPLETE",dispatchCount:s.executionCount});continue;
    }
    if(s&&(s.phase==="HOLD"||s.phase==="FAIL")){
      const classification=policy.productOnlyHolds?.some(h=>h.classification==="PRODUCT_ONLY"&&h.batchId===plan.batchId&&h.frozenDigest===s.frozenDigest&&!!s.reason&&h.reason===s.reason);
      entries.push({product,priority,approved:true,state:"HOLD",dispatchCount:s.executionCount,block:classification&&!s.inFlight?"PRODUCT_ONLY":"SHARED"});continue;
    }
    if(s){entries.push({product,priority,approved:true,state:"DISPATCHED",dispatchCount:s.executionCount});continue;}
    if(i.proofExists)return deny("UNRECONCILED_PRODUCT_PROOF:"+product);
    entries.push({product,priority,approved:i.approved&&i.current,state:"ELIGIBLE",dispatchCount:0});
  }
  const decision=nextProduct(entries,policy.allowNextAfterProductBlock===true);
  if(decision.action!=="DISPATCH")return {decision};
  const plan=ordered.find(x=>x.product===decision.product)!.plan!;
  if(await adapters.busy())return deny("GLOBAL_EXECUTION_LOCK_BUSY");
  const again=await adapters.inspect(plan);
  if(again.state||again.proofExists||!again.approved||!again.current)return deny("PRODUCT_AUTHORITY_OR_STATE_DRIFT");
  // The actual native dispatch holds the exclusive lock and rechecks proof existence,
  // signed authority, currentness, scope and all execution limits itself.
  const state=await adapters.dispatchFresh(plan);
  if(state.batchId!==plan.batchId||state.frozenDigest!==frozenDigest(plan))throw Error("SCHEDULER_RESULT_IDENTITY_MISMATCH");
  return {decision,state};
}
