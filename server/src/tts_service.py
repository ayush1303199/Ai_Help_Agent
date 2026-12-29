import re
from typing import Any, Callable, Dict, Optional
from urllib.parse import urlparse

import httpx
from fastapi.responses import JSONResponse

from provider_service import classify_provider_error, redact_provider_error

DEFAULT_GEMINI_TTS_MODEL = "gemini-3.8-flash-lite-tts"
ALLOWED_GEMINI_TTS_MODELS = frozenset({
    "gemini-3.8-flash-lite-tts",
    "gemini-3.8-flash-tts",
})
DEFAULT_GEMINI_TTS_VOICE = "Kore"
ALLOWED_GEMINI_TTS_VOICES = frozenset({
    "Kore",
    "Fola",
    "Puck",
    "Aoede",
    "Charon",
})
MAX_TTS_TEXT_CHARS = 4000
TTS_REQUEST_TIMEOUT_SECONDS = 45.0


def _clean_tts_text(raw_text: str) -> str:
    """Strip common markdown noise so TTS reads prose naturally."""
    text = re.sub(r"```[\s\S]*?```", " ", raw_text)
    text = re.sub(r"`([^`]+)`", r"\1", text)
    text = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", text)
    text = re.sub(r"^[#>*\-+]+\s*", "", text, flags=re.MULTILINE)
    text = re.sub(r"\*{1,3}([^*]+)\*{1,3}", r"\1", text)
    text = re.sub(r"\s+", " ", text).strip()
    return text[:MAX_TTS_TEXT_CHARS]


def _resolve_v1beta_interactions_url(base_url: str) -> str:
    """Normalize a Gemini provider base URL to the v1beta/interactions endpoint."""
    cleaned = (base_url or "https://generativelanguage.googleapis.com/v1beta").rstrip("/")
    if cleaned.endswith("/openai"):
        cleaned = cleaned[:-len("/openai")].rstrip("/")
    parsed = urlparse(cleaned)
    if not parsed.path or parsed.path == "/":
        cleaned = f"{cleaned}/v1beta"
    elif not parsed.path.endswith("/v1beta") and not parsed.path.endswith("/v1beta/"):
        cleaned = re.sub(r"/v1(?:alpha|beta)?$", "", cleaned) + "/v1beta"
    return f"{cleaned}/interactions"


def _extract_audio_part(payload: Dict[str, Any]) -> tuple[Optional[str], str]:
    """Return the last generated audio (base64_data, mime_type) from an Interaction payload."""
    audio_data: Optional[str] = None
    mime_type = "audio/wav"
    for step in payload.get("steps") or []:
        if not isinstance(step, dict) or step.get("type") != "model_output":
            continue
        for content in step.get("content") or []:
            if isinstance(content, dict) and content.get("type") == "audio" and content.get("data"):
                audio_data = str(content["data"])
                if isinstance(content.get("mime_type"), str) and content["mime_type"]:
                    mime_type = content["mime_type"]
    return audio_data, mime_type


class GeminiTtsService:
    """Synthesizes speech using Gemini 3.8 TTS over the v1beta Interactions API."""

    def __init__(
        self,
        get_provider: Callable[[], Optional[Any]],
        get_api_key: Callable[[str], str],
    ) -> None:
        self._get_provider = get_provider
        self._get_api_key = get_api_key

    async def synthesize(
        self,
        text: str,
        voice: str = DEFAULT_GEMINI_TTS_VOICE,
        style: str = "clear, natural, and conversational",
        model: str = DEFAULT_GEMINI_TTS_MODEL,
    ) -> Dict[str, Any] | JSONResponse:
        cleaned_text = _clean_tts_text(str(text or ""))
        if not cleaned_text:
            return JSONResponse(
                status_code=400,
                content={"error": "Text is required for speech synthesis.", "classification": "TTS_BAD_REQUEST"},
            )

        provider = self._get_provider()
        if not provider:
            return JSONResponse(
                status_code=503,
                content={
                    "error": "No enabled Gemini provider with an API key is configured for Read Aloud.",
                    "classification": "TTS_PROVIDER_UNAVAILABLE",
                },
            )

        api_key = self._get_api_key(provider.id)
        if not api_key:
            return JSONResponse(
                status_code=502,
                content={
                    "error": "The configured Gemini provider has no available API key.",
                    "classification": "TTS_AUTH_ERROR",
                },
            )

        selected_model = model if model in ALLOWED_GEMINI_TTS_MODELS else DEFAULT_GEMINI_TTS_MODEL
        selected_voice = voice if voice in ALLOWED_GEMINI_TTS_VOICES else DEFAULT_GEMINI_TTS_VOICE
        selected_style = str(style or "clear, natural, and conversational").strip()[:200]

        endpoint = _resolve_v1beta_interactions_url(getattr(provider, "base_url", ""))
        body: Dict[str, Any] = {
            "model": selected_model,
            "input": [{
                "type": "user_input",
                "content": [{
                    "type": "text",
                    "text": cleaned_text,
                    "annotations": [{
                        "type": "speech_metadata",
                        "style": selected_style,
                    }],
                }],
            }],
            "response_format": {"type": "audio"},
            "generation_config": {
                "speech_config": [{"voice": selected_voice}],
            },
        }

        try:
            async with httpx.AsyncClient(timeout=TTS_REQUEST_TIMEOUT_SECONDS) as client:
                response = await client.post(
                    endpoint,
                    headers={"x-goog-api-key": api_key, "content-type": "application/json"},
                    json=body,
                )
        except (TimeoutError, httpx.TimeoutException) as error:
            classified = classify_provider_error(None, error, (api_key,))
            return JSONResponse(
                status_code=504,
                content={"error": classified["reason"], "classification": classified["category"]},
            )
        except httpx.HTTPError as error:
            classified = classify_provider_error(None, error, (api_key,))
            return JSONResponse(
                status_code=502,
                content={"error": classified["reason"], "classification": classified["category"]},
            )

        if response.status_code >= 400:
            classified = classify_provider_error(response.status_code, response.text, (api_key,))
            return JSONResponse(
                status_code=response.status_code if response.status_code in (400, 401, 403, 429) else 502,
                content={
                    "error": classified["reason"],
                    "classification": classified["category"],
                    "detail": redact_provider_error(response.text, (api_key,)),
                },
            )

        try:
            payload = response.json()
        except ValueError:
            return JSONResponse(
                status_code=502,
                content={"error": "Gemini TTS returned an invalid JSON response.", "classification": "TTS_INVALID_RESPONSE"},
            )

        audio_data, mime_type = _extract_audio_part(payload if isinstance(payload, dict) else {})
        if not audio_data:
            return JSONResponse(
                status_code=502,
                content={"error": "Gemini TTS response did not contain audio data.", "classification": "TTS_EMPTY_AUDIO"},
            )

        return {
            "audioBase64": audio_data,
            "mimeType": mime_type,
            "model": selected_model,
            "voice": selected_voice,
        }
