import re
import math
from collections import defaultdict
from datetime import date, datetime, timedelta
from .timeutil import now, parse, stamp, SHANGHAI

METHODOLOGY = "累计已售高水位之差；人工校准按当天锚点继续累加并明确标记，不改写小时快照；缺基线显示空值；当天首条替代零点时标记不完整；模糊销售额为增量×区间末实际价格，不代表真实成交额。爆品值=累计已售÷今日销量；商品价值=当前价格×今日销量²÷累计已售；今日销量不大于0时不评分。不完整数据的评分仅作参考；连续增长与日均销量仅使用已结束且基线完整的自然日。"


def selection_scores(sold, today, price):
    if sold is None or today is None or sold <= 0 or today <= 0:
        return {"hot_score": None, "value_score": None}
    value = price * today * today / sold if price is not None and math.isfinite(price) and price >= 0 else None
    return {"hot_score": round(sold / today, 4), "value_score": round(value, 4) if value is not None else None}


def recent_trend(rows, midnight, current, today, calibrations=None):
    days = []
    week_points = []
    for offset in range(7, 0, -1):
        start = midnight - timedelta(days=offset)
        delta = day_delta(rows, start, current, calibrations)
        suspect = delta_evidence(rows, delta)['suspect']
        if offset < 7:
            week_points.append(series_point(start, [{**delta, 'suspect': suspect}]))
        trustworthy = not delta['partial'] and not suspect
        manual = bool(delta.get('calibration'))
        days.append({"date": start.date().isoformat(), "sales": delta["sales"] if trustworthy or manual else None, 'manual': manual})
    values = [None if day['manual'] else day["sales"] for day in days]
    def average(window):
        return round(sum(window) / len(window), 2) if all(n is not None for n in window) else None
    growth_days = None
    if all(n is not None for n in values[-2:]):
        growth_days = 0
        for earlier, later in zip(reversed(values[:-1]), reversed(values[1:])):
            if earlier is None or later is None or later <= earlier:
                break
            growth_days += 1
    recent, previous = average(values[-3:]), average(values[-6:-3])
    rate, direction = None, 'insufficient'
    if recent is not None and previous is not None:
        if previous > 0:
            rate = round((recent / previous - 1) * 100, 2)
            direction = 'rising' if rate > 20 else 'falling' if rate < -20 else 'steady'
        else:
            direction = 'starting' if recent > 0 else 'steady'
            rate = 0 if recent == 0 else None
    week_points.append(series_point(midnight, [today]))
    return {"recent_days": days, "week_points": week_points, "avg3": recent, "avg7": average(values),
            "growth_days": growth_days, "trend": direction, "growth_rate": rate,
            "complete_days": sum(v is not None for v in values)}


def prepare(rows):
    high = None
    result = []
    for raw in sorted(rows, key=lambda r: r["captured_at"]):
        if raw.get("sold") is None:
            continue
        high = max(high if high is not None else 0, raw["sold"])
        result.append({**raw, "sold": high, "dt": parse(raw["captured_at"])})
    return result


def exact(rows, dt):
    return next((r for r in reversed(rows) if r["dt"] == dt), None)


def difference(start, end, partial=False):
    value = max(0, end["sold"] - start["sold"]) if start and end and end["dt"] > start["dt"] else None
    price = end.get("price") if end else None
    return {"sales": value, "amount": round(value * price, 2) if value is not None and price is not None else None,
            "partial": partial, "from": start["captured_at"] if start else None,
            "to": end["captured_at"] if end else None}


def day_delta(rows, start, current, calibrations=None):
    end_time = start + timedelta(days=1)
    base = exact(rows, start)
    partial = False
    if not base:
        base = next((r for r in rows if start <= r["dt"] < min(end_time, current + timedelta(seconds=1))), None)
        partial = True
    end = next((r for r in reversed(rows) if start <= r["dt"] <= current), None) if current < end_time else exact(rows, end_time)
    result = difference(base, end, partial)
    calibration = (calibrations or {}).get(start.date().isoformat())
    if calibration and end and end['dt'] >= parse(calibration['anchor_captured_at']):
        value = max(0, calibration['sales'] + end['sold'] - calibration['anchor_sold'])
        result.update(sales=value, amount=round(value * end['price'], 2) if end.get('price') is not None else None,
                      partial=True, calibration=calibration)
    return result


