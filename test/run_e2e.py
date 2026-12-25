"""Local end-to-end test: page -> relay -> mock Alibaba -> fake model (second browser page).

Run:  python3 test/run_e2e.py   (from the voice-lab folder)
Needs Playwright's Chromium and its bundled node. No real API key, nothing leaves the machine.
"""
import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

from playwright.sync_api import sync_playwright
import playwright

ROOT = Path(__file__).resolve().parent.parent
NODE = str(Path(playwright.__file__).parent / "driver" / "node")
PAGE_ORIGIN = "http://127.0.0.1:8780"
RELAY = "http://127.0.0.1:9000"
MOCK = "http://127.0.0.1:9100"
SECRET = "local-test-secret-0123456789"

results = []


def check(name, ok, detail=""):
    results.append((name, bool(ok), detail))
    print(("PASS " if ok else "FAIL ") + name + (f"  ({detail})" if detail else ""))


def http(method, url, body=None, headers=None):
    req = urllib.request.Request(url, data=body, method=method, headers=headers or {})
    try:
        with urllib.request.urlopen(req, timeout=10) as r:
            return r.status, dict(r.headers), r.read().decode()
    except urllib.error.HTTPError as e:
        return e.code, dict(e.headers), e.read().decode()


def wait_port(url, tries=50):
    for _ in range(tries):
        try:
            urllib.request.urlopen(url, timeout=1)
            return
        except urllib.error.HTTPError:
            return
        except Exception:
            time.sleep(0.1)
    raise RuntimeError("not up: " + url)


