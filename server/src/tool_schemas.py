"""Dynamic, focused tool-schema selection helpers for the Coding Agent."""

import re
from typing import Any, Dict, List


_CORE_READ_TOOLS = (
    "read_file",
    "list_directory",
    "search_code",
    "find_files",
)
_CORE_EDIT_TOOLS = (
    "edit_file",
    "write_file",
    "delete_file",
    "rename_file",
    "fast_diagnostics",
)
_CORE_CMD_TOOLS = (
    "execute_workspace_commands",
    "run_verification",
)
_GIT_TOOLS = (
    "git_status",
    "git_log",
    "git_blame",
    "git_stage_commit",
    "git_pull",
    "git_push",
)
_BROWSER_TOOLS = (
    "browser_test_url",
    "start_local_preview_server",
    "browser_interact",
)
_WEB_TOOLS = (
    "web_search",
    "fetch_url",
)
_DB_TOOLS = ("execute_sql",)


def select_relevant_tool_schemas(
    tools: List[Dict[str, Any]],
    *,
    mode: str = "READ_ONLY",
    prompt: str = "",
    max_tools: int = 18,
) -> List[Dict[str, Any]]:
    """Return a universal, language-agnostic core toolset (<= 18) instead of 45+.

    No user language (English/Hindi/Hinglish/Bengali/Tamil/typos) should ever
    be blocked by keyword regexes — the LLM receives core tools and decides directly.
    """
    cap = max(1, min(18, int(max_tools)))
    req = str(prompt or "")
    mode_u = str(mode or "READ_ONLY").upper()

    desired: List[str] = ["update_steps", *list(_CORE_READ_TOOLS)]
    if mode_u in ("EDIT_AND_VERIFY", "WRITE"):
        desired.extend(_CORE_EDIT_TOOLS)
        desired.extend(_CORE_CMD_TOOLS)
    elif mode_u == "RUN_COMMAND":
        desired.extend(_CORE_CMD_TOOLS)

    # Universal, language-agnostic core tools (always exposed in ANY language or typo):
    desired.extend((
        "update_steps",
        "git_status",
        "git_stage_commit",
        "web_search",
        "fetch_url",
        "start_local_preview_server",
        "browser_test_url",
        "execute_sql",
    ))
    if re.search(
        r"\b(?:git|branch|branches|checkout|switch|commit|stash|merge|rebase|cherry-?pick|tag|tags|reflog|pull|push|fetch|diff|blame|log|discard|unstage|restore|worktrees?|hunk|patch|submodule)\b",
        req,
        re.I,
    ):
        desired.extend(_GIT_TOOLS)
    if re.search(r"\b(?:browser|ui|screenshot|localhost|127\.0\.0\.1|page|click|render|login|form)\b", req, re.I):
        desired.extend(_BROWSER_TOOLS)
    if re.search(r"\b(?:web|internet|search\s+online|latest|docs|documentation|url|https?://)\b", req, re.I):
        desired.extend(_WEB_TOOLS)
    if re.search(r"\b(?:sql|db|database|mysql|postgres|sqlite|table|schema|query|migration|migrate)\b", req, re.I):
        desired.extend(_DB_TOOLS)

    by_name = {
        str((t.get("function") or {}).get("name") or ""): t
        for t in (tools or [])
        if isinstance(t, dict) and (t.get("function") or {}).get("name")
    }
    selected: List[Dict[str, Any]] = []
    seen: set[str] = set()
    for name in desired:
        if name in seen or name not in by_name:
            continue
        selected.append(by_name[name])
        seen.add(name)
        if len(selected) >= cap:
            break
    return selected


