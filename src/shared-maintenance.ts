/** Every attachment uses the same authority. Never rebind a signed plan in place. */
export function sharedMaintenance(installed:string,published:string){
 const current=/^[a-f0-9]{40}$/.test(installed)&&published===installed;
 return {
  current,
  governance:{installed,published,scope:'ALL_ATTACHED_PROJECTS',
   next:current?'NONE':'RECONCILE_PROTECTED_GOVERNANCE_ONCE',
   renewExistingApprovals:false,automaticActivation:false},
  production:{localBatchAuthorized:false,requiresSeparateOwnerGrant:true,
   requiredBeforeRelease:['QUALIFIED_HOST_ADAPTER','INDEPENDENT_CANDIDATE_MAPPING',
    'CURRENT_PROVIDER_TARGET','KNOWN_ROLLBACK','OWNER_SIGNATURE','SINGLE_USE_RESERVATION'],
   executionAuthorized:false}
 };
}
export function requireSharedCurrentness(installed:string,published:string){
 const status=sharedMaintenance(installed,published);
 if(!status.current)throw Error('ATTACHED_GOVERNANCE_CURRENTNESS_HOLD');
 return status;
}
