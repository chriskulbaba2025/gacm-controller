/** Bounded parallel private dependency scanner and copier, run in a killable process. */
import {lstat,realpath,readdir,mkdir,copyFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {constants,createReadStream} from 'node:fs';
import path from 'node:path';
const [mode,source,destination]=process.argv.slice(2);
if(!['digest','copy'].includes(mode))throw Error('DEPENDENCY_UNAVAILABLE');
const base=await realpath(source);
if((await lstat(source)).isSymbolicLink())throw Error('DEPENDENCY_UNAVAILABLE');
const limit=8,maxEntries=250000,entries=[];
async function mapBounded(items,fn){let next=0;const results=new Array(items.length);
 await Promise.all(Array.from({length:Math.min(limit,items.length)},async()=>{for(;;){const i=next++;if(i>=items.length)return;results[i]=await fn(items[i]);}}));return results;}
let dirs=[{actual:base,relative:'',parents:new Set()}];
while(dirs.length){
 const discovered=await mapBounded(dirs,async dir=>{
  if(dir.parents.has(dir.actual))throw Error('DEPENDENCY_UNAVAILABLE');
  const parents=new Set(dir.parents);parents.add(dir.actual);
  if(mode==='copy')await mkdir(path.join(destination,dir.relative),{recursive:true});
  const names=(await readdir(dir.actual)).sort();
  return mapBounded(names,async name=>{
   const actual=await realpath(path.join(dir.actual,name)),rel=path.relative(base,actual);
   if(rel==='..'||rel.startsWith('..'+path.sep)||path.isAbsolute(rel))throw Error('DEPENDENCY_UNAVAILABLE');
   const st=await lstat(actual),relative=path.join(dir.relative,name);
   if(st.isDirectory())return {type:'D',actual,relative,parents};
   if(st.isFile())return {type:'F',actual,relative,size:st.size};
   throw Error('DEPENDENCY_UNAVAILABLE');
  });
 });
 const children=discovered.flat();entries.push(...dirs.map(d=>({type:'D',relative:d.relative})),...children.filter(c=>c.type==='F'));
 if(entries.length+children.length>maxEntries)throw Error('DEPENDENCY_UNAVAILABLE');
 dirs=children.filter(c=>c.type==='D');
}
const files=entries.filter(e=>e.type==='F');
await mapBounded(files,async f=>{
 const hash=createHash('sha256');for await(const chunk of createReadStream(f.actual))hash.update(chunk);f.content=hash.digest('hex');
 if(mode==='copy')await copyFile(f.actual,path.join(destination,f.relative),constants.COPYFILE_EXCL|constants.COPYFILE_FICLONE);
});
entries.sort((a,b)=>a.relative<b.relative?-1:a.relative>b.relative?1:0);
const digest=createHash('sha256');for(const e of entries)digest.update(e.type+'\0'+e.relative+'\0'+(e.type==='F'?e.size+'\0'+e.content:'')+'\0');
process.stdout.write(digest.digest('hex'));
