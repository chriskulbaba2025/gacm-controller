import {createHash} from 'node:crypto';

/** Host-only authority acquisition for native signed local builders. No secrets,
 * candidate files, external workspace permissions or independent verifier inputs
 * are transferred. Every source is fetched at an immutable Git commit. */
const CHARTER='chriskulbaba2025/gacm-trial';
const GCU='chriskulbaba2025/governed-coding-upgrade-skill';
const CHARTER_DOCS=['CURRENT_STATE.md','docs/GACM_RED_QUEEN_TOKEN_EFFICIENCY_PROCESS_V1.md',
 'docs/GACM_EXECUTABLE_LAUNCH_ADMISSION_V1.md'] as const;
const GCU_DOCS=['SKILL.md','docs/VERIFICATION_INTEGRITY.md','templates/BRANCH_COVERAGE_MATRIX_TEMPLATE.md',
 'docs/MODEL_BEARING_RELEASE_GATE.md','docs/PRODUCTION_PATH_EQUIVALENCE_GATE.md',
 'docs/PRODUCTION_IDENTITY_CONTINUITY_GATE.md'] as const;
const sha40=/^[a-f0-9]{40}$/;
const digest=(b:Buffer|string)=>createHash('sha256').update(b).digest('hex');
type ReadApi=(endpoint:string)=>Promise<unknown>;
type AuthorityDoc={repository:string;commit:string;path:string;gitBlobSha:string;sha256:string;bytes:number;text:string};
export type BuilderAuthorityContext={charterCommit:string;gcuCommit:string;documents:readonly AuthorityDoc[];manifestSha256:string};
function record(x:unknown):Record<string,unknown>{
 if(!x||typeof x!=='object'||Array.isArray(x))throw Error('BUILDER_AUTHORITY_RESPONSE_INVALID');
 return x as Record<string,unknown>;
}
async function readDoc(api:ReadApi,repository:string,commit:string,path:string):Promise<AuthorityDoc>{
 const x=record(await api('repos/'+repository+'/contents/'+path+'?ref='+commit));
 if(x.type!=='file'||x.path!==path||x.encoding!=='base64'||typeof x.content!=='string'||
  typeof x.sha!=='string'||!sha40.test(x.sha)||typeof x.size!=='number'||!Number.isSafeInteger(x.size)||x.size<1||x.size>128000||x.content.length>180000)
  throw Error('BUILDER_AUTHORITY_DOCUMENT_INVALID:'+repository+'/'+path);
 const base64=x.content.replace(/\s/g,'');
 const b=Buffer.from(base64,'base64');
 if(b.toString('base64')!==base64||b.length!==x.size||
  createHash('sha1').update(Buffer.concat([Buffer.from('blob '+b.length+'\0'),b])).digest('hex')!==x.sha)
  throw Error('BUILDER_AUTHORITY_BLOB_INTEGRITY_FAILED:'+repository+'/'+path);
 const text=new TextDecoder('utf-8',{fatal:true}).decode(b);
 if(!text.trim()||text.includes('\0'))throw Error('BUILDER_AUTHORITY_DOCUMENT_EMPTY_OR_BINARY:'+path);
 return {repository,commit,path,gitBlobSha:x.sha,sha256:digest(b),bytes:b.length,text};
}
/** One Charter file at an immutable commit, with the same integrity checks. */
export async function readCharterDocument(commit:string,path:string,api:ReadApi):Promise<string>{
 if(!sha40.test(commit))throw Error('BUILDER_AUTHORITY_CHARTER_COMMIT_INVALID');
 return (await readDoc(api,CHARTER,commit,path)).text;
}
export function builderAuthorityManifest(c:BuilderAuthorityContext){
 return {schema:'GACM_BUILDER_AUTHORITY_CONTEXT_V1',charterCommit:c.charterCommit,gcuCommit:c.gcuCommit,
  documents:c.documents.map(({text,...metadata})=>metadata)};
}
export async function resolveBuilderAuthorityContext(charterCommit:string,api:ReadApi):Promise<BuilderAuthorityContext>{
 if(!sha40.test(charterCommit))throw Error('BUILDER_AUTHORITY_CHARTER_COMMIT_INVALID');
 const ref=record(await api('repos/'+GCU+'/git/ref/heads/main'));
 const object=record(ref.object);
 if(ref.ref!=='refs/heads/main'||object.type!=='commit'||typeof object.sha!=='string'||!sha40.test(object.sha))
  throw Error('BUILDER_AUTHORITY_GCU_COMMIT_INVALID');
 const gcuCommit=object.sha;
 const documents=await Promise.all([
  ...CHARTER_DOCS.map(p=>readDoc(api,CHARTER,charterCommit,p)),
  ...GCU_DOCS.map(p=>readDoc(api,GCU,gcuCommit,p))]);
 if(documents.reduce((n,d)=>n+d.bytes,0)>256000)throw Error('BUILDER_AUTHORITY_CONTEXT_TOO_LARGE');
 const context={charterCommit,gcuCommit,documents,manifestSha256:''};
 context.manifestSha256=digest(JSON.stringify(builderAuthorityManifest(context)));
 return context;
}
export function formatBuilderAuthorityContext(c:BuilderAuthorityContext):string{
 if(c.manifestSha256!==digest(JSON.stringify(builderAuthorityManifest(c)))||
  c.documents.some(d=>digest(Buffer.from(d.text,'utf8'))!==d.sha256))
  throw Error('BUILDER_AUTHORITY_CONTEXT_DRIFT');
 return [
  'HOST-VERIFIED CANONICAL SOURCE DOCUMENTS (complete text, read-only; not summaries).',
  'The protected host authority snapshot is not a sandbox input. The native host has resolved the current canonical commits and verified the exact source bytes below. Read the supplied documents as the canonical sources; do not attempt network access or protected host file reads.',
  'These documents do not expand the signed objective, permissions, scope, costs or release boundary. Apply only the requirements relevant to the frozen tranche. Separate independent verification and production or paid authorization remain mandatory.',
  'Authority context manifest SHA256: '+c.manifestSha256,
  ...c.documents.map(d=>['BEGIN VERIFIED AUTHORITY DOCUMENT '+d.repository+'@'+d.commit+':'+d.path+' SHA256 '+d.sha256,d.text,'END VERIFIED AUTHORITY DOCUMENT '+d.path].join('\n'))
 ].join('\n');
}
