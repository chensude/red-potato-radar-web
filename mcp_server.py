"""Read-only stdio MCP, compatible with the 2025-06-18 handshake dialect."""
import argparse
import json
import sys
from pathlib import Path
from radar.database import Database
from radar import analytics
from radar.timeutil import stamp

NAMES = {
    "list_shops": "列出监控店铺及销量", "list_products": "按店铺、关键词和状态列出商品",
    "get_product_sales": "单品小时或每日销量", "get_shop_sales": "店铺小时或每日销量",
    "get_product_ranking": "商品销量或模糊销售额排名", "get_shop_ranking": "店铺销量排名",
    "search_products": "按标题、店铺或ID搜索", "get_overview": "共享工作台汇总",
}


def tool_list():
    schemas = {
        "list_shops": {}, "list_products": {"shop": {"type": "string"}, "keyword": {"type": "string"}, "state": {"type": "string", "enum": ["active", "failed", "delisted", "excluded", "all"]}},
        "get_product_sales": {"product_id": {"type": "string"}, "day": {"type": "string", "description": "YYYY-MM-DD；指定后按小时返回"}, "days": {"type": "integer", "minimum": 1, "maximum": 90}},
        "get_shop_sales": {"shop_id": {"type": "string"}, "day": {"type": "string"}, "days": {"type": "integer", "minimum": 1, "maximum": 90}},
        "get_product_ranking": {"metric": {"type": "string", "enum": ["today", "yesterday", "hour", "sold", "amount", "hot_score", "value_score", "avg3", "growth_days"]}, "limit": {"type": "integer", "minimum": 1, "maximum": 200}},
        "get_shop_ranking": {"metric": {"type": "string", "enum": ["today", "yesterday", "hour"]}, "limit": {"type": "integer", "minimum": 1, "maximum": 200}},
        "search_products": {"keyword": {"type": "string"}}, "get_overview": {},
    }
    required = {"get_product_sales": ["product_id"], "get_shop_sales": ["shop_id"], "search_products": ["keyword"]}
    return [{"name": n, "description": d, "inputSchema": {"type": "object", "properties": schemas[n], "required": required.get(n, []), "additionalProperties": False}, "annotations": {"readOnlyHint": True, "destructiveHint": False}} for n, d in NAMES.items()]


def call(db, name, args):
    spec = next((t for t in tool_list() if t["name"] == name), None)
    if not spec: raise ValueError("Unknown read-only tool")
    schema = spec["inputSchema"]
    if not isinstance(args, dict) or set(args) - set(schema["properties"]) or any(k not in args for k in schema["required"]): raise ValueError("Invalid arguments")
    for key, value in args.items():
        p = schema["properties"][key]
        if p["type"] == "string" and not isinstance(value, str): raise ValueError("Expected string")
        if p["type"] == "integer" and (type(value) is not int or not p["minimum"] <= value <= p["maximum"]): raise ValueError("Integer out of range")
        if "enum" in p and value not in p["enum"]: raise ValueError("Invalid enum")
    if name == "get_overview": result = analytics.overview(db)
    elif name in ("list_shops", "get_shop_ranking"): result = analytics.shops(db)
    elif name == "get_product_sales": result = analytics.series(db, pid=args["product_id"], day=args.get("day"), days=args.get("days", 7))
    elif name == "get_shop_sales": result = analytics.series(db, shop=args["shop_id"], day=args.get("day"), days=args.get("days", 7))
    else: result = analytics.products(db, args.get("keyword", ""), args.get("state", "active"), args.get("shop"))
    if name.endswith("ranking"):
        metric = args.get("metric", "today")
        result = sorted(result, key=lambda r: (r[metric] is None, (r[metric] or 0) if metric == 'hot_score' else -(r[metric] or 0)))[:args.get("limit", 20)]
    return {"data": result, "data_time": stamp(), "methodology": analytics.METHODOLOGY}


def respond(db, request):
    rid = request.get("id")
    method = request.get("method")
    if rid is None: return None
    try:
        if method == "initialize":
            # Explicit supported older revision; never claim support for a newer dialect.
            result = {"protocolVersion": "2025-06-18", "serverInfo": {"name": "xhs-sales-monitor", "version": "1.0.0"}, "capabilities": {"tools": {"listChanged": False}}, "instructions": "本机共享工作台数据库，只读；时间均为Asia/Shanghai。"}
        elif method == "ping": result = {}
        elif method == "tools/list": result = {"tools": tool_list()}
        elif method == "tools/call":
            params = request.get("params") or {}
            try:
                value = call(db, params.get("name"), params.get("arguments", {}))
                result = {"content": [{"type": "text", "text": json.dumps(value, ensure_ascii=False)}], "isError": False}
            except Exception as e:
                result = {"content": [{"type": "text", "text": str(e)}], "isError": True}
        else: return {"jsonrpc": "2.0", "id": rid, "error": {"code": -32601, "message": "Method not found"}}
        return {"jsonrpc": "2.0", "id": rid, "result": result}
    except Exception:
        return {"jsonrpc": "2.0", "id": rid, "error": {"code": -32603, "message": "Internal error"}}


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--db", type=Path, default=Path(__file__).resolve().parent / "data" / "monitor.db")
    args = p.parse_args()
    db = Database(args.db, readonly=True)
    if hasattr(sys.stdin, "reconfigure"): sys.stdin.reconfigure(encoding="utf-8")
    if hasattr(sys.stdout, "reconfigure"): sys.stdout.reconfigure(encoding="utf-8")
    for line in sys.stdin:
        try:
            if len(line) > 1000000: raise ValueError("Request too large")
            request = json.loads(line)
            if not isinstance(request, dict): raise ValueError("Expected object")
            result = respond(db, request)
        except Exception:
            result = {"jsonrpc": "2.0", "id": None, "error": {"code": -32700, "message": "Parse error"}}
        if result is not None:
            print(json.dumps(result, ensure_ascii=False), flush=True)


if __name__ == "__main__": main()
