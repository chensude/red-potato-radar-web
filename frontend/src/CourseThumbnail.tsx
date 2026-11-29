import { useState } from 'react';
import type { ReactNode } from 'react';
import { imageUrl } from './courseStudio';

export default function CourseThumbnail({id, alt, fallback}: {id:string;alt:string;fallback:ReactNode}) {
  const [attempt,setAttempt]=useState(0);
  if (attempt===2) return fallback;
  return <img key={attempt} src={imageUrl(id,attempt===0?320:480)} alt={alt} width={320} height={180}
    loading="lazy" decoding="async" onError={()=>setAttempt(attempt+1)}/>;
}
