/** Signed transitive verifier-input declarations. The independent review must
 * establish dynamic/subprocess closure; this gate mechanically verifies declared
 * ownership, bytes and discoverable references. Unknown dynamic inputs are not
 * made authoritative by this static scanner. */
import {createHash} from 'node:crypto';
import {readFile,lstat,realpath} from 'node:fs/promises';
import path from 'node:path';
import {gitBaselineBytes,verifierInputs,type IntegrityCheck} from './verifier-integrity.js';
export type ReviewedInputManifest={schema:'GACM_REVIEWED_TRANSITIVE_VERIFIER_INPUTS_V1';verifierFiles:Array<{path:string;sha256:string;role:'ASSERTION'|'RUNNER'|'CONFIG'|'FIXTURE'|'LOCKFILE';baselinePath?:string}>;productInputs:string[];assertionMode?:'FROZEN_INLINE';assertionSha256?:string};
type ReviewedCheck=IntegrityCheck&{reviewedInputs?:ReviewedInputManifest};
const sha=(b:Buffer)=>createHash('sha256').update(b).digest('hex');
async function readPinnedBaseline(file:string,digest:string):Promise<Buffer|null>{
 if(!path.isAbsolute(file)||!/^[a-f0-9]{64}$/.test(digest))return null;
 try{const st=await lstat(file);if(!st.isFile()||st.isSymbolicLink()||!same(await realpath(file),file))return null;const bytes=await readFile(file);return sha(bytes)===digest?bytes:null;}catch{return null;}
}
const same=(a:string,b:string)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
const safe=(v:string)=>typeof v==='string'&&v.length<=300&&!path.isAbsolute(v)&&!path.win32.isAbsolute(v)&&!v.includes('\\')&&!v.includes(':')&&v.split('/').every(s=>s&&s!=='.'&&s!=='..'&&s.toLowerCase()!=='.git'&&!/[. ]$/.test(s));
const pathlike=/\.(?:m?[jt]sx?|cjs|cts|mts|json|py|yaml|yml|txt|html|csv|lock)$/i;
export function reviewedCheckForPlan(plan:{reviewedVerifierInputs?:Record<string,{inputFiles:string[];reviewedInputs:ReviewedInputManifest}>},trancheId:string,c:IntegrityCheck):ReviewedCheck{
 const entry=plan.reviewedVerifierInputs?.[trancheId+':'+c.id];
 return entry?{...c,inputFiles:[...entry.inputFiles],reviewedInputs:entry.reviewedInputs}:c as ReviewedCheck;
}
export async function assertReviewedTransitiveInputs(root:string,startSha:string,c:ReviewedCheck,exactBytes=true){
 const m=c.reviewedInputs;
 if(!m||m.schema!=='GACM_REVIEWED_TRANSITIVE_VERIFIER_INPUTS_V1'||!Array.isArray(m.verifierFiles)||!Array.isArray(m.productInputs))throw Error('TRANSITIVE_VERIFIER_MANIFEST_REQUIRED:'+c.id);
 const inlineAssertion=m.assertionMode==='FROZEN_INLINE'&&c.executable==='node'&&c.args[0]==='-e'&&typeof c.args[1]==='string'&&m.assertionSha256===sha(Buffer.from(c.args[1]));
 if(m.assertionMode!==undefined&&(!inlineAssertion||m.assertionSha256===undefined))throw Error('FROZEN_INLINE_ASSERTION_BINDING_INVALID:'+c.id);
 const verifier=new Set<string>(),product=new Set<string>(),physical=await realpath(root);
 for(const p of m.productInputs){if(!safe(p)||product.has(p)||/(?:^|[/.])(?:tests?|__tests__|spec)(?:[/.]|$)/i.test(p))throw Error('VERIFIER_PRODUCT_ROLE_DENIED:'+c.id+':'+p);product.add(p);}
 const contents=new Map<string,Buffer>();
 for(const f of m.verifierFiles){
  if(!safe(f.path)||verifier.has(f.path)||product.has(f.path)||!/^[a-f0-9]{64}$/.test(f.sha256)||!['ASSERTION','RUNNER','CONFIG','FIXTURE','LOCKFILE'].includes(f.role))throw Error('TRANSITIVE_VERIFIER_INPUT_INVALID:'+c.id);
  verifier.add(f.path);let p=physical;
  for(const part of f.path.split('/')){p=path.join(p,part);const st=await lstat(p);if(st.isSymbolicLink()||!same(await realpath(p),p))throw Error('TRANSITIVE_VERIFIER_INPUT_LINK_DENIED:'+c.id+':'+f.path);}
  const st=await lstat(p);if(!st.isFile()||st.size>64*1024*1024)throw Error('TRANSITIVE_VERIFIER_INPUT_TYPE_DENIED:'+c.id+':'+f.path);
  const baseline=f.baselinePath?await readPinnedBaseline(f.baselinePath,f.sha256):await gitBaselineBytes(root,startSha,f.path);
  if(!baseline||sha(baseline)!==f.sha256||(exactBytes&&!baseline.equals(await readFile(p))))throw Error('TRANSITIVE_VERIFIER_INPUT_BASELINE_DRIFT:'+c.id+':'+f.path);
  // Multi-tranche plans retain their existing frozen-control policy. That
  // gate can restore this exact baseline. Scan the reviewed baseline closure here.
  contents.set(f.path,baseline);
 }
 if(!m.verifierFiles.some(f=>f.role==='ASSERTION')&&!inlineAssertion)throw Error('INDEPENDENT_ASSERTION_OWNERSHIP_REQUIRED:'+c.id);
 for(const file of verifierInputs(c))if(!verifier.has(file))throw Error('DIRECT_VERIFIER_INPUT_NOT_MANIFESTED:'+c.id+':'+file);
 for(const file of verifier)if(!c.inputFiles?.includes(file))throw Error('VERIFIER_INPUT_NOT_IN_FROZEN_CONTROL:'+c.id+':'+file);
 // Discover literal relative references in reviewed code and static manifests.
 // A path that actually resolves to a candidate file must be classified; source
 // imports without an extension are resolved against common JS/TS variants.
 for(const [name,bytes] of contents){
  if(!/\.(?:m?[jt]sx?|cjs|cts|mts|py|json)$/i.test(name))continue;
  const text=bytes.toString('utf8');
  for(const match of text.matchAll(/['"]((?:\.\.?\/|[A-Za-z0-9_@-]+\/)[^'"\r\n]{1,200})['"]/g)){
   const literal=match[1];if(!literal.startsWith('.')&&!pathlike.test(literal))continue;
   const bases=literal.startsWith('.')?[path.posix.normalize(path.posix.join(path.posix.dirname(name),literal))]:[path.posix.normalize(literal),path.posix.normalize(path.posix.join(path.posix.dirname(name),literal))];
   for(const candidate of new Set(bases.flatMap(b=>[b,...(!path.extname(b)?['.ts','.tsx','.js','.mjs','.json','/index.ts','/index.js'].map(ext=>b+ext):b.endsWith('.js')?[b.slice(0,-3)+'.ts',b.slice(0,-3)+'.tsx']:[])]))){
    if(!safe(candidate))throw Error('TRANSITIVE_VERIFIER_REFERENCE_ESCAPE:'+c.id+':'+name);
    try{const st=await lstat(path.join(physical,candidate));if(st.isFile()&&!verifier.has(candidate)&&!product.has(candidate))throw Error('TRANSITIVE_VERIFIER_REFERENCE_UNDECLARED:'+c.id+':'+candidate);}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT'&&(e as NodeJS.ErrnoException).code!=='ENOTDIR')throw e;}
   }
  }
 }
 return {verifierFiles:[...verifier].sort(),productInputs:[...product].sort()};
}