def delta_evidence(rows, delta):
    calibration = delta.get('calibration')
    base = next((row for row in rows if row['captured_at'] == delta['from']), None)
    end = next((row for row in rows if row['captured_at'] == delta['to']), None)
    selected = [row for row in rows if base['dt'] <= row['dt'] <= end['dt']] if base and end else []
    regression = any(row.get('raw_sold') is not None and row['raw_sold'] < row['sold'] for row in selected)
    recovered = bool(regression and end and end.get('raw_sold') is not None and end['raw_sold'] >= end['sold'])
    delayed = False
    if base and base.get('kind') == 'formal' and base.get('observed_at'):
        delayed = (parse(base['observed_at']) - base['dt']).total_seconds() > 120
    return {'from': None if calibration else delta['from'], 'to': delta['to'],
            'manual': bool(calibration), 'calibration': calibration,
            'start_sold': calibration['anchor_sold'] - calibration['sales'] if calibration else base['sold'] if base else None,
            'end_sold': end['sold'] if end else None, 'start_raw': None if calibration else base.get('raw_sold') if base else None,
            'end_raw': end.get('raw_sold') if end else None, 'partial': delta['partial'],
            'raw_regression': regression, 'delayed_baseline': delayed,
            'raw_recovered': recovered, 'score_blocked': delayed or (regression and not recovered),
            'suspect': regression or delayed}


def sales_audit(db, pid, current=None):
    current = current or now()
    midnight = current.replace(hour=0, minute=0, second=0, microsecond=0)
    rows = [row for row in prepare(db.rows('SELECT * FROM snapshots WHERE product_id=? ORDER BY captured_at', (pid,))) if row['dt'] <= current]
    delta = day_delta(rows, midnight, current, calibration_map(db, pid))
    basis = delta_evidence(rows, delta)
    relevant = [row for row in rows if midnight <= row['dt'] <= current]
    warnings = []
    if basis['manual']: warnings.append('今日增量经过人工校准；等效起点为推算值，不是采集到的零点读数。小时快照保持原样。')
    if delta['partial']: warnings.append('缺少零点基线，显示的是今天已观察时段的累计已售增量，不是完整今日订单数。')
    if basis['raw_regression']:
        warnings.append('区间内原始已售读数曾低于历史高水位，目前已恢复；恢复部分不重复计算增量，选品评分仅作参考。' if basis['raw_recovered'] else '当前原始已售读数仍低于历史高水位，暂时暂停选品评分。')
    if basis['delayed_baseline']: warnings.append('基线记录时间晚于归属整点超过2分钟，不能视为精确零点读数。')
    if any(row.get('raw_sold') is None for row in relevant): warnings.append('部分旧记录没有保留原始读数，只能核对当时保存的统计高水位。')
    if delta['sales'] is None: warnings.append('不足两条有效快照，暂时无法计算增量。')
    visible = relevant if len(relevant) <= 200 else [relevant[0], *relevant[-199:]]
    records = [{key: row.get(key) for key in ('captured_at', 'observed_at', 'raw_sold', 'sold', 'method', 'kind')} for row in visible]
    return {'product_id': pid, 'day': midnight.date().isoformat(), 'time_zone': 'Asia/Shanghai',
            'data_time': stamp(current), 'source': '公开商品接口 priceH5.itemAnalysisDataText',
            'definition': '公开累计已售的快照差值，未按SKU/规格拆分，不能据此认定为某个规格的支付订单数。',
            'sales': delta['sales'], 'basis': basis, 'records': records, 'total_records': len(relevant),
            'truncated': len(relevant) > 200, 'warnings': warnings,
            'formula': f"{basis['end_sold']} - {basis['start_sold']} = {delta['sales']}" if delta['sales'] is not None else None}


