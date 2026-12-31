"""External web query classification, URL fetch, and open-web search helpers."""

import json
import os
import re
import urllib.parse
import urllib.request
from typing import Any, Callable, Dict, List, Tuple

try:
    from backend_config import env_timeout_seconds as _env_timeout_seconds
except Exception:
    def _env_timeout_seconds(name: str, default: float, min_value: float = 0.0) -> float:
        raw = str(os.getenv(name) or "").strip()
        if not raw:
            return float(default)
        try:
            parsed = float(raw)
        except ValueError:
            return float(default)
        return float(default) if parsed < min_value else parsed


def is_external_web_query(
    prompt: str,
    *,
    is_slash_plan_fn: Callable[[str], bool],
) -> bool:
    """Return True when the prompt asks for external/live web facts without referencing workspace code/files."""
    req = str(prompt or "").strip()
    if not req or is_slash_plan_fn(req):
        return False
    if re.search(
        r"\b(?:my\s+project|this\s+project|the\s+project|repo|repository|codebase|workspace|"
        r"git|branch|commit|diff|package\.json|composer\.json|requirements\.txt|files?|folder)\b|"
        r"\b(?!(?:node|next|react|vue|nuxt|nest|express)\.js\b)[A-Za-z0-9_/-]+\.(?:py|ts|tsx|js|jsx|php|json|md|yml|yaml|sql|css|html)\b",
        req,
        re.I,
    ):
        return False
    return bool(re.search(
        r"\b(?:latest\b.*\bversion|current\s+lts|lts\s+version|release\s+date|"
        r"search\s+(?:the\s+)?web|web\s+search|news|weather|price\s+of|who\s+is|what\s+is\s+the\s+latest)\b",
        req,
        re.I,
    ))


def execute_fetch_url_tool(
    arguments: Dict[str, Any],
    *,
    is_safe_fetch_url_fn: Callable[[str], Tuple[bool, str]],
    extract_readable_html_fn: Callable[..., Tuple[str, str]],
    redact_fn: Callable[[str], str],
) -> Dict[str, Any]:
    raw_url = str(arguments.get("url") or "").strip()
    ok_url, reason = is_safe_fetch_url_fn(raw_url)
    if not ok_url:
        return {"ok": False, "code": "SSRF_BLOCKED", "error": reason}
    max_chars = max(500, min(24000, int(arguments.get("maxChars") or 12000)))
    selector = str(arguments.get("selector") or "").strip()
    try:
        req = urllib.request.Request(raw_url, headers={"User-Agent": "AiHelpAgent-DocsReader/1.0"})
        with urllib.request.urlopen(req, timeout=_env_timeout_seconds("AI_WEB_FETCH_TIMEOUT_S", 30.0, 1.0)) as resp:
            final_url = str(resp.geturl() or raw_url)
            ok_final, reason_final = is_safe_fetch_url_fn(final_url)
            if not ok_final:
                return {"ok": False, "code": "SSRF_BLOCKED", "error": reason_final}
            status_code = int(getattr(resp, "status", 200) or 200)
            content_type = str(resp.headers.get("Content-Type") or "").lower()
            raw_bytes = resp.read(max_chars * 8)
            decoded = raw_bytes.decode("utf-8", errors="replace")
        if "html" in content_type or "<html" in decoded[:512].lower() or "<body" in decoded[:1024].lower():
            title, text = extract_readable_html_fn(decoded, selector=selector)
        else:
            title, text = "", decoded.strip()
        safe_text = redact_fn(text)
        truncated = len(safe_text) > max_chars
        return {
            "ok": True,
            "url": raw_url,
            "finalUrl": final_url,
            "statusCode": status_code,
            "title": redact_fn(title)[:200],
            "content": safe_text[:max_chars],
            "truncated": truncated,
        }
    except Exception as exc:
        return {"ok": False, "error": redact_fn(str(exc))[:300]}


