import os
import json
import sys
from pathlib import Path

APP_ROOT = Path(__file__).resolve().parent.parent
_bundle_root = Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parents[2]))
_settings_path = Path(os.getenv("AI_RUNTIME_SETTINGS_PATH", _bundle_root / "runtimeSettings.json"))
if not _settings_path.exists():
    _settings_path = Path(__file__).resolve().parents[2] / "src" / "config" / "runtimeSettings.json"
try:
    RUNTIME_SETTINGS = json.loads(_settings_path.read_text(encoding="utf-8"))
except (OSError, json.JSONDecodeError) as error:
    raise RuntimeError(f"Application runtime settings could not be loaded from {_settings_path}.") from error

SERVICES = RUNTIME_SETTINGS["services"]
CLIENT_SETTINGS = RUNTIME_SETTINGS["client"]
BACKEND_SETTINGS = RUNTIME_SETTINGS["backend"]
DEVELOPER_SETTINGS = RUNTIME_SETTINGS["developer"]
ELECTRON_SETTINGS = RUNTIME_SETTINGS["electron"]


def _setting(environment_name: str, value: int | float) -> int | float:
    configured = os.getenv(environment_name)
    return type(value)(configured) if configured is not None else value


def env_timeout_seconds(name: str, default: float, min_value: float = 0.0) -> float:
    """Resolve a timeout in seconds from env; returns default if unset or invalid.
    Pass min_value=0.0 to allow 0 to mean 'no fixed wall-clock cap' where callers opt in.
    """
    raw = str(os.getenv(name) or "").strip()
    if not raw:
        return float(default)
    try:
        parsed = float(raw)
    except ValueError:
        return float(default)
    if parsed < min_value:
        return float(default)
    return parsed


PORT = int(_setting("PORT", SERVICES["http"]["port"]))
WS_PORT = int(_setting("WS_PORT", SERVICES["websocket"]["port"]))
CODING_WS_PORT = int(_setting("CODING_WS_PORT", SERVICES["codingWebsocket"]["port"]))
MAX_PDF_MB = int(_setting("MAX_PDF_MB", BACKEND_SETTINGS["maxPdfMb"]))
MAX_TOKENS = int(_setting("AI_MAX_TOKENS", BACKEND_SETTINGS["maxCompletionTokens"]))
PROVIDER_RETRY_ATTEMPTS = int(BACKEND_SETTINGS["providerRetryAttempts"])
PROVIDER_RETRY_MAX_SECONDS = float(BACKEND_SETTINGS["providerRetryMaxSeconds"])
MAX_MODEL_INPUT_CHARS = int(_setting("AI_MAX_INPUT_CHARS", BACKEND_SETTINGS["maxModelInputChars"]))
MAX_MODEL_MESSAGE_CHARS = int(_setting("AI_MAX_MESSAGE_CHARS", BACKEND_SETTINGS["maxModelMessageChars"]))
MAX_MODEL_SYSTEM_CHARS = int(_setting("AI_MAX_SYSTEM_CHARS", BACKEND_SETTINGS["maxModelSystemChars"]))
MODEL_REQUEST_TIMEOUT_SECONDS = float(BACKEND_SETTINGS["modelRequestTimeoutSeconds"])
MODEL_CATALOG_TIMEOUT_SECONDS = float(BACKEND_SETTINGS["modelCatalogTimeoutSeconds"])
STT_REQUEST_TIMEOUT_SECONDS = float(BACKEND_SETTINGS["sttRequestTimeoutSeconds"])
CODING_COMPLETION_TOKENS = int(BACKEND_SETTINGS["codingCompletionTokens"])
CODING_CONTEXT_BUDGET_TOKENS = int(
    _setting("AI_CODING_CONTEXT_BUDGET_TOKENS", BACKEND_SETTINGS["codingContextBudgetTokens"])
)
CODING_CONTEXT_FALLBACK_BUDGET_TOKENS = int(
    _setting("AI_CODING_CONTEXT_FALLBACK_BUDGET_TOKENS", BACKEND_SETTINGS["codingContextFallbackBudgetTokens"])
)
CODING_PROVIDER_INPUT_LIMIT_TOKENS = int(
    _setting("AI_CODING_PROVIDER_INPUT_LIMIT_TOKENS", BACKEND_SETTINGS["codingProviderInputLimitTokens"])
)
CODING_CONTEXT_SAFETY_RATIO = float(BACKEND_SETTINGS["codingContextSafetyRatio"])
CODING_CONTEXT_BYTES_PER_TOKEN = int(BACKEND_SETTINGS["codingContextBytesPerToken"])
CODING_CONTEXT_RETRY_RATIO = float(BACKEND_SETTINGS["codingContextRetryRatio"])
if CODING_PROVIDER_INPUT_LIMIT_TOKENS < 0:
    raise RuntimeError("AI_CODING_PROVIDER_INPUT_LIMIT_TOKENS cannot be negative.")
if CODING_CONTEXT_BUDGET_TOKENS < 512 or CODING_CONTEXT_FALLBACK_BUDGET_TOKENS < 512:
    raise RuntimeError("Coding context token budgets must be at least 512 tokens.")
if not 0 < CODING_CONTEXT_SAFETY_RATIO <= 0.8:
    raise RuntimeError("codingContextSafetyRatio must be greater than 0 and at most 0.8.")
if not 1 <= CODING_CONTEXT_BYTES_PER_TOKEN <= 2:
    raise RuntimeError("codingContextBytesPerToken must be 1 or 2.")
CODING_TOOL_ROUNDS = int(BACKEND_SETTINGS["codingToolRounds"])
CODING_CONVERSATION_CHARS = int(BACKEND_SETTINGS["codingConversationChars"])
CODING_TOOL_RESULT_CHARS = int(BACKEND_SETTINGS["codingToolResultChars"])
CODING_FINAL_EVIDENCE_CHARS = int(BACKEND_SETTINGS["codingFinalEvidenceChars"])
CODING_TOOL_WAIT_TIMEOUT_SECONDS = float(BACKEND_SETTINGS["codingToolWaitTimeoutSeconds"])
CODING_CANCELLATION_TIMEOUT_SECONDS = float(BACKEND_SETTINGS["codingCancellationTimeoutSeconds"])
if not 0 < CODING_CANCELLATION_TIMEOUT_SECONDS <= 30:
    raise RuntimeError("codingCancellationTimeoutSeconds must be greater than 0 and at most 30.")
CODING_MAX_HISTORY_MESSAGES = int(BACKEND_SETTINGS["codingMaxHistoryMessages"])
CODING_MAX_PATH_CHARS = int(BACKEND_SETTINGS["codingMaxPathChars"])
CODING_MAX_REQUEST_CHARS = int(BACKEND_SETTINGS["codingMaxRequestChars"])
PROVIDER_ERROR_MAX_CHARS = int(BACKEND_SETTINGS["providerErrorMaxChars"])
AGENT_ACTIVITY_MAX_ENTRIES = int(BACKEND_SETTINGS["agentActivityMaxEntries"])
TRANSCRIPTION_PROMPT = os.getenv("TRANSCRIPTION_PROMPT", BACKEND_SETTINGS["transcriptionPrompt"])
CONFIG_PATH = Path(os.getenv("AI_PROVIDER_CONFIG_PATH", Path.home() / ".ai-help-agent" / "provider-config.json"))
STT_TRANSCRIPTION_PROMPT = TRANSCRIPTION_PROMPT
MEETING_TRANSCRIPTION_PROMPT = BACKEND_SETTINGS["meetingTranscriptionPrompt"]
