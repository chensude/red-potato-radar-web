type ProductData={price_text?:string;sold_text?:string;sold?:number|null;tags?:string[]};
type Quantity={text:string;min:number;max:number};
const numbers=new Intl.NumberFormat('zh-CN',{maximumFractionDigits:4});
const amount='[\\d,]+(?:\\.\\d+)?';

function quantity(raw:string):Quantity|null{
  const match=raw.trim().match(/^(约\s*)?(\d[\d,]*(?:\.\d+)?)\s*([km万千亿]?)\s*(\+|以上)?$/i);
  if(!match)return null;
  const scale:Record<string,number>={k:1000,m:1000000,'千':1000,'万':10000,'亿':100000000};
  const n=Number(match[2].replaceAll(',',''))*(scale[match[3].toLowerCase()]||1);
  if(!Number.isFinite(n)||n<0||n>Number.MAX_SAFE_INTEGER)return null;
  const count=match[3]&&n>=10000?(n>=100000000?numbers.format(n/100000000)+'亿':numbers.format(n/10000)+'万'):numbers.format(n);
  const text=(match[1]?'约':'')+count+(match[4]?'+':'');
  return {text,min:match[1]?0:n,max:match[1]||match[4]?Infinity:n};
}

function soldQuantity(raw:string){
  const text=raw.trim();
  const match=text.match(/^(.+?)\s+sold$/i)||text.match(/^(?:累计)?已售\s*(.+?)(?:件|份)?$/)||text.match(/^(?:累计销量|销量)\s*[:：]?\s*(.+?)(?:件|份)?$/);
  return quantity(match?match[1]:text);
}

function priceText(raw:string){
  // The search card's first price is CNY; the segment after · is a conversion.
  const primary=raw.split(/[·≈]/)[0].trim();
  const match=primary.match(new RegExp('^(?:[¥￥]|RMB\\s*|CNY\\s*)?('+amount+')(?:\\s*[-~～–]\\s*(?:[¥￥])?('+amount+'))?\\s*元?(起)?$','i'));
  if(match){
    const money=(s:string)=>Number(s.replaceAll(',','')).toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2});
    return '¥'+money(match[1])+(match[2]?'–'+money(match[2]):'')+(match[3]||'');
  }
  const foreign=primary.match(new RegExp('^([$€£])\\s*('+amount+')$'));
  if(foreign)return ({'$':'美元','€':'欧元','£':'英镑'}[foreign[1]]||foreign[1])+' '+foreign[2];
  return raw?'价格待核对':'未提供';
}

function label(raw:string):{text:string;signal?:boolean;sold?:Quantity}|null{
  const text=raw.trim();let match:RegExpMatchArray|null;
  if((match=text.match(/^(.+?)\s+added to cart$/i))||(match=text.match(/^加购\s*(.+?)(?:人|次)?$/))){
    const n=quantity(match[1]);return n?{text:'加购 '+n.text,signal:true}:null;
  }
  if((match=text.match(/^(.+?)\s+saved$/i))||(match=text.match(/^收藏\s*(.+?)(?:人|次)?$/))){
    const n=quantity(match[1]);return n?{text:'收藏 '+n.text,signal:true}:null;
  }
  if(/sold$|^(?:累计)?已售/i.test(text)){
    const n=soldQuantity(text);return n?{text:'累计已售 '+n.text+' 件',sold:n}:null;
  }
  if((match=text.match(/^Top\s+(\d+)\s+in store$/i)))return {text:'店内第'+match[1]+'（排名口径未提供）'};
  if((match=text.match(/^(\d+(?:\.\d+)?)%\s+good reviews$/i)))return {text:'好评率 '+match[1]+'%（评价人数未提供）'};
  if((match=text.match(/^(\d+)-day low$/i)))return {text:'近'+match[1]+'天低价'};
  if((match=text.match(new RegExp('^(Flash sale\\s+)?[¥￥]('+amount+')\\s+off$','i'))))return {text:(match[1]?'限时优惠减':'优惠减')+'¥'+match[2]};
  if((match=text.match(/^Shop offer (\d+(?:\.\d+)?)% off for (\d+) item\(s\)$/i))){
    const discount=Number(match[1]);return discount<=100?{text:'买'+match[2]+'件优惠'+match[1]+'%'}:null;
  }
  if(/^Sale price$/i.test(text))return {text:'促销价'};
  // Unknown English labels stay in the collapsed source data, rather than guessing.
  return /[\u4e00-\u9fff]/.test(text)&&!/[a-z]{3}/i.test(text)?{text}:null;
}

export function presentProduct(p:ProductData){
  const labels=(Array.isArray(p.tags)?p.tags:[]).filter(t=>typeof t==='string').map(label).filter(t=>t!==null);
  let sold=soldQuantity(p.sold_text||'');
  if(!sold&&!p.sold_text&&typeof p.sold==='number')sold=quantity(String(p.sold));
  const alternatives=labels.flatMap(t=>t.sold?[t.sold]:[]);
  const conflict=!!sold&&alternatives.some(n=>n.min>sold!.max||n.max<sold!.min);
  return {
    price:priceText(p.price_text||''),
    sales:conflict?'销量待核对':sold?sold.text+' 件':'未提供',
    salesNote:conflict?[...new Set([sold!.text,...alternatives.map(n=>n.text)])].join(' / ')+' 件':'',
    signals:[...new Set(labels.filter(t=>t.signal).map(t=>t.text))].slice(0,2),
    labels:[...new Set(labels.map(t=>t.text))],
  };
}
