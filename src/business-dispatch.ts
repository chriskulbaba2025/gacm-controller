import {createPublicKey,verify} from 'node:crypto';
import {mkdir,open,readFile} from 'node:fs/promises';
import path from 'node:path';
import {frozenDigest,type BatchPlan} from './batch-coordinator.js';
import {projectConfig} from './config.js';
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const canonical=(o:Record<string,unknown>)=>JSON.stringify(Object.fromEntries(Object.entries(o).sort(([a],[b])=>a<b?-1:a>b?1:0)));
type TrustedTransport={issuer:string;ownerId:string;publicKey:string;ledgerRoot:string};
export type BusinessDispatchTicket={schema:string;issuer:string;audience:string;actorId:string;project:string;businessProject:string;
 batchId:string;authorityRecord:string;frozenDigest:string;issuedAt:number;expiresAt:number;jti:string;signature:string};
export async function configuredBusinessTransport():Promise<TrustedTransport>{
 const issuer=process.env.GACM_BUSINESS_MCP_RESOURCE,ownerId=process.env.GACM_BUSINESS_MCP_OWNER_ID,
  keyPath=process.env.GACM_BUSINESS_MCP_DISPATCH_PUBLIC_KEY_FILE;
 if(process.env.GACM_BUSINESS_MCP_DISPATCH_ENABLED!=='true'||!issuer||!ownerId||!uuid.test(ownerId)||!keyPath||!path.isAbsolute(keyPath))
  throw Error('BUSINESS_TRANSPORT_NOT_CONNECTED');
 const url=new URL(issuer);
 if(url.protocol!=='https:'||url.pathname!=='/mcp'||url.username||url.password||url.search||url.hash||url.toString()!==issuer)
  throw Error('BUSINESS_TRANSPORT_RESOURCE_INVALID');
 const publicKey=await readFile(keyPath,'utf8');
 const ownerKeyFile=process.env.GACM_BATCH_APPROVER_PUBLIC_KEY_FILE;
 const ownerKey=process.env.GACM_BATCH_APPROVER_PUBLIC_KEY||(ownerKeyFile?await readFile(ownerKeyFile,'utf8'):'');
 if(!ownerKey)throw Error('OWNER_APPROVAL_KEY_UNAVAILABLE');
 const a=createPublicKey(publicKey),b=createPublicKey(ownerKey);
 if(a.asymmetricKeyType!=='ed25519'||b.asymmetricKeyType!=='ed25519'||
    a.export({type:'spki',format:'der'}).equals(b.export({type:'spki',format:'der'})))
  throw Error('BUSINESS_TRANSPORT_KEY_SEPARATION_REQUIRED');
 return {issuer,ownerId,publicKey,ledgerRoot:path.join(projectConfig('gacm').proofRoot,'business-dispatch-receipts')};
}
export function verifyBusinessTicket(plan:BatchPlan,raw:unknown,config:TrustedTransport,now=Math.floor(Date.now()/1000)):BusinessDispatchTicket{
 if(plan.businessDispatch!=='BUSINESS_MCP_V1'||plan.project!=='prysm'||!plan.existingWorkspace||
    !raw||typeof raw!=='object'||Array.isArray(raw))throw Error('BUSINESS_TRANSPORT_ASSERTION_REQUIRED');
 const t=raw as BusinessDispatchTicket;
 const {signature,...body}=t;
 const fields=['schema','issuer','audience','actorId','project','businessProject','batchId','authorityRecord','frozenDigest','issuedAt','expiresAt','jti'];
 if(Object.keys(body).sort().join(',')!==fields.sort().join(',')||typeof signature!=='string'||signature.length!==88||
   t.schema!=='OMNI_CHARTER_DISPATCH_ASSERTION_V1'||t.issuer!==config.issuer||t.audience!=='prysm-gacm-governed-execution'||
   t.actorId!==config.ownerId||t.project!==plan.project||t.businessProject!=='P07'||t.batchId!==plan.batchId||
   t.authorityRecord!==plan.approval.authorityRecord||t.frozenDigest!==frozenDigest(plan)||t.frozenDigest!==plan.approval.frozenDigest||
   !uuid.test(t.jti)||!Number.isSafeInteger(t.issuedAt)||!Number.isSafeInteger(t.expiresAt)||
   t.issuedAt>now||t.expiresAt<=now||t.expiresAt<=t.issuedAt||t.expiresAt-t.issuedAt>60)
  throw Error('BUSINESS_TRANSPORT_ASSERTION_DENIED');
 const key=createPublicKey(config.publicKey);
 if(key.asymmetricKeyType!=='ed25519'||!verify(null,Buffer.from(canonical(body)),key,Buffer.from(signature,'base64')))
  throw Error('BUSINESS_TRANSPORT_SIGNATURE_DENIED');
 return t;
}
export async function consumeBusinessTicket(plan:BatchPlan,raw:unknown,config:TrustedTransport){
 const t=verifyBusinessTicket(plan,raw,config);
 await mkdir(config.ledgerRoot,{recursive:true});
 const file=path.join(config.ledgerRoot,t.jti+'.json');
 let handle;
 try{handle=await open(file,'wx');}catch(e){if((e as NodeJS.ErrnoException).code==='EEXIST')throw Error('BUSINESS_TRANSPORT_REPLAY_DENIED');throw e;}
 try{await handle.writeFile(JSON.stringify({schema:t.schema,jti:t.jti,issuer:t.issuer,project:t.project,batchId:t.batchId,
   frozenDigest:t.frozenDigest,expiresAt:t.expiresAt,consumedAt:new Date().toISOString()})+'\n');await handle.sync();}
 finally{await handle.close();}
}
