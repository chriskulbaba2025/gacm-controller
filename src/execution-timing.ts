/** Runtime limits are part of the signed plan. Never reinterpret a numeric grant. */
export const UNTIL_OUTCOME = 'UNTIL_OUTCOME_V1' as const;
export type BatchDuration = number | typeof UNTIL_OUTCOME;
export const SIGNED_BATCH_EXPIRY_BUFFER_SECONDS = 1800;

export function validDuration(value:unknown):value is BatchDuration {
 return value===UNTIL_OUTCOME ||
  (typeof value==='number' && Number.isSafeInteger(value) && value>0 && value<=28800);
}

export function batchDeadlineMs(duration:BatchDuration,startedAt:string):number|null {
 const start=Date.parse(startedAt);
 if(!Number.isFinite(start)||!validDuration(duration))throw Error('INVALID_BATCH_CLOCK');
 return duration===UNTIL_OUTCOME?null:start+duration*1000;
}

/** Historical signatures cover admission. A live check also checks expiry now. */
export function approvalCoversBatchWindow(duration:BatchDuration,expiresAt:string,startedAt:string):boolean {
 const expiry=Date.parse(expiresAt),start=Date.parse(startedAt);
 if(!validDuration(duration)||!Number.isFinite(expiry)||!Number.isFinite(start))return false;
 const required=duration===UNTIL_OUTCOME?start:start+duration*1000;
 return expiry>required+SIGNED_BATCH_EXPIRY_BUFFER_SECONDS*1000;
}

export function codexTimeoutMs(duration:BatchDuration,sessionSeconds:number|undefined,remainingMs:number):number|null {
 if(!validDuration(duration))throw Error('INVALID_BATCH_BOUNDS');
 if(duration===UNTIL_OUTCOME){
  if(sessionSeconds!==undefined)throw Error('CONFLICTING_CODEX_TIMING');
  return null;
 }
 if(!Number.isFinite(remainingMs)||remainingMs<=0)throw Error('BATCH_DURATION_LIMIT');
 return Math.min((sessionSeconds??900)*1000,remainingMs);
}

/** Reuse the verified launch authority expiry. No derived runtime allowance or renewal. */
export function approvalExpiryForSigning(registered:string|undefined,requested?:string):string {
 if(typeof registered!=='string'||!Number.isFinite(Date.parse(registered)))throw Error('REGISTERED_APPROVAL_EXPIRY_REQUIRED');
 if(requested===undefined)return new Date(registered).toISOString();
 if(!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(requested)||
    !Number.isFinite(Date.parse(requested))||new Date(requested).toISOString()!==requested.replace(/(\d\d:\d\d:\d\d)Z$/,'$1.000Z'))
  throw Error('EXPLICIT_OWNER_APPROVAL_EXPIRY_UTC_REQUIRED');
 if(Date.parse(requested)>Date.parse(registered))throw Error('APPROVAL_EXCEEDS_REGISTERED_READINESS');
 return requested;
}