def calibration_map(db, pid):
    return {r['day']: r for r in db.rows('SELECT * FROM sales_calibrations WHERE product_id=?', (pid,))}


def daily_sales_edit(db, pid, current=None):
    current = current or now()
    rows = [r for r in prepare(db.rows('SELECT * FROM snapshots WHERE product_id=? ORDER BY captured_at', (pid,))) if r['dt'] <= current]
    result = metrics(rows, current, calibration_map(db, pid))
    return {'product_id': pid, 'day': current.date().isoformat(), 'sales': result['today'],
            'sold': result['sold'], 'captured_at': rows[-1]['captured_at'] if rows else None,
            'manual': result['today_manual']}


def metrics(rows, current=None, calibrations=None):
    current = current or now()
    rows = [row for row in rows if row['dt'] <= current]
    midnight = current.replace(hour=0, minute=0, second=0, microsecond=0)
    latest = rows[-1] if rows else {}
    today = day_delta(rows, midnight, current, calibrations)
    yesterday = day_delta(rows, midnight - timedelta(days=1), current, calibrations)
    hour_end = current.replace(minute=0, second=0, microsecond=0)
    hour = difference(exact(rows, hour_end - timedelta(hours=1)), exact(rows, hour_end))
    basis = delta_evidence(rows, today)
    scores = selection_scores(latest.get('sold'), today['sales'], latest.get('price')) if not basis['score_blocked'] else {'hot_score': None, 'value_score': None}
    return {"today": today["sales"], "yesterday": yesterday["sales"], "hour": hour["sales"],
            "today_partial": today["partial"], "yesterday_partial": yesterday["partial"],
            "amount": today["amount"], "sold": latest.get("sold"), "price": latest.get("price"),
            "last_captured": latest.get("observed_at") or latest.get("captured_at"),
            **scores, 'today_basis': basis, 'today_suspect': basis['suspect'], 'today_manual': basis['manual'],
            'today_recovered': basis['raw_recovered'] and not basis['delayed_baseline'],
            'raw_sold': latest.get('raw_sold'),
            "score_partial": today['partial'] or basis['suspect'],
            **recent_trend(rows, midnight, current, {**today, 'suspect': basis['suspect']}, calibrations)}


def products(db, keyword="", state="active", shop=None):
    clauses=[];args=[]
    if state == 'active': clauses.append('active=1')
    elif state == 'failed': clauses.append("active=1 AND COALESCE(last_error,'')<>''")
    elif state == 'delisted': clauses.append("COALESCE(delisted_at,'')<>''")
    elif state == 'excluded': clauses.append("COALESCE(excluded_reason,'')<>''")
    if shop:
        clauses.append("COALESCE(NULLIF(shop_id,''),NULLIF(shop_name,''),'unknown')=?")
        args.append(shop)
    query='SELECT * FROM products'+((' WHERE '+' AND '.join(clauses)) if clauses else '')
    selected=db.rows(query,args)
    if keyword:
        needle=keyword.casefold()
        selected=[p for p in selected if needle in " ".join(str(p.get(k) or "") for k in ("title", "shop_name", "id")).casefold()]
    if not selected: return []

    # Load histories and corrections only for products that survived the filters.
    # Chunks stay below conservative SQLite parameter limits while retaining the
    # previous response semantics for arbitrarily large product sets.
    ids=[p['id'] for p in selected]
    histories = defaultdict(list)
    calibrations = defaultdict(dict)
    for offset in range(0,len(ids),500):
        batch=ids[offset:offset+500];marks=','.join('?' for _ in batch)
        for s in db.rows(f"SELECT * FROM snapshots WHERE product_id IN ({marks}) ORDER BY product_id,captured_at",batch):
            histories[s["product_id"]].append(s)
        for item in db.rows(f'SELECT * FROM sales_calibrations WHERE product_id IN ({marks})',batch):
            calibrations[item['product_id']][item['day']] = item
    result = []
    current = now()
    for p in selected:
        p.update(metrics(prepare(histories[p["id"]]), current, calibrations[p['id']]))
        p["status"] = "已下架" if p["delisted_at"] else "超上限" if p.get("excluded_reason") else "异常" if p["last_error"] else "正常" if p["sold"] is not None else "待采集"
        result.append(p)
    return sorted(result, key=lambda p: (p["today"] is not None, p["today"] or 0), reverse=True)


