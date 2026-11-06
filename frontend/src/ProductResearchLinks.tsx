import { useEffect, useState } from 'react';
import { api } from './api';

export default function ProductResearchLinks({id,study}:{id:string;study:(word:string)=>void}){
  const [words,setWords]=useState<string[]>([]);
  useEffect(()=>{let alive=true;api<{products:{item_id:string;keywords:string[]}[]}>('/discovery/products?scope=all&q='+encodeURIComponent(id)).then(r=>{
    if(alive)setWords([...new Set(r.products.filter(p=>p.item_id===id).flatMap(p=>p.keywords||[]))].slice(0,6));
  }).catch(()=>{/* No saved keyword context is not a collection failure. */});return()=>{alive=false;};},[id]);
  return words.length>0?<div className="workflow-related"><span>研究相关笔记</span>{words.map(w=><button key={w} onClick={()=>study(w)}>{w}</button>)}</div>:null;
}
