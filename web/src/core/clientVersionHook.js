export const CLIENT_PROTOCOL=2;
let locked=false,wrapped=false;
export const isClientVersionLocked=()=>locked;
export const isApiV1Url=(input,base='http://localhost')=>{
  const raw=typeof input==='string'?input:input?.url||'';
  if(!raw)return false;
  try{return new URL(raw,base).pathname.startsWith('/api/v1/')}catch{return raw.includes('/api/v1/')}
};
export function installClientVersionHook(win=globalThis,onLock=null){
  if(!win||typeof win.fetch!=='function'||wrapped)return false;
  const orig=win.fetch.bind(win);
  const show=onLock||(d=>import('../ui/clientVersionLock.js').then(m=>m.showClientVersionLock(d)).catch(()=>{}));
  const next=async(input,init)=>{
    if(!isApiV1Url(input,win.location?.origin||'http://localhost'))return orig(input,init);
    if(locked)throw Object.assign(new Error('client_outdated'),{code:'client_outdated',status:426});
    const h=new Headers(init?.headers??(input instanceof Request?input.headers:undefined));
    if(!h.has('X-Emperor-Client'))h.set('X-Emperor-Client',String(CLIENT_PROTOCOL));
    const r=await orig(input,{...(init||{}),headers:h});
    if(r?.status===426)try{const d=await(r.clone?r.clone():r).json();if(d?.code==='client_outdated'){locked=true;Promise.resolve(show(d)).catch(()=>{})}}catch{}
    return r;
  };
  try{win.fetch=next;}catch{
    try{Object.defineProperty(win,'fetch',{value:next,writable:true,configurable:true,enumerable:true});}catch{return false;}
  }
  wrapped=true;
  return true;
}
export const _resetHookForTest=()=>{wrapped=false;locked=false};