def sum_known(values):
    vals = list(values)
    return sum(vals) if vals and all(v is not None for v in vals) else None


def series_point(start, entries):
    return {"time": stamp(start), "sales": sum_known(e["sales"] for e in entries),
            "amount": sum_known(e["amount"] for e in entries), "partial": any(e["partial"] for e in entries),
            "manual": any(bool(e.get("calibration")) for e in entries),
            "suspect": any(e.get("suspect", False) for e in entries),
            "coverage": sum(e["sales"] is not None for e in entries), "total": len(entries)}


def shops(db):
    grouped = defaultdict(list)
    for p in products(db):
        grouped[p["shop_id"] or p["shop_name"] or "unknown"].append(p)
    result = []
    for sid, ps in grouped.items():
        result.append({"id": sid, "name": ps[0]["shop_name"] or "未知店铺", "count": len(ps),
            **{k: sum_known(p[k] for p in ps) for k in ["today", "yesterday", "hour", "sold", "amount"]},
            "partial": any(p["today_partial"] for p in ps),
            "last_captured": max((p["last_captured"] or "" for p in ps), default="")})
    return sorted(result, key=lambda s: (s["today"] is not None, s["today"] or 0), reverse=True)


def series(db, pid=None, shop=None, day=None, days=7):
    if pid:
        ids = [pid]
    else:
        ids = [p["id"] for p in products(db, shop=shop)]
    histories = {}
    calibrations = {}
    for item in ids:
        histories[item] = prepare(db.rows("SELECT * FROM snapshots WHERE product_id=? ORDER BY captured_at", (item,)))
        calibrations[item] = calibration_map(db, item)
    current = now()
    if day:
        start = datetime.combine(date.fromisoformat(day), datetime.min.time(), SHANGHAI)
        slots = [(start + timedelta(hours=h), start + timedelta(hours=h+1)) for h in range(24)]
    else:
        days = max(1, min(90, int(days)))
        end = current.replace(hour=0, minute=0, second=0, microsecond=0)
        slots = [(end - timedelta(days=n), end - timedelta(days=n-1)) for n in reversed(range(days))]
    points = []
    for a, b in slots:
        if day:
            entries = [difference(exact(rs, a), exact(rs, b)) for rs in histories.values()]
        else:
            entries = []
            for item, rows in histories.items():
                delta = day_delta(rows, a, current, calibrations[item])
                entries.append({**delta, 'suspect': delta_evidence(rows, delta)['suspect']})
        points.append(series_point(a, entries))
    return {"points": points, "methodology": METHODOLOGY, "data_time": stamp(), "product_count": len(ids)}


def duplicate_groups(db):
    grouped = defaultdict(list)
    for p in products(db):
        if any(p[k] is None for k in ("sold", "hour", "price")) or not (p["shop_id"] or p["shop_name"]): continue
        title = re.sub(r"\s+", "", p["title"]).casefold()
        grouped[(p["shop_id"] or p["shop_name"], title, p["sold"], p["hour"])].append(p)
    result = []
    for ps in grouped.values():
        ps.sort(key=lambda p: (-p["price"], p["id"]))
        remove = [p for p in ps[1:] if p["price"] < ps[0]["price"]]
        if remove: result.append({"keep": ps[0], "remove": remove})
    return result


def overview(db):
    ps = products(db)
    return {"products": len(ps), "shops": len(shops(db)),
            **{k: sum_known(p[k] for p in ps) for k in ("today", "yesterday", "hour")},
            "data_time": max((p["last_captured"] or "" for p in ps), default=None), "methodology": METHODOLOGY}
