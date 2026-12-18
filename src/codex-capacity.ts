/** Native, zero-model-dispatch account capacity snapshot, using the existing
 * Codex app-server account/rateLimits/read RPC. No credential or account details
 * are written. A capacity read is not a reservation or guaranteed future usage. */
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
type Window={usedPercent:number;windowDurationMins:number;resetsAt:number|null};
export type CapacitySnapshot={status:'PASS';observedAt:string;windows:Window[];modelDispatched:false;providerCalls:0};
export function evaluateCapacity(raw:unknown,now=new Date()):CapacitySnapshot{
 const x=raw as {rateLimits?:{primary?:unknown;secondary?:unknown;rateLimitReachedType?:unknown}};
 const r=x?.rateLimits;
 if(!r||r.rateLimitReachedType)throw Error('CODEX_CAPACITY_UNAVAILABLE_OR_LIMIT_REACHED');
 const values=[r.primary,r.secondary].filter(x=>x!==null&&x!==undefined);
 if(!values.length)throw Error('CODEX_CAPACITY_WINDOW_UNKNOWN');
 const windows=values.map(v=>{const w=v as Window;if(!Number.isFinite(w.usedPercent)||w.usedPercent<0||w.usedPercent>100||!Number.isFinite(w.windowDurationMins)||w.windowDurationMins<=0||!(w.resetsAt===null||Number.isFinite(w.resetsAt)))throw Error('CODEX_CAPACITY_WINDOW_INVALID');if(w.usedPercent>=100)throw Error('CODEX_SUBSCRIPTION_CAPACITY_EXHAUSTED');return {usedPercent:w.usedPercent,windowDurationMins:w.windowDurationMins,resetsAt:w.resetsAt};});
 return {status:'PASS',observedAt:now.toISOString(),windows,modelDispatched:false,providerCalls:0};
}
export async function readCodexCapacity(cli:string,cwd:string,timeoutMs=30000):Promise<CapacitySnapshot>{
 const child=spawn(process.execPath,[cli,'app-server','--listen','stdio://'],{cwd,stdio:['pipe','pipe','ignore'],windowsHide:true});
 const rl=createInterface({input:child.stdout});let next=0;const pending=new Map<number,{resolve:(v:unknown)=>void;reject:(e:Error)=>void}>();
 const deny=()=>{for(const p of pending.values())p.reject(Error('CODEX_CAPACITY_RPC_UNAVAILABLE'));pending.clear();};
 child.once('error',deny);child.once('exit',deny);child.stdin.on('error',deny);
 rl.on('line',l=>{if(l.length>1048576){deny();child.kill();return;}try{const m=JSON.parse(l);const p=pending.get(m.id);if(!p)return;pending.delete(m.id);if(m.error)p.reject(Error('CODEX_CAPACITY_RPC_REJECTED'));else p.resolve(m.result);}catch{/* unsolicited non-RPC line */}});
 const request=(method:string,params?:unknown)=>new Promise<unknown>((resolve,reject)=>{const id=++next;pending.set(id,{resolve,reject});child.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,...(params===undefined?{}:{params})})+'\n');});
 const timer=setTimeout(()=>{deny();child.kill();},Math.max(1,Math.min(30000,timeoutMs)));
 try{await request('initialize',{clientInfo:{name:'omnipressence-charter-readiness',version:'1.0'}});child.stdin.write(JSON.stringify({jsonrpc:'2.0',method:'initialized'})+'\n');return evaluateCapacity(await request('account/rateLimits/read'));}
 finally{clearTimeout(timer);rl.close();child.stdin.end();child.kill();}
}
