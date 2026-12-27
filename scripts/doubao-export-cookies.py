"""把豆包客户端各 profile 的登录 Cookie 解密后导出为 JSON, 供 Node 版签到复用。

只输出已登录(有 sessionid 或 sec_id)的账号; 凭证明文只落本地临时文件, 不回显。
用法: python doubao-export-cookies.py <输出json路径>
"""
import sys, os, json, importlib.util

SCRIPT = "D:/qq-bridge/scripts/doubao-web-checkin.py"
# 让移植脚本能找到 D 盘 profile
os.environ.setdefault("DOUBAO_EXTRA_ROOTS",
                      r"/srv/Doubao\profiles\ac1;/srv/Doubao\profiles\ac2;/srv/Doubao\profiles\acct2")

spec = importlib.util.spec_from_file_location("w", SCRIPT)
w = importlib.util.module_from_spec(spec)
sys.modules["w"] = w
spec.loader.exec_module(w)

out_path = sys.argv[1] if len(sys.argv) > 1 else "D:/qq-bridge/scripts/data/exported-cookies.json"
accounts, reason, missing = w.read_client_accounts()

result = {"exported_at": __import__("datetime").datetime.now().isoformat(),
          "reason": reason, "accounts": [], "missing": missing}
for a in accounts:
    ck = a.get("cookies", [])
    names = {c.get("name") for c in ck if isinstance(c, dict)}
    logged = bool({"sessionid", "flow_cur_user_sec_id"} & names)
    result["accounts"].append({
        "profile": a.get("profile"),
        "label": a.get("label"),
        "logged": logged,
        "cookies": ck,
    })

os.makedirs(os.path.dirname(out_path), exist_ok=True)
with open(out_path, "w", encoding="utf-8") as f:
    json.dump(result, f, ensure_ascii=False)

# 只回结论, 不回凭证
print("EXPORT_OK accounts=%d logged=%d file=%s" % (
    len(result["accounts"]), sum(1 for a in result["accounts"] if a["logged"]), out_path))
