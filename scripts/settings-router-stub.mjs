// Fix 928: the router of the browser tests of the Settings page. The page shown follows the address, so the stub keeps one:
// window.__hash is the part after #, window.__went the addresses that were opened.
export const settingsRouterStub = `import React,{useEffect,useState} from 'react';
const all=new Set();
const go=({href,to,hash,search})=>{const q=search&&typeof search==='object'?new URLSearchParams(Object.entries(search).filter(([,v])=>v!==undefined)).toString():'';const next=href??(to||'')+(q?'?'+q:'')+(hash?'#'+hash:'');(window.__went=window.__went||[]).push(next);if(next.startsWith('/settings')){window.__hash=next.split('#')[1]||'';all.forEach((draw)=>draw((n)=>n+1));}return Promise.resolve();};
const router={navigate:go};
export const createFileRoute=()=>(o)=>o;
export const useRouter=()=>router;
export const useNavigate=()=>go;
export const useLocation=({select})=>{const[,draw]=useState(0);useEffect(()=>{all.add(draw);return()=>{all.delete(draw);};},[]);return select({hash:window.__hash||'',searchStr:'',pathname:'/settings'});};
export const Link=({to,hash,search,children,className,...rest})=>React.createElement('a',{href:'#',className,'aria-label':rest['aria-label'],'aria-current':rest['aria-current'],onClick:(e)=>{e.preventDefault();rest.onClick?.(e);go({to,hash,search});}},children);`;
