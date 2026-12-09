import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import {mkdtemp,mkdir,writeFile,rm,symlink,realpath} from 'node:fs/promises';
import {trustedProofRoot,assertTrustedStandingStorage} from './trusted-storage.js';
test('standing proof and authorization files must use one trusted physical root',async()=>{
 const root=await realpath(await mkdtemp(path.join(os.tmpdir(),'trusted-standing-fixture-')));
 try{
  for(const d of ['proof','approvals','contracts','recipes','keys','authority'])await mkdir(path.join(root,d));
  for(const f of ['keys/owner-public.pem','keys/transport-public.pem','authority/CANONICAL-AUTHORITY.md'])await writeFile(path.join(root,f),'fixture');
  const env={GACM_TRUSTED_AUTHORITY_ROOT:root,GACM_BATCH_APPROVAL_DIR:path.join(root,'approvals'),GACM_BATCH_CONTRACT_DIR:path.join(root,'contracts'),GACM_BATCH_RECIPE_DIR:path.join(root,'recipes'),GACM_BATCH_APPROVER_PUBLIC_KEY_FILE:path.join(root,'keys/owner-public.pem'),GACM_BUSINESS_MCP_DISPATCH_PUBLIC_KEY_FILE:path.join(root,'keys/transport-public.pem'),GACM_CANONICAL_AUTHORITY_FILE:path.join(root,'authority/CANONICAL-AUTHORITY.md')};
  const proof=trustedProofRoot(env)!;
  assert.equal(proof,path.join(root,'proof'));
  assert.equal(trustedProofRoot({}),undefined);
  assert.throws(()=>trustedProofRoot({GACM_TRUSTED_AUTHORITY_ROOT:'relative'}),/INVALID/);
  await assertTrustedStandingStorage(proof,proof,env);
  await assert.rejects(assertTrustedStandingStorage(proof,root,env),/REQUIRED/);
  await assert.rejects(assertTrustedStandingStorage(root,proof,env),/REQUIRED/);
  await assert.rejects(assertTrustedStandingStorage(proof,proof,{...env,GACM_BATCH_APPROVAL_DIR:root}),/MISMATCH/);
  await assert.rejects(assertTrustedStandingStorage(proof,proof,{...env,GACM_BATCH_APPROVER_PUBLIC_KEY:'fixture'}),/PINNED/);
  await rm(path.join(root,'recipes'),{recursive:true});
  await symlink(path.join(root,'contracts'),path.join(root,'recipes'),process.platform==='win32'?'junction':'dir');
  await assert.rejects(assertTrustedStandingStorage(proof,proof,env),/PHYSICAL_IDENTITY_DENIED/);
 }finally{await rm(root,{recursive:true,force:true});}
});
