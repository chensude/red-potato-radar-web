export interface User { id: number; username: string; role: 'admin' | 'member' | 'viewer'; csrf: string; can_edit?:boolean; workspace?:{id:string;owner_id:number;name:string};own_workspace_id?:string }
export interface Product {
  id: string; title: string; shop_name: string | null; shop_id: string | null; cover: string | null;
  active: number; created_at: string; last_error: string | null; delisted_at: string | null;
  delisted_reason: string | null; last_failed_at: string | null; excluded_reason: string | null;
  today: number | null; yesterday: number | null; hour: number | null; sold: number | null;
  amount: number | null; price: number | null; last_captured: string | null;
  today_partial: boolean; yesterday_partial: boolean; status: string;
  today_suspect: boolean; today_manual: boolean; today_recovered: boolean; raw_sold: number | null;
  today_basis: SalesBasis;
  hot_score: number | null; value_score: number | null; score_partial: boolean;
  avg3: number | null; avg7: number | null; growth_days: number | null;
  trend: 'rising'|'falling'|'steady'|'starting'|'insufficient'; growth_rate: number | null;
  complete_days: number; recent_days: {date:string;sales:number|null;manual?:boolean}[];
  week_points?: Point[];
  research_status: 'observing'|'testing'|'producing'|'archived'; research_note: string;
  is_focus: number; research_updated_at: string | null;
}
export interface SalesBasis {
  from:string|null;to:string|null;start_sold:number|null;end_sold:number|null;
  start_raw:number|null;end_raw:number|null;partial:boolean;raw_regression:boolean;delayed_baseline:boolean;suspect:boolean;
  manual:boolean;
  raw_recovered:boolean;score_blocked:boolean;
}
export interface DailySalesEdit {product_id:string;day:string;sales:number|null;sold:number|null;captured_at:string|null;manual:boolean}
export interface SalesAuditData {
  product_id:string;day:string;time_zone:string;data_time:string;source:string;definition:string;
  sales:number|null;basis:SalesBasis;formula:string|null;warnings:string[];total_records:number;truncated:boolean;
  records:{captured_at:string;observed_at:string|null;raw_sold:number|null;sold:number;method:string|null;kind:string|null}[];
}
export interface Shop { id: string; name: string; count: number; today: number | null; hour: number | null; sold: number | null; partial: boolean }
export interface Point { time: string; sales: number | null; amount: number | null; partial: boolean; manual?:boolean; suspect?:boolean; coverage: number; total: number }
export interface Series { points: Point[]; methodology: string; data_time: string; product_count: number }
export interface PreviewRecord {
  input: string; id: string | null; state: string; error?: string; method?: string;
  data?: { title: string; shop_name: string; price: number | null; sold: number };
}
export interface Job {
  id: string; kind: string; formal: boolean; status: 'queued' | 'running' | 'done' | 'cancelled' | 'error';
  done: number; total: number; message: string;
  result: {records?: PreviewRecord[]; counts?: Record<string,number>; unprocessed?: number; message?: string; [key:string]: unknown} | null;
}
export interface Status { monitoring: boolean; next_run: string | null; cooldown_until: string | null; active: Job | null; queued: number; usage: { bytes: number; snapshots: number }; time: string }
export interface Settings {
  interval: number; delay_min: number; delay_max: number; visible_fallback: boolean; wecom_enabled: boolean;
  notify_shops: string[]; risk_threshold: number; webhook_saved: boolean; mcp: object;
}
export interface Log { id: number; time: string; level: string; source: string; product_id: string | null; product_name: string | null; message: string; details: string }
export interface Member { id: number; username: string; role: string; created_at: string }
export interface DuplicateGroup { keep: Product; remove: Product[] }
export interface CreatorProfile {
  id: number; kind: 'competitor' | 'owned'; name: string; platform_id: string;
  profile_url: string; niche: string; shop_name: string; audience: string;
  content_style: string; writing_prompt: string; notes: string;
  status: 'active' | 'paused'; is_focus: number; account_id: number | null;
  account_name: string | null; version: number; created_at: string; updated_at: string;
  publish_enabled: number; pending_notes: number;
}
export interface PublishImage { id: string; url: string }
export interface PublishFeedback {
  views: number | null; likes: number | null; collects: number | null; comments: number | null;
  inquiries: number | null; orders: number | null; note: string;
}
export interface PublishNote {
  id: number; account_id: number | null; account_name: string | null; account_status: string | null;
  publish_enabled: number; title: string; body: string; copy_text: string; comment: string;
  status: 'pending' | 'published'; source: string; version: number;
  created_at: string; updated_at: string; published_at: string | null; images: PublishImage[];
  opportunity_id?: string | null; opportunity_title?: string | null;
  published_url?: string; feedback?: PublishFeedback | null; feedback_at?: string | null;
}