procs = []
try:
    env = dict(os.environ, PORT="9000", DASHSCOPE_API_KEY="test-key", WORKSPACE_ID="ws-test",
               RELAY_SECRET=SECRET, UPSTREAM_BASE=MOCK, ALLOWED_ORIGIN=PAGE_ORIGIN)
    procs.append(subprocess.Popen([NODE, str(ROOT / "test" / "mock_aliyun.js")], stdout=subprocess.DEVNULL))
    procs.append(subprocess.Popen([NODE, str(ROOT / "relay" / "index.js")], env=env,
                                  stdout=open("/tmp/voicelab-relay.log", "w"), stderr=subprocess.STDOUT))
    procs.append(subprocess.Popen([sys.executable, "-m", "http.server", "8780", "--bind", "127.0.0.1"],
                                  cwd=str(ROOT), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL))
    for u in (MOCK + "/seen", RELAY + "/health", PAGE_ORIGIN + "/index.html"):
        wait_port(u)

    # ---- relay unit checks ----
    o = {"Origin": PAGE_ORIGIN}
    s, h, b = http("GET", RELAY + "/health", headers=o)
    check("health 200 + configured", s == 200 and json.loads(b)["configured"], b)
    s, h, _ = http("OPTIONS", RELAY + "/sdp", headers=dict(o, **{"Access-Control-Request-Method": "POST",
                                                              "Access-Control-Request-Headers": "content-type,x-relay-secret"}))
    check("preflight 204 + CORS headers", s == 204 and h.get("Access-Control-Allow-Origin") == PAGE_ORIGIN
          and "x-relay-secret" in h.get("Access-Control-Allow-Headers", ""), str(s))
    s, _, _ = http("POST", RELAY + "/sdp", b"v=0\r\n", dict(o, **{"Content-Type": "application/sdp", "x-relay-secret": "wrong-secret-xxxxxxxx"}))
    check("wrong secret -> 401", s == 401, str(s))
    s, _, _ = http("POST", RELAY + "/sdp", b"v=0\r\n", {"Origin": "https://evil.example", "Content-Type": "application/sdp", "x-relay-secret": SECRET})
    check("foreign origin -> 403", s == 403, str(s))
    s, _, _ = http("POST", RELAY + "/sdp", b"hello", dict(o, **{"Content-Type": "application/sdp", "x-relay-secret": SECRET}))
    check("non-SDP body -> 400", s == 400, str(s))
    s, _, _ = http("POST", RELAY + "/sdp", b"v=0\r\n", dict(o, **{"Content-Type": "text/plain", "x-relay-secret": SECRET}))
    check("wrong content type -> 415", s == 415, str(s))
    s, _, _ = http("POST", RELAY + "/sdp", b"v=0" + b"x" * 70000, dict(o, **{"Content-Type": "application/sdp", "x-relay-secret": SECRET}))
    check("oversized body -> 413", s == 413, str(s))
    J = {"Content-Type": "application/json"}
    s, _, b = http("POST", RELAY + "/search", json.dumps({"q": "明天上海天气"}).encode(), dict(o, **J))
    check("search without secret -> 401", s == 401, str(s))
    s, _, _ = http("POST", RELAY + "/search", b"q=x", dict(o, **{"Content-Type": "text/plain", "x-relay-secret": SECRET}))
    check("search wrong content type -> 415", s == 415, str(s))
    s, _, _ = http("POST", RELAY + "/search", json.dumps({"q": ""}).encode(), dict(o, **J, **{"x-relay-secret": SECRET}))
    check("search empty q -> 400", s == 400, str(s))
    s, h, b = http("POST", RELAY + "/search", json.dumps({"q": "明天上海天气"}).encode(), dict(o, **J, **{"x-relay-secret": SECRET}))
    seen_s = json.loads(http("GET", MOCK + "/seen-search")[2])
    last = seen_s[-1]["body"] if seen_s else {}
    check("search -> 200 answer; upstream got qwen3.8-flash + enable_search(forced, turbo, extension) + the query + key",
          s == 200 and "小雨" in json.loads(b)["answer"] and seen_s[-1]["auth"] and last.get("model") == "qwen3.8-flash"
          and last.get("enable_search") is True and last.get("search_options", {}).get("forced_search") is True
          and last.get("search_options", {}).get("enable_search_extension") is True and last["messages"][-1]["content"] == "明天上海天气"
          and last.get("enable_thinking") is False, b[:80])

    # ---- end to end in Chromium ----
    with sync_playwright() as p:
        browser = p.chromium.launch(args=["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream",
                                          "--autoplay-policy=no-user-gesture-required"])
        ctx = browser.new_context(permissions=["microphone"])
        model = ctx.new_page()
        model.goto(MOCK + "/fake-model.html")
        page = ctx.new_page()
        page_errors = []
        page.on("pageerror", lambda e: page_errors.append(str(e)))
        page.goto(PAGE_ORIGIN + "/index.html")
        page.evaluate("""s => localStorage.setItem('voicelab.settings.v1', JSON.stringify({relay: s.relay, secret: s.secret}))""",
                      {"relay": RELAY, "secret": SECRET})
        page.reload()
        page.click("#talk")
        page.wait_for_function("document.getElementById('status').textContent.includes('可以说话')", timeout=20000)
        check("session ready (可以说话了)", True, page.inner_text("#connInfo"))

        rec = model.evaluate("window.received")
        upd = next((e for e in rec if e["type"] == "session.update"), None)
        check("session.update sent with 2 tools + instructions + semantic_vad",
              upd and len(upd["session"]["tools"]) == 2 and "add_expense" in json.dumps(upd["session"]["tools"])
              and upd["session"]["instructions"] and upd["session"]["turn_detection"]["type"] == "semantic_vad",
              json.dumps(upd["session"]["turn_detection"]) if upd else "missing")
        seen = json.loads(http("GET", MOCK + "/seen")[2])
        check("relay forwarded with key, model and SDP type",
              seen and seen[-1]["auth"] and seen[-1]["model"] == "qwen3.8-omni-flash-realtime" and "application/sdp" in seen[-1]["type"], json.dumps(seen[-1]))

        model.evaluate("window.runTurn()")
        page.wait_for_function("document.querySelectorAll('#turns tr').length >= 1", timeout=10000)
        row = page.inner_text("#turns tr:nth-child(1)")
        median = page.inner_text("#median")
        check("voice turn measured (remote audio detected)", "ms" in median and median != "–", f"row: {row!r}, median {median}")

        model.evaluate("window.runToolCall()")
        page.wait_for_function("document.getElementById('expenses').textContent.includes('Starbucks')", timeout=10000)
        check("tool add_expense ran on the page", True, page.inner_text("#expenses"))
        page.wait_for_function("document.getElementById('turns').textContent.includes('工具后')", timeout=10000)
        rec = model.evaluate("window.received")
        fco = [e for e in rec if e["type"] == "conversation.item.create"]
        rc = [e for e in rec if e["type"] == "response.create"]
        check("function_call_output sent with call_id, then response.create",
              fco and fco[0]["item"]["call_id"] == "call_test_1" and "Starbucks" in fco[0]["item"]["output"] and rc,
              fco[0]["item"]["output"][:60] if fco else "none")
        rows = page.inner_text("#turns")
        check("tool turn = one row with end-to-end + after-tool time", rows.count("工具后") == 1 and len(page.query_selector_all("#turns tr")) == 2, rows.replace("\n", " | "))

        model.evaluate("window.sendError()")
        time.sleep(0.5)
        check("error event does not hang up", "结束通话" in page.inner_text("#talk"), page.inner_text("#status"))

        page.evaluate("navigator.clipboard.writeText = async t => { window.copied = t; }")
        page.click("#copy")
        time.sleep(0.3)
        copied = page.evaluate("window.copied || ''")
        check("copy result has no secret / relay URL", copied and SECRET not in copied and RELAY not in copied, copied.split("\n")[3] if copied else "")

        page.click("#talk")
        time.sleep(0.3)
        check("hang up -> 未连接", "开始通话" in page.inner_text("#talk") and "未连接" in page.inner_text("#status"), page.inner_text("#status"))
        check("no JS errors on page", not page_errors, "; ".join(page_errors)[:300])
        print("\n--- copied result sample ---\n" + copied)
        browser.close()
finally:
    for pr in procs:
        pr.terminate()
    print("\nrelay log:\n" + Path("/tmp/voicelab-relay.log").read_text()[-1500:])

failed = [r for r in results if not r[1]]
print(f"\n{len(results) - len(failed)}/{len(results)} passed")
sys.exit(1 if failed else 0)
