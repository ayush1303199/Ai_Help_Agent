"""Bounded MCP tool discovery and execution runtime.

Supports both stdio and HTTP JSON-RPC MCP servers configured in mcp_config.json:
- Short-TTL (60s) tool catalog cache invalidated on config updates.
- Strict 15s execution timeout for tools/call with <= 12000 char output cap.
- Secret redaction and guaranteed child-process cleanup in try/finally.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import threading
import time
import urllib.request
from pathlib import Path
from typing import Any, Dict, List, Optional

TOOL_CACHE_TTL_S = 60.0
DISCOVERY_TIMEOUT_S = 8.0
CALL_TIMEOUT_S = 15.0
MAX_OUTPUT_CHARS = 12000
MAX_CONTEXT_CHARS = 1500

_CACHE_LOCK = threading.Lock()
_TOOL_CACHE: Dict[str, Any] = {
    "expiresAt": 0.0,
    "configKey": "",
    "tools": [],
}

_SECRET_PATTERN = re.compile(
    r"(?:sk-[A-Za-z0-9_-]{12,}|ghp_[A-Za-z0-9]{20,}|Bearer\s+[A-Za-z0-9._-]{12,})",
    re.I,
)


def invalidate_mcp_tool_cache() -> None:
    """Clear the cached MCP tool catalog (called when mcp_config.json is saved)."""
    with _CACHE_LOCK:
        _TOOL_CACHE["expiresAt"] = 0.0
        _TOOL_CACHE["configKey"] = ""
        _TOOL_CACHE["tools"] = []


def _redact_output(text: str) -> str:
    if not text:
        return ""
    redacted = _SECRET_PATTERN.sub("[REDACTED]", text)
    if len(redacted) > MAX_OUTPUT_CHARS:
        return redacted[:MAX_OUTPUT_CHARS] + "\n...[truncated]"
    return redacted


def resolve_user_mcp_store_path() -> Path:
    local_app_data = os.environ.get("LOCALAPPDATA", "").strip()
    if local_app_data:
        return Path(local_app_data) / "Ai_Help_Agent" / "mcp_servers.json"
    return Path.home() / ".local" / "share" / "Ai_Help_Agent" / "mcp_servers.json"


def _load_user_mcp_raw() -> Dict[str, Dict[str, Any]]:
    store_path = resolve_user_mcp_store_path()
    if not store_path.is_file():
        return {}
    try:
        parsed = json.loads(store_path.read_text(encoding="utf-8"))
        servers = parsed.get("mcpServers") if isinstance(parsed, dict) else None
        if isinstance(servers, dict):
            return {
                str(k).strip(): dict(v)
                for k, v in servers.items()
                if str(k).strip() and isinstance(v, dict)
            }
    except Exception:
        pass
    return {}


def _save_user_mcp_raw(servers: Dict[str, Dict[str, Any]]) -> Path:
    store_path = resolve_user_mcp_store_path()
    store_path.parent.mkdir(parents=True, exist_ok=True)
    payload = {"mcpServers": servers}
    tmp_path = store_path.with_suffix(".tmp")
    tmp_path.write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")
    tmp_path.replace(store_path)
    invalidate_mcp_tool_cache()
    return store_path


def redact_mcp_server_entry(entry: Dict[str, Any]) -> Dict[str, Any]:
    """Return a secret-redacted projection of an MCP server configuration."""
    out = dict(entry or {})
    if isinstance(out.get("url"), str):
        out["url"] = _redact_output(out["url"])
    if isinstance(out.get("args"), list):
        out["args"] = [_redact_output(str(a)) for a in out["args"]]
    if isinstance(out.get("env"), dict):
        redacted_env: Dict[str, str] = {}
        for k, v in out["env"].items():
            key_str = str(k)
            val_str = str(v or "")
            if any(tok in key_str.upper() for tok in ("KEY", "TOKEN", "SECRET", "PASS", "AUTH")) or _SECRET_PATTERN.search(val_str):
                redacted_env[key_str] = "[REDACTED]" if val_str else ""
            else:
                redacted_env[key_str] = _redact_output(val_str)
        out["env"] = redacted_env
    return out


def list_all_mcp_servers_redacted(project_root: Optional[str] = None) -> List[Dict[str, Any]]:
    project_cfg = {}
    config_path = resolve_mcp_config_path(project_root)
    if config_path.is_file():
        try:
            parsed = json.loads(config_path.read_text(encoding="utf-8"))
            if isinstance(parsed, dict) and isinstance(parsed.get("mcpServers"), dict):
                project_cfg = parsed["mcpServers"]
        except Exception:
            project_cfg = {}
    user_cfg = _load_user_mcp_raw()
    merged: Dict[str, Dict[str, Any]] = {}
    for name, entry in project_cfg.items():
        if isinstance(entry, dict):
            merged[str(name)] = {**redact_mcp_server_entry(entry), "source": "workspace"}
    for name, entry in user_cfg.items():
        if isinstance(entry, dict):
            merged[str(name)] = {**redact_mcp_server_entry(entry), "source": "user"}
    return [
        {
            "name": name,
            "transport": "http" if str(entry.get("url") or "").strip() else "stdio",
            "enabled": entry.get("enabled", True) is not False,
            "command": str(entry.get("command") or ""),
            "args": entry.get("args") if isinstance(entry.get("args"), list) else [],
            "url": str(entry.get("url") or ""),
            "env": entry.get("env") if isinstance(entry.get("env"), dict) else {},
            "source": entry.get("source", "user"),
        }
        for name, entry in sorted(merged.items())
    ]


def upsert_user_mcp_server(name: str, config: Dict[str, Any]) -> Dict[str, Any]:
    clean_name = re.sub(r"[^A-Za-z0-9_.-]+", "-", str(name or "").strip()).strip("-")
    if not clean_name:
        return {"ok": False, "error": "Server name is required."}
    url = str(config.get("url") or "").strip()
    command = str(config.get("command") or "").strip()
    if not url and not command:
        return {"ok": False, "error": "Either command (stdio) or url (HTTP) is required."}
    if url and not re.match(r"^https?://", url, re.I):
        return {"ok": False, "error": "HTTP MCP server url must start with http:// or https://."}
    existing = _load_user_mcp_raw()
    prev_env = existing.get(clean_name, {}).get("env") if isinstance(existing.get(clean_name), dict) else {}
    new_env: Dict[str, str] = {}
    if isinstance(config.get("env"), dict):
        for k, v in config["env"].items():
            key_str = str(k).strip()
            if not key_str:
                continue
            val_str = str(v or "")
            if val_str == "[REDACTED]" and isinstance(prev_env, dict) and key_str in prev_env:
                new_env[key_str] = str(prev_env[key_str])
            else:
                new_env[key_str] = val_str
    entry: Dict[str, Any] = {
        "enabled": config.get("enabled", True) is not False,
    }
    if url:
        entry["url"] = url
    if command:
        entry["command"] = command
        raw_args = config.get("args")
        if isinstance(raw_args, str):
            entry["args"] = [a for a in raw_args.split() if a]
        elif isinstance(raw_args, list):
            entry["args"] = [str(a) for a in raw_args if str(a).strip()]
        else:
            entry["args"] = []
    if new_env:
        entry["env"] = new_env
    existing[clean_name] = entry
    store_path = _save_user_mcp_raw(existing)
    return {
        "ok": True,
        "name": clean_name,
        "storePath": str(store_path),
        "server": {"name": clean_name, **redact_mcp_server_entry(entry), "source": "user"},
    }


def delete_user_mcp_server(name: str) -> Dict[str, Any]:
    clean_name = str(name or "").strip()
    existing = _load_user_mcp_raw()
    if clean_name not in existing:
        return {"ok": False, "error": f"User MCP server '{clean_name}' was not found."}
    del existing[clean_name]
    _save_user_mcp_raw(existing)
    return {"ok": True, "deleted": clean_name}


def test_mcp_server_connection(name: str, project_root: Optional[str] = None, timeout_s: float = 8.0) -> Dict[str, Any]:
    cfg = load_mcp_config(project_root)
    servers = cfg.get("mcpServers") if isinstance(cfg.get("mcpServers"), dict) else {}
    clean_name = str(name or "").strip()
    if clean_name not in servers:
        return {"ok": False, "server": clean_name, "error": f"Unknown MCP server '{clean_name}'."}
    entry = dict(servers[clean_name])
    entry["enabled"] = True
    single_cfg = {"mcpServers": {clean_name: entry}}
    res = list_mcp_tools(single_cfg, server_name=clean_name, timeout_s=timeout_s)
    tools = [t for t in (res.get("tools") or []) if t.get("server") == clean_name]
    errors = res.get("errors") or {}
    if clean_name in errors:
        return {"ok": False, "server": clean_name, "error": _redact_output(str(errors[clean_name])), "toolCount": 0, "tools": []}
    return {
        "ok": True,
        "server": clean_name,
        "toolCount": len(tools),
        "tools": [{"name": t.get("name"), "description": t.get("description")} for t in tools[:20]],
    }


def resolve_mcp_config_path(project_root: Optional[str] = None) -> Path:
    if isinstance(project_root, str) and project_root.strip():
        root_p = Path(project_root.strip()).resolve()
        for rel in (".agents/mcp_config.json", ".mcp.json"):
            candidate = root_p / rel
            if candidate.is_file():
                return candidate
    return Path.home() / ".gemini" / "ai_help_agent_mcp_config.json"


def _substitute_plugin_vars(value: Any, variables: Dict[str, str]) -> Any:
    if isinstance(value, str):
        out = value
        for k, v in variables.items():
            out = out.replace(f"${{{k}}}", v)
        return out
    if isinstance(value, list):
        return [_substitute_plugin_vars(item, variables) for item in value]
    if isinstance(value, dict):
        return {k: _substitute_plugin_vars(v, variables) for k, v in value.items()}
    return value


def _load_enabled_plugin_mcp_servers(
    plugins_root: Optional[str] = None,
    state_path: Optional[str] = None,
) -> Dict[str, Dict[str, Any]]:
    try:
        from coding_intelligence import PluginRuntimeManager
        enabled_dirs = PluginRuntimeManager.get_enabled_plugin_dirs(plugins_root, state_path)
    except Exception:
        return {}
    servers: Dict[str, Dict[str, Any]] = {}
    for _plugin_id, plugin_dir, saved_vars in enabled_dirs:
        mcp_path = Path(plugin_dir) / "mcp_config.json"
        if not mcp_path.is_file():
            continue
        try:
            parsed = json.loads(mcp_path.read_text(encoding="utf-8"))
            raw_map = parsed.get("mcpServers") if isinstance(parsed, dict) else None
            if not isinstance(raw_map, dict):
                continue
            for srv_name, srv_cfg in raw_map.items():
                if not isinstance(srv_cfg, dict) or not str(srv_name).strip():
                    continue
                substituted = _substitute_plugin_vars(srv_cfg, saved_vars)
                servers[str(srv_name).strip()] = substituted
        except Exception:
            continue
    return servers


def load_mcp_config(
    project_root: Optional[str] = None,
    *,
    plugins_root: Optional[str] = None,
    plugin_state_path: Optional[str] = None,
) -> Dict[str, Any]:
    merged_servers: Dict[str, Any] = {}
    plugin_servers = _load_enabled_plugin_mcp_servers(plugins_root, plugin_state_path)
    if plugin_servers:
        merged_servers.update(plugin_servers)
    config_path = resolve_mcp_config_path(project_root)
    if config_path.is_file():
        try:
            parsed = json.loads(config_path.read_text(encoding="utf-8"))
            if isinstance(parsed, dict) and isinstance(parsed.get("mcpServers"), dict):
                merged_servers.update(parsed["mcpServers"])
        except Exception:
            pass
    user_servers = _load_user_mcp_raw()
    if user_servers:
        merged_servers.update(user_servers)
    return {"mcpServers": merged_servers}


def _http_jsonrpc(url: str, method: str, params: Dict[str, Any], timeout_s: float) -> Dict[str, Any]:
    body = json.dumps({
        "jsonrpc": "2.0",
        "id": 1,
        "method": method,
        "params": params,
    }).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=body,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=timeout_s) as resp:
        raw = resp.read(262144).decode("utf-8", errors="replace")
        parsed = json.loads(raw) if raw.strip().startswith("{") else {}
        return parsed if isinstance(parsed, dict) else {}


def _stdio_jsonrpc(
    command: str,
    args: List[str],
    env_overrides: Optional[Dict[str, str]],
    requests: List[Dict[str, Any]],
    timeout_s: float,
) -> Dict[int, Dict[str, Any]]:
    resolved = shutil.which(command) or (command if os.path.isabs(command) and os.path.exists(command) else None)
    if not resolved:
        raise FileNotFoundError(f"Executable '{command}' was not found on PATH.")
    merged_env = dict(os.environ)
    if isinstance(env_overrides, dict):
        for k, v in env_overrides.items():
            if k and v is not None:
                merged_env[str(k)] = str(v)

    proc = None
    try:
        proc = subprocess.Popen(
            [resolved, *[str(a) for a in args]],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            env=merged_env,
        )
        payload = "".join(json.dumps(r) + "\n" for r in requests)
        out, err = proc.communicate(input=payload, timeout=timeout_s)
        responses: Dict[int, Dict[str, Any]] = {}
        for line in (out or "").splitlines():
            s = line.strip()
            if not s.startswith("{"):
                continue
            try:
                msg = json.loads(s)
                if isinstance(msg, dict) and isinstance(msg.get("id"), int):
                    responses[msg["id"]] = msg
            except Exception:
                continue
        if not responses and proc.returncode not in (0, None):
            raise RuntimeError((err or f"MCP process exited with code {proc.returncode}")[:400])
        return responses
    finally:
        if proc is not None and proc.poll() is None:
            try:
                proc.kill()
            except Exception:
                pass


def _discover_server_tools(server_name: str, entry: Dict[str, Any]) -> List[Dict[str, Any]]:
    url = str(entry.get("url") or "").strip()
    cmd = str(entry.get("command") or "").strip()
    args = [str(a) for a in (entry.get("args") or []) if a is not None]
    env = entry.get("env") if isinstance(entry.get("env"), dict) else None

    raw_tools: List[Any] = []
    if url:
        resp = _http_jsonrpc(url, "tools/list", {}, timeout_s=DISCOVERY_TIMEOUT_S)
        raw_tools = (resp.get("result") or {}).get("tools") or []
    elif cmd:
        init_req = {
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {"protocolVersion": "2024-11-05", "capabilities": {}, "clientInfo": {"name": "ai-help-agent", "version": "1.0"}},
        }
        list_req = {"jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {}}
        resps = _stdio_jsonrpc(cmd, args, env, [init_req, list_req], timeout_s=DISCOVERY_TIMEOUT_S)
        list_resp = resps.get(2) or {}
        raw_tools = (list_resp.get("result") or {}).get("tools") or []

    results: List[Dict[str, Any]] = []
    if isinstance(raw_tools, list):
        for tool in raw_tools[:60]:
            if not isinstance(tool, dict):
                continue
            t_name = str(tool.get("name") or "").strip()
            if not t_name:
                continue
            results.append({
                "serverName": server_name,
                "toolName": t_name,
                "description": str(tool.get("description") or "").strip()[:240],
                "inputSchema": tool.get("inputSchema") if isinstance(tool.get("inputSchema"), dict) else {},
            })
    return results


def list_enabled_mcp_tools(
    mcp_config: Optional[Dict[str, Any]] = None,
    project_root: Optional[str] = None,
) -> List[Dict[str, Any]]:
    cfg = mcp_config if isinstance(mcp_config, dict) else load_mcp_config(project_root)
    servers = cfg.get("mcpServers") if isinstance(cfg.get("mcpServers"), dict) else {}
    enabled_items = [
        (str(name), entry)
        for name, entry in servers.items()
        if isinstance(entry, dict) and entry.get("enabled", True) is not False
    ]
    if not enabled_items:
        return []

    cfg_key = json.dumps(enabled_items, sort_keys=True, default=str)
    now = time.monotonic()
    with _CACHE_LOCK:
        if _TOOL_CACHE["configKey"] == cfg_key and now < float(_TOOL_CACHE["expiresAt"] or 0.0):
            return list(_TOOL_CACHE["tools"])

    discovered: List[Dict[str, Any]] = []
    for name, entry in enabled_items:
        try:
            discovered.extend(_discover_server_tools(name, entry))
        except Exception:
            continue

    with _CACHE_LOCK:
        _TOOL_CACHE["configKey"] = cfg_key
        _TOOL_CACHE["expiresAt"] = time.monotonic() + TOOL_CACHE_TTL_S
        _TOOL_CACHE["tools"] = list(discovered)
    return discovered


def build_mcp_tools_context(tools: List[Dict[str, Any]], max_chars: int = MAX_CONTEXT_CHARS) -> str:
    if not tools:
        return ""
    lines = ["<mcp_tools>"]
    used = len("<mcp_tools>\n</mcp_tools>")
    for item in tools:
        srv = str(item.get("serverName") or "")
        name = str(item.get("toolName") or "")
        desc = str(item.get("description") or "").replace("\n", " ").strip()[:100]
        row = f"- {srv}/{name}: {desc}" if desc else f"- {srv}/{name}"
        if used + len(row) + 1 > max_chars:
            break
        lines.append(row)
        used += len(row) + 1
    lines.append("</mcp_tools>")
    return "\n".join(lines)


def call_mcp_tool(
    mcp_config: Optional[Dict[str, Any]],
    server_name: str,
    tool_name: str,
    arguments: Optional[Dict[str, Any]] = None,
    timeout_s: float = CALL_TIMEOUT_S,
) -> Dict[str, Any]:
    cfg = mcp_config if isinstance(mcp_config, dict) else load_mcp_config()
    servers = cfg.get("mcpServers") if isinstance(cfg.get("mcpServers"), dict) else {}
    clean_server = str(server_name or "").strip()
    clean_tool = str(tool_name or "").strip()
    if not clean_server or not clean_tool:
        return {"ok": False, "error": "Both server_name and tool_name are required."}

    entry = servers.get(clean_server)
    if not isinstance(entry, dict):
        return {"ok": False, "error": f"Unknown MCP server '{clean_server}'."}
    if entry.get("enabled", True) is False:
        return {"ok": False, "error": f"MCP server '{clean_server}' is disabled."}

    url = str(entry.get("url") or "").strip()
    cmd = str(entry.get("command") or "").strip()
    args = [str(a) for a in (entry.get("args") or []) if a is not None]
    env = entry.get("env") if isinstance(entry.get("env"), dict) else None
    call_params = {"name": clean_tool, "arguments": arguments if isinstance(arguments, dict) else {}}
    bounded_timeout = max(1.0, min(30.0, float(timeout_s or CALL_TIMEOUT_S)))

    try:
        rpc_resp: Dict[str, Any] = {}
        if url:
            rpc_resp = _http_jsonrpc(url, "tools/call", call_params, timeout_s=bounded_timeout)
        elif cmd:
            init_req = {
                "jsonrpc": "2.0",
                "id": 1,
                "method": "initialize",
                "params": {"protocolVersion": "2024-11-05", "capabilities": {}, "clientInfo": {"name": "ai-help-agent", "version": "1.0"}},
            }
            call_req = {"jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": call_params}
            resps = _stdio_jsonrpc(cmd, args, env, [init_req, call_req], timeout_s=bounded_timeout)
            rpc_resp = resps.get(2) or {}
        else:
            return {"ok": False, "error": f"MCP server '{clean_server}' has neither command nor url."}

        if isinstance(rpc_resp.get("error"), dict):
            err_msg = str(rpc_resp["error"].get("message") or rpc_resp["error"])
            return {"ok": False, "server": clean_server, "tool": clean_tool, "error": _redact_output(err_msg)}

        result_obj = rpc_resp.get("result")
        raw_text = json.dumps(result_obj, ensure_ascii=False) if result_obj is not None else ""
        return {
            "ok": True,
            "server": clean_server,
            "tool": clean_tool,
            "output": _redact_output(raw_text),
        }
    except subprocess.TimeoutExpired:
        return {"ok": False, "server": clean_server, "tool": clean_tool, "error": f"MCP tool call timed out after {bounded_timeout:.0f}s."}
    except Exception as exc:
        return {"ok": False, "server": clean_server, "tool": clean_tool, "error": _redact_output(str(exc))}
