import path from 'node:path';
import {lstat,realpath} from 'node:fs/promises';
/** Only the trusted host environment selects authority storage; never a caller plan. */
export function trustedAuthorityRoot(env:NodeJS.ProcessEnv=process.env):string|undefined{
 const root=env.GACM_TRUSTED_AUTHORITY_ROOT;
 if(root===undefined)return undefined;
 if(!root.trim()||!path.isAbsolute(root))throw Error('TRUSTED_AUTHORITY_ROOT_INVALID');
 return path.resolve(root);
}
export function trustedProofRoot(env:NodeJS.ProcessEnv=process.env):string|undefined{
 const root=trustedAuthorityRoot(env);return root?path.join(root,'proof'):undefined;
}
const same=(a:string,b:string)=>process.platform==='win32'?path.resolve(a).toLowerCase()===path.resolve(b).toLowerCase():path.resolve(a)===path.resolve(b);
async function exactPhysical(p:string,kind:'file'|'directory'){
 const s=await lstat(p);
 if(s.isSymbolicLink()||(kind==='file'?!s.isFile():!s.isDirectory())||!same(await realpath(p),p))throw Error('TRUSTED_STORAGE_PHYSICAL_IDENTITY_DENIED');
}
export async function assertTrustedStandingStorage(proofRoot:string,ledgerRoot:string,env:NodeJS.ProcessEnv=process.env){
 const root=trustedAuthorityRoot(env),expected=trustedProofRoot(env);
 if(!root||!expected||!same(proofRoot,expected)||!same(ledgerRoot,expected))throw Error('STANDING_PROTECTED_STORAGE_REQUIRED');
 await exactPhysical(root,'directory');
 await exactPhysical(expected,'directory');
 for(const [name,child] of [['GACM_BATCH_APPROVAL_DIR','approvals'],['GACM_BATCH_CONTRACT_DIR','contracts'],['GACM_BATCH_RECIPE_DIR','recipes']] as const){
  const actual=env[name],want=path.join(root,child);
  if(!actual||!path.isAbsolute(actual)||!same(actual,want))throw Error('STANDING_TRUSTED_DIRECTORY_MISMATCH:'+name);
  await exactPhysical(want,'directory');
 }
 for(const [name,child] of [['GACM_BATCH_APPROVER_PUBLIC_KEY_FILE','keys/owner-public.pem'],['GACM_BUSINESS_MCP_DISPATCH_PUBLIC_KEY_FILE','keys/transport-public.pem'],['GACM_CANONICAL_AUTHORITY_FILE','authority/CANONICAL-AUTHORITY.md']] as const){
  const actual=env[name],want=path.join(root,child);
  if(!actual||!path.isAbsolute(actual)||!same(actual,want))throw Error('STANDING_TRUSTED_FILE_MISMATCH:'+name);
  await exactPhysical(path.dirname(want),'directory');await exactPhysical(want,'file');
 }
 if(env.GACM_BATCH_APPROVER_PUBLIC_KEY)throw Error('STANDING_PINNED_KEY_FILE_REQUIRED');
}