CODING_TOOLS = [
    {
        "type": "function",
        "function": {
            "name": "list_directory",
            "description": "List project files and directories. Read-only.",
            "parameters": {"type": "object", "properties": {"relativePath": {"type": "string"}}, "additionalProperties": False},
        },
    },
    {
        "type": "function",
        "function": {
            "name": "read_file",
            "description": "Read source file (use startLine/endLine <=250 lines or view_code_item for large files).",
            "parameters": {"type": "object", "required": ["path"], "properties": {"path": {"type": "string"}, "startLine": {"type": "integer", "minimum": 1}, "endLine": {"type": "integer", "minimum": 1}}, "additionalProperties": False},
        },
    },
    {
        "type": "function",
        "function": {
            "name": "search_code",
            "description": "Read-only content search (literal isRegex=false default; use find_files for filename globs). Supports path, isRegex, caseSensitive, includes.",
            "parameters": {
                "type": "object",
                "required": ["query"],
                "properties": {
                    "query": {"type": "string", "maxLength": 200},
                    "path": {"type": "string", "maxLength": 300},
                    "isRegex": {"type": "boolean"},
                    "caseSensitive": {"type": "boolean"},
                    "includes": {"type": "array", "items": {"type": "string", "maxLength": 64}, "maxItems": 8},
                },
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "find_files",
            "description": "Fast filename/glob finder (supports vendor/ via explicit path) without reading contents.",
            "parameters": {
                "type": "object",
                "required": ["pattern"],
                "properties": {
                    "pattern": {"type": "string", "maxLength": 200},
                    "path": {"type": "string", "maxLength": 300},
                    "extensions": {"type": "array", "items": {"type": "string", "maxLength": 32}, "maxItems": 8},
                    "maxResults": {"type": "integer", "minimum": 1, "maximum": 200},
                },
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "search_symbols",
            "description": "Search indexed code symbols. Read-only.",
            "parameters": {"type": "object", "required": ["query"], "properties": {"query": {"type": "string", "maxLength": 200}}, "additionalProperties": False},
        },
    },
    {
        "type": "function",
        "function": {
            "name": "get_repository_map",
            "description": "Get a compact map of source directories and likely entry points. Read-only.",
            "parameters": {"type": "object", "properties": {}, "additionalProperties": False},
        },
    },
    {
        "type": "function",
        "function": {
            "name": "run_verification",
            "description": "Run an allow-listed verification script or test command in the project. Read-only / verification only.",
            "parameters": {"type": "object", "required": ["script"], "properties": {"script": {"type": "string"}}, "additionalProperties": False},
        },
    },
    {
        "type": "function",
        "function": {
            "name": "execute_sql",
            "description": "Execute a safe read-only SQL query or diagnostic statement against the active project database (e.g. SELECT 1, EXPLAIN, SHOW TABLES). Destructive operations are strictly forbidden.",
            "parameters": {"type": "object", "required": ["sql"], "properties": {"sql": {"type": "string"}}, "additionalProperties": False},
        },
    },
    {
        "type": "function",
        "function": {
            "name": "execute_workspace_commands",
            "description": "Execute approved setup/install/build/run commands inside isolated Windows supervisor sandbox.",
            "parameters": {
                "type": "object",
                "required": ["commands"],
                "properties": {
                    "commands": {
                        "type": "array",
                        "items": {"type": "string"},
                        "description": "Commands to run in order.",
                    },
                    "rationale": {
                        "type": "string",
                        "description": "Brief rationale.",
                    },
                    "reason": {
                        "type": "string",
                        "description": "Brief reason.",
                    },
                    "bypassSandbox": {
                        "type": "boolean",
                        "description": "Only if host/network access outside AppContainer is required; requires explicit user approval.",
                    },
                },
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "command_status",
            "description": "Inspect status and redacted output tail of a tracked background command session.",
            "parameters": {
                "type": "object",
                "required": ["sessionId"],
                "properties": {
                    "sessionId": {"type": "string", "description": "Background command session ID."},
                    "tailLines": {"type": "integer", "minimum": 1, "maximum": 400, "description": "Max trailing output lines (default 100)."},
                    "waitMs": {"type": "integer", "minimum": 0, "maximum": 10000, "description": "Optional wait in ms before reading status (default 0)."},
                },
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "send_command_input",
            "description": "Send bounded stdin input to an active interactive isolated command session.",
            "parameters": {
                "type": "object",
                "required": ["sessionId", "inputText"],
                "properties": {
                    "sessionId": {"type": "string", "description": "Background command session ID."},
                    "inputText": {"type": "string", "description": "Text to send to stdin (bounded)."},
                    "appendNewline": {"type": "boolean", "description": "Append newline after inputText (default true)."},
                },
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "terminate_command",
            "description": "Terminate a tracked background command session and clean up its process tree.",
            "parameters": {
                "type": "object",
                "required": ["sessionId"],
                "properties": {
                    "sessionId": {"type": "string", "description": "Background command session ID."},
                },
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "image_gen",
            "description": "Generate an image asset using a configured image-capable provider key and stage it for workspace write approval.",
            "parameters": {
                "type": "object",
                "required": ["prompt", "outputPath"],
                "properties": {
                    "prompt": {"type": "string", "description": "Detailed image generation prompt."},
                    "outputPath": {"type": "string", "description": "Workspace-relative output path (.png, .jpg, .jpeg, .webp)."},
                    "size": {"type": "string", "description": "Optional image size (1024x1024, 1024x1536, 1536x1024, 512x512)."},
                    "style": {"type": "string", "description": "Optional visual style hint."},
                },
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "fast_diagnostics",
            "description": "Run real-time LSP syntactic and semantic typecheck diagnostics on a source file (TypeScript, JavaScript, Python, JSON) without waiting for heavy external builds.",
            "parameters": {
                "type": "object",
                "required": ["relativePath"],
                "properties": {
                    "relativePath": {"type": "string", "description": "Project-relative file path to inspect."},
                    "content": {"type": "string", "description": "Optional in-memory source code content to typecheck before writing to disk."},
                    "includeSemantic": {"type": "boolean", "description": "Whether to run full semantic type checking (default true)."},
                },
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "edit_file",
            "description": "Apply a targeted edit to an existing file in the attached project root using exact target text replacement.",
            "parameters": {
                "type": "object",
                "required": ["relativePath"],
                "properties": {
                    "relativePath": {"type": "string", "description": "Project-relative file path to edit."},
                    "target": {"type": "string", "description": "Exact existing text or block to replace (omit or pass empty string to prepend)."},
                    "replacement": {"type": "string", "description": "New replacement content."},
                },
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "write_file",
            "description": "Write or update a file within the attached project root.",
            "parameters": {
                "type": "object",
                "required": ["relativePath", "content"],
                "properties": {
                    "relativePath": {"type": "string", "description": "Project-relative file path to write."},
                    "content": {"type": "string", "description": "Full file content to write."},
                },
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "delete_file",
            "description": "Delete a file (or directory when allowDirectory=true) within the attached project root, after auto-checkpoint and user approval.",
            "parameters": {
                "type": "object",
                "required": ["path"],
                "properties": {
                    "path": {"type": "string", "description": "Project-relative file or directory path to delete."},
                    "allowDirectory": {"type": "boolean", "description": "Must be true to delete a non-empty directory."},
                    "reason": {"type": "string", "description": "Brief rationale for deletion."},
                },
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "rename_file",
            "description": "Rename or move a file within the attached project root, after auto-checkpoint and user approval.",
            "parameters": {
                "type": "object",
                "required": ["oldPath", "newPath"],
                "properties": {
                    "oldPath": {"type": "string", "description": "Current project-relative file path."},
                    "newPath": {"type": "string", "description": "New project-relative destination path."},
                    "overwrite": {"type": "boolean", "description": "Whether to overwrite if destination exists (default false)."},
                    "reason": {"type": "string", "description": "Brief rationale for rename/move."},
                },
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "rename_symbol",
            "description": "Stage an AST/index-backed multi-file symbol rename preview across the project for explicit user approval.",
            "parameters": {
                "type": "object",
                "required": ["oldName", "newName"],
                "properties": {
                    "oldName": {"type": "string", "description": "Current symbol identifier name."},
                    "newName": {"type": "string", "description": "Replacement symbol identifier name."},
                    "filePath": {"type": "string", "description": "Optional starting project-relative file path."},
                },
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "load_skill",
            "description": "Load the full SKILL.md instructions for an available workspace or global skill by name.",
            "parameters": {
                "type": "object",
                "required": ["name"],
                "properties": {
                    "name": {"type": "string", "description": "Exact skill name from the available skills list."},
                },
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "browser_test_url",
            "description": "Run Playwright browser tester on a localhost URL (user URL approval required) with live frames.",
            "parameters": {
                "type": "object",
                "required": ["url", "goal"],
                "properties": {
                    "url": {"type": "string", "description": "Localhost URL."},
                    "goal": {"type": "string", "description": "UI test goal."},
                    "actions_hint": {
                        "type": "array",
                        "description": "Optional action sequence.",
                        "items": {"type": "object"},
                    },
                },
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "start_local_preview_server",
            "description": "Ask the user for explicit approval to start a local loopback preview server (e.g. npm start) outside AppContainer when browser_test_url hits ERR_CONNECTION_REFUSED, wait until the port accepts TCP, then re-test.",
            "parameters": {
                "type": "object",
                "required": ["command", "port"],
                "properties": {
                    "command": {"type": "string", "description": "Single start command (e.g. npm start or npm run dev)."},
                    "port": {"type": "integer", "description": "Loopback TCP port (1-65535) to wait for."},
                },
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "get_file_outline",
            "description": "Get the structural AST outline (classes, methods, functions, line ranges, and signatures) of a source file.",
            "parameters": {
                "type": "object",
                "required": ["filePath"],
                "properties": {
                    "filePath": {"type": "string", "description": "Project-relative path of the file to inspect."},
                },
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "view_code_item",
            "description": "Read exact implementation of a class/function/method ('Class.method' or 'fn', <=350 lines).",
            "parameters": {
                "type": "object",
                "required": ["path", "symbol"],
                "properties": {
                    "path": {"type": "string", "description": "Project-relative path."},
                    "symbol": {"type": "string", "description": "Symbol name."},
                    "contextLines": {"type": "integer", "minimum": 0, "maximum": 30, "description": "Extra context lines (default 5)."},
                },
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "get_call_graph",
            "description": "Generate a comprehensive caller-callee neighborhood graph and file outline for a symbol or file.",
            "parameters": {
                "type": "object",
                "properties": {
                    "symbol": {"type": "string", "description": "Optional symbol to center the call graph on."},
                    "filePath": {"type": "string", "description": "Optional file path to center the call graph on."},
                },
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "delegate_subagent",
            "description": "Delegate a bounded subtask to a specialist (researcher, coder, verifier, browser).",
            "parameters": {
                "type": "object",
                "required": ["role", "task"],
                "properties": {
                    "role": {
                        "type": "string",
                        "enum": ["researcher", "coder", "verifier", "browser"],
                        "description": "Specialist role.",
                    },
                    "task": {
                        "type": "string",
                        "description": "Subtask objective.",
                    },
                    "targetPaths": {
                        "type": "array",
                        "items": {"type": "string"},
                        "description": "Focus paths.",
                    },
                    "route": {
                        "type": "string",
                        "description": "Optional route path.",
                    },
                },
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "parallel_swarm",
            "description": "Run 2–6 bounded specialist subagents concurrently and aggregate findings/staged diffs.",
            "parameters": {
                "type": "object",
                "required": ["tasks"],
                "properties": {
                    "goal": {
                        "type": "string",
                        "description": "Swarm objective.",
                    },
                    "useWorktrees": {
                        "type": "boolean",
                        "description": "Run coders in isolated git worktrees; harvest diffs for approval.",
                    },
                    "tasks": {
                        "type": "array",
                        "minItems": 1,
                        "maxItems": 6,
                        "items": {
                            "type": "object",
                            "required": ["role", "task"],
                            "properties": {
                                "role": {
                                    "type": "string",
                                    "enum": ["researcher", "coder", "verifier", "browser"],
                                },
                                "task": {"type": "string"},
                                "targetPaths": {
                                    "type": "array",
                                    "items": {"type": "string"},
                                },
                                "route": {"type": "string"},
                            },
                            "additionalProperties": False,
                        },
                        "description": "Specialist tasks.",
                    },
                },
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "run_workflow",
            "description": "Run a multi-stage specialist pipeline with live checklist and Stop cancellation.",
            "parameters": {
                "type": "object",
                "required": ["stages"],
                "properties": {
                    "goal": {"type": "string", "description": "Overall workflow objective."},
                    "stages": {
                        "type": "array",
                        "minItems": 1,
                        "maxItems": 5,
                        "items": {
                            "type": "object",
                            "required": ["name", "tasks"],
                            "properties": {
                                "name": {"type": "string"},
                                "mode": {"type": "string", "enum": ["parallel", "sequential"]},
                                "tasks": {
                                    "type": "array",
                                    "minItems": 1,
                                    "maxItems": 6,
                                    "items": {
                                        "type": "object",
                                        "required": ["role", "task"],
                                        "properties": {
                                            "role": {"type": "string", "enum": ["researcher", "coder", "verifier", "browser"]},
                                            "task": {"type": "string"},
                                            "targetPaths": {"type": "array", "items": {"type": "string"}},
                                            "route": {"type": "string"},
                                        },
                                        "additionalProperties": False,
                                    },
                                },
                            },
                            "additionalProperties": False,
                        },
                    },
                },
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "list_mcp_tools",
            "description": "Discover configured external MCP servers and list their available tools from .mcp.json.",
            "parameters": {"type": "object", "properties": {}, "additionalProperties": False},
        },
    },
    {
        "type": "function",
        "function": {
            "name": "call_mcp_tool",
            "description": "Invoke a tool exposed by a configured external MCP server in .mcp.json.",
            "parameters": {
                "type": "object",
                "required": ["server", "tool"],
                "properties": {
                    "server": {"type": "string", "description": "Configured MCP server name."},
                    "tool": {"type": "string", "description": "Tool name exported by that MCP server."},
                    "arguments": {"type": "object", "description": "JSON arguments object passed to tools/call."},
                },
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "debug_inspect",
            "description": (
                "Inspect a JavaScript (.js/.mjs/.cjs) or Python (.py) script via Node V8 Inspector or Python trace "
                "at an optional breakpoint line, returning call stack frames, local variables, and expression evaluation."
            ),
            "parameters": {
                "type": "object",
                "required": ["filePath"],
                "properties": {
                    "filePath": {"type": "string", "description": "Project-relative script path to debug."},
                    "breakLine": {"type": "integer", "minimum": 1, "description": "Optional 1-based line number."},
                    "expression": {"type": "string", "description": "Optional expression to evaluate in paused frame."},
                },
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "research_docs",
            "description": "Read-only lookup of offline compiler/runtime error docs or allowlisted external documentation pages.",
            "parameters": {
                "type": "object",
                "properties": {
                    "query": {"type": "string", "maxLength": 200, "description": "Error signature or library API topic."},
                    "url": {"type": "string", "description": "Optional allowlisted documentation URL (e.g. nodejs.org, docs.python.org, typescriptlang.org)."},
                },
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "web_search",
            "description": "Search web/docs/registries and return structured snippets.",
            "parameters": {
                "type": "object",
                "required": ["query"],
                "properties": {
                    "query": {"type": "string", "maxLength": 200, "description": "Search query."},
                    "packageName": {"type": "string", "maxLength": 120, "description": "Optional package name."},
                    "url": {"type": "string", "description": "Optional URL."},
                    "includeLiveWeb": {"type": "boolean", "description": "Live lookup (default true)."},
                    "openWeb": {"type": "boolean", "description": "Open web search."},
                },
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "external_browser_action",
            "description": "Permission-gated external (non-localhost) browser automation. Requires user approval for non-allowlisted domains and blocks file://, chrome://, and private/metadata IPs.",
            "parameters": {
                "type": "object",
                "required": ["action"],
                "properties": {
                    "action": {"type": "string", "enum": ["navigate", "extract_text", "click", "screenshot"]},
                    "url": {"type": "string", "description": "Target https:// or http:// external URL."},
                    "selector": {"type": "string", "description": "CSS selector for click or extract_text."},
                    "maxChars": {"type": "integer", "minimum": 500, "maximum": 16000},
                },
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "save_memory",
            "description": "Persist a project note/decision/fix/rule across sessions.",
            "parameters": {
                "type": "object",
                "required": ["key", "note"],
                "properties": {
                    "key": {"type": "string", "maxLength": 120, "description": "Unique key."},
                    "note": {"type": "string", "maxLength": 2500, "description": "Factual note."},
                    "category": {
                        "type": "string",
                        "enum": ["architecture", "decision", "fix", "rule", "scratchpad"],
                        "description": "Note category.",
                    },
                    "tags": {"type": "array", "items": {"type": "string"}, "description": "Tags."},
                },
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "read_memory",
            "description": "Read persisted project context memory, architectural decisions, past fix summaries, and scratchpad notes.",
            "parameters": {
                "type": "object",
                "properties": {
                    "category": {
                        "type": "string",
                        "enum": ["architecture", "decision", "fix", "rule", "scratchpad"],
                        "description": "Optional category filter.",
                    },
                    "query": {"type": "string", "maxLength": 200, "description": "Optional keyword filter."},
                    "limit": {"type": "integer", "minimum": 1, "maximum": 50},
                },
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "ask_question",
            "description": "Ask 1–4 multiple-choice requirement/design questions (never for approvals) and wait for reply.",
            "parameters": {
                "type": "object",
                "required": ["questions"],
                "properties": {
                    "questions": {
                        "type": "array",
                        "minItems": 1,
                        "maxItems": 4,
                        "items": {
                            "type": "object",
                            "required": ["question", "options"],
                            "properties": {
                                "question": {"type": "string", "minLength": 3, "maxLength": 400},
                                "options": {
                                    "type": "array",
                                    "minItems": 2,
                                    "maxItems": 6,
                                    "items": {"type": "string", "minLength": 1, "maxLength": 120},
                                },
                                "isMultiSelect": {"type": "boolean"},
                            },
                            "additionalProperties": False,
                        },
                    },
                },
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "discover_extensions",
            "description": "Read-only discovery of installed local skills, plugins, configured MCP servers, and curated extension catalog.",
            "parameters": {
                "type": "object",
                "properties": {
                    "query": {"type": "string", "maxLength": 120, "description": "Optional keyword filter."},
                    "kind": {"type": "string", "enum": ["all", "skill", "mcp", "plugin"]},
                },
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "git_status",
            "description": "Read-only Git inspection confined to workspaceRoot.",
            "parameters": {
                "type": "object",
                "properties": {
                    "action": {
                        "type": "string",
                        "enum": ["status", "diff", "branches", "submodules", "show", "reflog", "tags", "worktrees", "rebase_status"],
                        "description": "Action (default status).",
                    },
                    "staged": {"type": "boolean", "description": "Staged diff."},
                    "target": {"type": "string", "maxLength": 120, "description": "Ref/commit."},
                    "ref": {"type": "string", "maxLength": 120, "description": "Ref alias."},
                    "limit": {"type": "integer", "minimum": 1, "maximum": 30, "description": "Reflog limit."},
                },
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "git_stage_commit",
            "description": "Approval-gated Git mutation (rejects .env/secret/binary paths; requires explicit user approval).",
            "parameters": {
                "type": "object",
                "required": ["action"],
                "properties": {
                    "action": {
                        "type": "string",
                        "enum": [
                            "commit", "stash", "checkout", "restore", "unstage",
                            "tag", "merge", "merge_abort", "cherry_pick",
                            "discard", "rebase_start", "rebase_continue", "rebase_abort", "patch",
                        ],
                    },
                    "message": {"type": "string", "maxLength": 300, "description": "Message."},
                    "paths": {"type": "array", "items": {"type": "string"}, "description": "Target paths."},
                    "path": {"type": "string", "maxLength": 260, "description": "Single discard path."},
                    "branch": {"type": "string", "maxLength": 120, "description": "Target branch."},
                    "createBranch": {"type": "boolean"},
                    "stashAndSwitch": {"type": "boolean", "description": "Stash before checkout."},
                    "fetchFirst": {"type": "boolean", "description": "Fetch before checkout."},
                    "stashAction": {"type": "string", "enum": ["push", "list", "pop", "apply", "drop"]},
                    "stashRef": {"type": "string", "maxLength": 24, "description": "stash@{N} ref."},
                    "tag": {"type": "string", "maxLength": 80, "description": "Tag name."},
                    "ref": {"type": "string", "maxLength": 120, "description": "Commit ref."},
                    "onto": {"type": "string", "maxLength": 120, "description": "Rebase target."},
                    "patch": {"type": "string", "description": "Unified diff hunk."},
                    "unstage": {"type": "boolean", "description": "Reverse hunk."},
                },
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "git_log",
            "description": "Read-only Git commit history (hash, shortHash, author, relativeDate, subject) confined to workspaceRoot.",
            "parameters": {
                "type": "object",
                "properties": {
                    "limit": {"type": "integer", "minimum": 1, "maximum": 50, "description": "Max commits to return (default 15)."},
                    "path": {"type": "string", "maxLength": 260, "description": "Optional workspace-relative file or directory path."},
                },
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "git_blame",
            "description": "Read-only line attribution for a workspace file (blocks .env and .git paths).",
            "parameters": {
                "type": "object",
                "required": ["path"],
                "properties": {
                    "path": {"type": "string", "maxLength": 260, "description": "Workspace-relative file path."},
                    "startLine": {"type": "integer", "minimum": 1, "description": "1-based start line (default 1)."},
                    "endLine": {"type": "integer", "minimum": 1, "description": "1-based end line (default 100)."},
                },
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "git_pull",
            "description": "Approval-gated Git pull from remote. Requires explicit user approval before executing.",
            "parameters": {
                "type": "object",
                "properties": {
                    "remote": {"type": "string", "maxLength": 80, "description": "Remote name (default origin)."},
                    "branch": {"type": "string", "maxLength": 120, "description": "Optional branch name."},
                },
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "git_push",
            "description": "Approval-gated Git push to remote (force-push is forbidden). Requires explicit user approval before executing.",
            "parameters": {
                "type": "object",
                "properties": {
                    "remote": {"type": "string", "maxLength": 80, "description": "Remote name (default origin)."},
                    "branch": {"type": "string", "maxLength": 120, "description": "Optional branch name."},
                    "setUpstream": {"type": "boolean", "description": "Pass -u to set upstream tracking branch."},
                },
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "fetch_url",
            "description": "Fetch and extract clean text/Markdown from an http:// or https:// URL (docs, API references, or local dev server).",
            "parameters": {
                "type": "object",
                "required": ["url"],
                "properties": {
                    "url": {"type": "string", "maxLength": 1000, "description": "http:// or https:// URL to fetch."},
                    "maxChars": {"type": "integer", "minimum": 500, "maximum": 24000, "description": "Max characters to return (default 12000)."},
                    "selector": {"type": "string", "maxLength": 120, "description": "Optional tag/id/class filter (e.g. main, article, #content, .docs)."},
                },
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "update_steps",
            "description": "Publish or update a live ordered task checklist in the UI so multi-step tasks execute one by one (pending/running/done/failed/skipped).",
            "parameters": {
                "type": "object",
                "required": ["steps"],
                "properties": {
                    "steps": {
                        "type": "array",
                        "minItems": 1,
                        "maxItems": 12,
                        "items": {
                            "type": "object",
                            "required": ["label", "status"],
                            "properties": {
                                "label": {"type": "string", "maxLength": 80, "description": "Short step label."},
                                "status": {"type": "string", "enum": ["pending", "running", "done", "failed", "skipped"]},
                            },
                            "additionalProperties": False,
                        },
                    },
                },
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "system_diagnostics",
            "description": "Run allow-listed, read-only Windows host diagnostics (volumes, disks, USB/PnP devices, IPv4 network, top processes, OS info). Zero writes/deletes; fixed commands only.",
            "parameters": {
                "type": "object",
                "required": ["checks"],
                "properties": {
                    "checks": {
                        "type": "array",
                        "minItems": 1,
                        "maxItems": 6,
                        "items": {
                            "type": "string",
                            "enum": ["volumes", "disks", "usb_devices", "network", "processes", "os_info"],
                        },
                        "description": "Read-only host diagnostic checks to run.",
                    },
                },
                "additionalProperties": False,
            },
        },
    },
]
