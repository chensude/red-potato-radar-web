import { useEffect, useState } from 'react';
import { Share2 } from 'lucide-react';
import { Modal } from './components';
import type { PublishNote } from './types';

export default function PhoneShareSheet({note,close,expired}:{note:PublishNote;close:()=>void;expired:()=>void}) {
  const [payload,setPayload]=useState<ShareData|null>(null);
  const [loading,setLoading]=useState(true);
  const [sharing,setSharing]=useState(false);
  const [message,setMessage]=useState('');
  const [includeText,setIncludeText]=useState(true);
  const [imagesOnly,setImagesOnly]=useState(false);
  const [revision,setRevision]=useState(0);
  const supported=window.isSecureContext&&typeof navigator.share==='function';
  const reason=!window.isSecureContext?'直接分享需要用 HTTPS 打开工作台。当前 HTTP 页面可继续复制文字、保存图片。':!supported?'当前浏览器没有系统分享能力，请用手机系统浏览器打开，或使用卡片上的复制和保存。':'';
  useEffect(()=>{
    const controller=new AbortController();let alive=true;
    setPayload(null);setMessage('');setImagesOnly(false);setLoading(supported);
    if(!supported)return()=>controller.abort();
    const timer=window.setTimeout(()=>controller.abort(),45000);
    async function prepare(){
      try{
        const files:File[]=[];let total=0;
        if(note.images.length&&typeof navigator.canShare!=='function')throw new Error('当前浏览器不支持分享图片，可换手机系统浏览器或使用保存图片。');
        for(let index=0;index<note.images.length;index++){
          // Authenticated bytes stay in browser memory; no public image URLs or album writes.
          const response=await fetch(note.images[index]!.url,{credentials:'same-origin',signal:controller.signal});
          if(response.status===401){if(alive)expired();return;}
          if(!response.ok)throw new Error('图片已更新或读取失败，请刷新笔记后重试。');
          const blob=await response.blob();total+=blob.size;
          if(total>64*1024*1024)throw new Error('这组图片较大，请改用卡片预览中的逐张保存。');
          const ext=blob.type==='image/png'?'png':blob.type==='image/webp'?'webp':blob.type==='image/jpeg'?'jpg':'';
          if(!ext)throw new Error('部分图片格式无法分享，请改用逐张保存。');
          files.push(new File([blob],`note-${String(index+1).padStart(2,'0')}.${ext}`,{type:blob.type}));
        }
        const words={title:note.title,text:note.body};
        const data:ShareData=files.length?{files,...(includeText?words:{})}:words;
        if(navigator.canShare&&!navigator.canShare(data)){
          if(files.length&&navigator.canShare({files})){
            if(alive){setPayload({files});setImagesOnly(true);}
          }else throw new Error('当前设备无法分享这篇内容，请使用复制文字或保存图片。');
        }else if(alive)setPayload(data);
      }catch(e){if(alive)setMessage(controller.signal.aborted?'内容准备超时，请重试。':e instanceof Error?e.message:'内容准备失败，请重试。');}
      finally{window.clearTimeout(timer);if(alive)setLoading(false);}
    }
    void prepare();
    return()=>{alive=false;window.clearTimeout(timer);controller.abort();};
  },[note,revision,supported,includeText]);
  function share(){
    if(!payload||sharing)return;
    setSharing(true);setMessage('');
    // Content is prepared before the tap, preserving the native share call's user activation.
    try{
      void navigator.share(payload).then(()=>setMessage('已从系统分享返回。请在小红书检查内容并确认发布，之后回工作台标记。'))
        .catch((e:unknown)=>setMessage(e instanceof DOMException&&e.name==='AbortError'?'已取消分享，可以重新选择。':'分享未完成，请重试，或使用卡片上的复制和保存。'))
        .finally(()=>setSharing(false));
    }catch{setSharing(false);setMessage('系统分享未启动，请重试。');}
  }
  return <Modal title="分享到小红书" close={()=>{if(!sharing)close();}}>
    <div className="phone-share-sheet"><Share2 size={30}/><h3>{note.title}</h3><p>发布账号：{note.account_name}</p>
      <p>{note.images.length?`${note.images.length} 张图片`:'标题与文案'}将在手机系统分享菜单中交给你选择的应用。若列表中有小红书，选择它继续。</p>
      {note.images.length>0&&<label className="phone-share-include"><input type="checkbox" checked={includeText} disabled={sharing} onChange={e=>setIncludeText(e.target.checked)}/>同时尝试带入标题和正文</label>}
      <button className="primary" disabled={!payload||loading||sharing} onClick={share}>{loading?'正在准备内容…':sharing?'正在系统分享…':'选择小红书继续'}</button>
      {reason&&<p className="publish-warning">{reason}</p>}
      {imagesOnly&&<p className="publish-warning">这个浏览器只能分享图片，文字可在卡片复制。</p>}
      {message&&<p className="phone-share-result" role="status">{message}</p>}
      {supported&&!payload&&!loading&&<button onClick={()=>setRevision(v=>v+1)}>重新准备</button>}
      <p className="phone-share-note">图片无需先手动保存；小红书能否同时接收文字，以手机实际结果为准。若分享菜单没有小红书，可取消分享、关闭“同时尝试带入标题和正文”再试。分享返回不会自动标记已发布。</p>
    </div>
  </Modal>;
}