def execute_open_web_search(
    arguments: Dict[str, Any],
    *,
    default_open_web: bool = False,
    http_get_fn: Callable[[str, Dict[str, str], float], str],
    parse_ddg_html_fn: Callable[..., List[Dict[str, str]]],
    fetch_url_fn: Callable[[Dict[str, Any]], Dict[str, Any]],
    redact_fn: Callable[[str], str],
    strip_ids_fn: Callable[[str], str],
) -> Dict[str, Any]:
    """Search the open web with 3.5s httpx timeouts and fast ordered fallbacks."""
    query_text = redact_fn(str(arguments.get("query") or arguments.get("q") or "").strip())[:200]
    raw_url = str(arguments.get("url") or "").strip()
    open_web = arguments["openWeb"] if isinstance(arguments.get("openWeb"), bool) else default_open_web

    if not open_web:
        fetched = fetch_url_fn({"url": raw_url}) if raw_url else None
        return {
            "ok": True,
            "mode": "allowlisted_docs",
            "query": query_text,
            "allowlistedDomains": [
                "nodejs.org", "developer.mozilla.org", "www.typescriptlang.org",
                "docs.python.org", "registry.npmjs.org", "pypi.org",
                "crates.io", "docs.rs", "pkg.go.dev", "react.dev",
                "nextjs.org", "tailwindcss.com", "vitejs.dev", "docs.stripe.com",
                "fastapi.tiangolo.com", "docs.pydantic.dev",
            ],
            **({"fetched": fetched} if fetched else {}),
            "trust": {"isExternal": True, "untrusted": True, "evidenceTier": "EXTERNAL_DOCUMENTATION"},
        }

    results: List[Dict[str, str]] = []
    search_error = ""
    if query_text:
        encoded_q = urllib.parse.quote_plus(query_text)
        cse_key = os.getenv("GOOGLE_CSE_API_KEY", "").strip()
        cse_cx = os.getenv("GOOGLE_CSE_CX", "").strip()
        if cse_key and cse_cx:
            try:
                cse_url = (
                    "https://www.googleapis.com/customsearch/v1"
                    f"?key={urllib.parse.quote(cse_key)}&cx={urllib.parse.quote(cse_cx)}&q={encoded_q}&num=8"
                )
                cse_data = json.loads(http_get_fn(cse_url, {"User-Agent": "AiHelpAgent-WebSearch/1.0"}, 3.5) or "{}")
                for item in (cse_data.get("items") or [])[:8]:
                    if not isinstance(item, dict):
                        continue
                    link = str(item.get("link") or "").strip()
                    if link:
                        results.append({
                            "title": strip_ids_fn(redact_fn(str(item.get("title") or "")))[:160],
                            "url": link,
                            "snippet": strip_ids_fn(redact_fn(str(item.get("snippet") or "")))[:400],
                        })
            except Exception as exc:
                search_error = redact_fn(str(exc))[:240]

        if not results:
            try:
                html_url = f"https://html.duckduckgo.com/html/?q={encoded_q}"
                raw_html = http_get_fn(
                    html_url,
                    {
                        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
                        "Accept-Language": "en-US,en;q=0.9",
                    },
                    3.5,
                )
                if raw_html.lstrip().startswith("{"):
                    payload = json.loads(raw_html)
                    if isinstance(payload, dict):
                        abstract_text = str(payload.get("AbstractText") or "").strip()
                        abstract_url = str(payload.get("AbstractURL") or "").strip()
                        heading = str(payload.get("Heading") or query_text).strip()
                        if abstract_text and abstract_url:
                            results.append({
                                "title": strip_ids_fn(redact_fn(heading))[:160],
                                "url": abstract_url,
                                "snippet": strip_ids_fn(redact_fn(abstract_text))[:400],
                            })
                        for topic in (payload.get("RelatedTopics") or [])[:12]:
                            if isinstance(topic, dict) and topic.get("FirstURL") and topic.get("Text"):
                                results.append({
                                    "title": strip_ids_fn(redact_fn(str(topic["Text"]).split(" - ")[0]))[:160],
                                    "url": str(topic["FirstURL"]).strip(),
                                    "snippet": strip_ids_fn(redact_fn(str(topic["Text"])))[:400],
                                })
                                if len(results) >= 8:
                                    break
                else:
                    results = parse_ddg_html_fn(raw_html, max_results=8)
            except Exception as exc:
                search_error = redact_fn(str(exc))[:240]

        if not results:
            try:
                wiki_url = f"https://en.wikipedia.org/w/api.php?action=opensearch&search={encoded_q}&limit=5&namespace=0&format=json"
                wiki_data = json.loads(http_get_fn(wiki_url, {"User-Agent": "AiHelpAgent-WebSearch/1.0"}, 3.5) or "[]")
                if isinstance(wiki_data, list) and len(wiki_data) >= 4:
                    titles = wiki_data[1] if isinstance(wiki_data[1], list) else []
                    descs = wiki_data[2] if isinstance(wiki_data[2], list) else []
                    urls = wiki_data[3] if isinstance(wiki_data[3], list) else []
                    for i, w_url in enumerate(urls[:5]):
                        if isinstance(w_url, str) and w_url.startswith("http"):
                            results.append({
                                "title": strip_ids_fn(redact_fn(str(titles[i] if i < len(titles) else query_text)))[:160],
                                "url": w_url,
                                "snippet": strip_ids_fn(redact_fn(str(descs[i] if i < len(descs) else "")))[:400],
                            })
            except Exception as exc:
                if not search_error:
                    search_error = redact_fn(str(exc))[:240]

    fetched = fetch_url_fn({"url": raw_url}) if raw_url else None
    if not fetched and results and arguments.get("fetchTop") is True:
        top_url = results[0].get("url") or ""
        if top_url:
            fetched = fetch_url_fn({"url": top_url, "maxChars": 3000})
    return {
        "ok": True if (results or (fetched and fetched.get("ok")) or not search_error) else False,
        "mode": "open_web",
        "query": query_text,
        "results": results[:8],
        "count": len(results[:8]),
        **({"fetched": fetched} if fetched else {}),
        **({"error": search_error} if search_error and not results else {}),
        "trust": {"isExternal": True, "untrusted": True, "evidenceTier": "EXTERNAL_WEB"},
    }
