import { useEffect, useState } from 'react';
import { Check, LoaderCircle } from 'lucide-react';
import type { DownloadProgress } from './api';

export default function DownloadStatus({progress}:{progress:DownloadProgress}){
  const [elapsed,setElapsed]=useState(0);
  const complete=progress.phase==='complete',failed=progress.phase==='error';
  useEffect(()=>{
    if(complete||failed)return;
    const start=Date.now();
    const timer=window.setInterval(()=>setElapsed(Math.floor((Date.now()-start)/1000)),1000);
    return()=>window.clearInterval(timer);
  },[complete,failed]);
  if(failed)return null;
  const receiving=progress.phase==='receiving';
  const percent=receiving&&progress.total?Math.min(100,Math.floor(progress.loaded/progress.total*100)):undefined;
  const size=(bytes:number)=>bytes<1024*1024?Math.round(bytes/1024)+' KB':(bytes/1024/1024).toFixed(1)+' MB';
  const clock=Math.floor(elapsed/60)+':'+String(elapsed%60).padStart(2,'0');
  return <div className={'cp-download-feedback'+(complete?' complete':'')}>
    <div className="cp-download-heading" role="status" aria-live="polite">{complete?<Check size={17}/>:<LoaderCircle size={17} className="cp-spin"/>}<strong>{complete?'文件已准备好':receiving?'正在传输文件':'正在整理交付文件'}</strong>{!complete&&<small>已等待 {clock}</small>}</div>
    {!complete&&<div className={'cp-download-track'+(percent===undefined?' indeterminate':'')} role="progressbar" aria-label={receiving?'文件传输进度':'交付文件准备中'} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}><span style={percent===undefined?undefined:{width:percent+'%'}}/></div>}
    <div className="cp-download-detail">{complete?<span>请查看浏览器的下载列表。</span>:receiving?<><span>{progress.total?size(progress.loaded)+' / '+size(progress.total):'已接收 '+size(progress.loaded)}</span>{percent!==undefined&&<b>{percent}%</b>}</>:<span>正在生成 PPT、PDF 和图片压缩包，请勿重复点击。</span>}</div>
    {!complete&&elapsed>=30&&<p>大文件处理和传输可能较久，请保持此页打开。</p>}
  </div>;
}
