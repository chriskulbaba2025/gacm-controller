/** Owner-only enrollment, reusing the existing pinned Charter signing identity. */
import path from "node:path";
import {existsSync, mkdirSync, readFileSync, writeFileSync} from "node:fs";
import {execFileSync} from "node:child_process";
import {createPublicKey,sign,verify} from "node:crypto";
import {createInterface} from "node:readline/promises";
import {stdin,stdout} from "node:process";
import {canonical} from "../src/batch-coordinator.js";
import {PROJECT_ATTACHMENT_V1,ATTACHED_PROJECT_SCOPE,assertAttachmentBody,assertAttachmentPaths,
  assertAttachmentId,assertGitHubRemote,physicalAttachmentPath,attachmentRegistryPaths,
  readProjectAttachment,type ProjectAttachmentBody} from "../src/project-authority-registry.js";

function optional(name:string):string|undefined {
  const i=process.argv.indexOf(name);
  if(i<0)return undefined;
  if(!process.argv[i+1]||process.argv[i+1].startsWith("--"))throw Error("MISSING_"+name);
  return process.argv[i+1];
}
function required(name:string):string{
  const v=optional(name);
  if(!v)throw Error("MISSING_"+name);
  return v;
}
const keyPath=(p:string)=>process.platform==="win32"?path.resolve(p).toLowerCase():path.resolve(p);
function inside(a:string,b:string){
  const r=path.relative(keyPath(a),keyPath(b));
  return r===""||(!r.startsWith(".."+path.sep)&&r!==".."&&!path.isAbsolute(r));
}
function disjoint(a:string,b:string){
  if(inside(a,b)||inside(b,a))throw Error("ATTACHMENT_ROOTS_OVERLAP");
}
function makePhysicalDirectory(p:string):void{
  if(existsSync(p)){physicalAttachmentPath(p,"directory");return;}
  const parent=path.dirname(p);
  if(parent===p)throw Error("ATTACHMENT_DIRECTORY_PARENT_UNAVAILABLE");
  makePhysicalDirectory(parent);
  mkdirSync(p);
  physicalAttachmentPath(p,"directory");
}
function git(root:string,...args:string[]):string{
  return execFileSync("git",["-C",root,...args],{encoding:"utf8",windowsHide:true,
    timeout:30_000,env:{...process.env,GIT_TERMINAL_PROMPT:"0"}}).trim();
}
async function main(){
  const authority=attachmentRegistryPaths();
  const id=required("--id");
  assertAttachmentId(id);
  const root=physicalAttachmentPath(path.resolve(required("--root")),"directory");
  const top=git(root,"rev-parse","--show-toplevel");
  if(keyPath(top)!==keyPath(root))throw Error("ATTACHED_SOURCE_MUST_BE_GIT_TOP_LEVEL");
  const repository=git(root,"remote","get-url","origin");
  assertGitHubRemote(repository);
  const governanceRepository=optional("--governance-repository")??repository;
  assertGitHubRemote(governanceRepository);
  const executionRoot=path.resolve(optional("--execution-root")??path.join(path.dirname(root),".charter-workspaces",id));
  disjoint(root,authority.root);disjoint(root,executionRoot);disjoint(executionRoot,authority.root);
  const privatePath=physicalAttachmentPath(path.resolve(required("--private-key")),"file");
  if(inside(root,privatePath)||inside(executionRoot,privatePath))throw Error("OWNER_KEY_IN_EXECUTION_SCOPE");
  const output=path.join(authority.projects,id+".json");
  if(existsSync(output))throw Error("ATTACHMENT_ALREADY_EXISTS_OWNER_REVIEW_REQUIRED");
  const body:ProjectAttachmentBody={schema:PROJECT_ATTACHMENT_V1,projectId:id,repository,repositoryRoot:root,
    executionRoot,governanceRepository,scope:ATTACHED_PROJECT_SCOPE,registeredAt:new Date().toISOString()};
  assertAttachmentBody(body);
  console.log(JSON.stringify(body,null,2));
  console.log("Attachment grants no code execution, paid calls, push, merge, deployment or production writes.");
  const rl=createInterface({input:stdin,output:stdout});
  const answer=await rl.question("Attach this project to Charter using the existing owner signing identity? Type AUTHORIZE: ");
  rl.close();
  if(answer.trim()!=="AUTHORIZE")throw Error("OWNER_ATTACHMENT_NOT_CONFIRMED");
  const payload=Buffer.from(canonical(body));
  const signature=sign(null,payload,readFileSync(privatePath)).toString("base64");
  if(!verify(null,payload,createPublicKey(readFileSync(authority.key)),Buffer.from(signature,"base64")))
    throw Error("OWNER_KEY_PAIR_MISMATCH");
  makePhysicalDirectory(executionRoot);
  assertAttachmentPaths(body,authority.root);
  makePhysicalDirectory(authority.projects);
  writeFileSync(output,JSON.stringify({...body,signature})+"\n",{flag:"wx"});
  const verified=readProjectAttachment(id);
  console.log(JSON.stringify({result:"ATTACHED",project:id,repository,projectAttachmentDigest:verified.digest,
    executionAuthorized:false,nextAction:"npm run project:attachment:info -- "+id},null,2));
}
main().catch(error=>{console.error("PROJECT_ATTACHMENT_HOLD: "+(error instanceof Error?error.message:String(error)));process.exitCode=2;});
