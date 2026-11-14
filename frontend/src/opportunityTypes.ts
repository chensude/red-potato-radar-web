import type { PublishNote } from './types';

export type OpportunityStage='candidate'|'approved'|'archived';
export type PreparationPlan={
  audience:string;deliverables:string;price:string;difference:string;
  checklist:{sample:boolean;rights:boolean;delivery:boolean};
  decision:'untested'|'continue'|'adjust'|'pause';decision_note:string;
};
export type Opportunity={
  id:string;title:string;target_audience:string;problem:string;product_form:string;
  score:number|null;confidence:string;status:OpportunityStage;created_at:string;updated_at:string;
  source_count:number;evidence_count:number;plan:PreparationPlan;plan_version:number;
  pending_count?:number;published_count?:number;
  analysis:{title:string;target_audience:string;problem:string;product_form:string;package:string[];hook:string;
    score:{total:number|null;demand:number|null;purchase_intent:number|null;content_signal:number|null;validation:number|null};
    search_keywords:string[];risks:string[];next_actions:string[];summary:string};
};
export type OpportunityDetail=Opportunity&{
  notes:{id:string;title:string;author_name:string;body:string;likes:number|null;collects:number|null;comments:number|null}[];
  evidence:{kind:'note'|'comment'|'metric';label:string;quote:string;comment_id:string|null;note_id:string;author_name:string|null;likes:number|null}[];
  products:{product_key:string;product_id:string;title:string|null;shop_name:string|null;url:string|null}[];
  test_notes:PublishNote[];
};
export const stageLabel:Record<OpportunityStage,string>={candidate:'待判断',approved:'准备产品',archived:'暂不考虑'};
export const defaultPlan=():PreparationPlan=>({audience:'',deliverables:'',price:'',difference:'',checklist:{sample:false,rights:false,delivery:false},decision:'untested',decision_note:''});
