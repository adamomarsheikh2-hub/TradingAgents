"""Claude through Claude Code on a Claude subscription, with no API key.

Each model call runs ``claude -p`` (Claude Code in print mode) once, with every
built-in tool, MCP server and saved session turned off, so the model only reads
the prompt and writes an answer. It signs in with ``CLAUDE_CODE_OAUTH_TOKEN``,
the long-lived token ``claude setup-token`` prints for a Pro or Max plan.

The agents' own tools (prices, news, filings) still run here in Python: when
tools are bound, the model answers in a JSON shape that lists the calls it
wants, and they come back as ordinary LangChain tool calls. Structured output
uses Claude Code's ``--json-schema``.

The child process gets a scrubbed environment: the token, PATH and HOME, and
nothing else, so no broker or data-vendor key can reach it.

When the plan's usage limit is reached, a call raises ``ClaudeUsageLimit``;
the autopilot stops analysing for the day and picks the rest up the next day.
"""

from __future__ import annotations

import json
import logging
import os
import re
import shutil
import subprocess
import tempfile
import time
import uuid
from typing import Any, Sequence

from langchain_core.language_models.chat_models import BaseChatModel
from langchain_core.messages import AIMessage, BaseMessage, HumanMessage, SystemMessage, ToolMessage
from langchain_core.outputs import ChatGeneration, ChatResult
from langchain_core.runnables import RunnableLambda
from langchain_core.utils.function_calling import convert_to_openai_tool

from .base_client import BaseLLMClient

logger = logging.getLogger(__name__)

TOKEN_ENV = "CLAUDE_CODE_OAUTH_TOKEN"
USAGE_LIMIT_MARK = "CLAUDE_USAGE_LIMIT"
# The plan's own limit (waits hours) vs a short rate limit or outage (retry).
_LIMIT_RE = re.compile(r"usage limit|limit will reset|limit reached|out of (extra )?usage|hit your (usage )?limit", re.I)
_TRANSIENT_RE = re.compile(r"overloaded|rate.?limit|\b(429|500|502|503|529)\b|timeout|timed out|connection|ECONNRESET", re.I)
_AUTH_RE = re.compile(r"no_credential|Not logged in|\b401\b|invalid.{0,20}token|authentication", re.I)


class ClaudeUsageLimit(RuntimeError):
    """The subscription's usage limit is reached: wait for it to reset."""

    def __init__(self, detail: str):
        super().__init__(f"{USAGE_LIMIT_MARK}: {detail}")


def is_usage_limit(error: str | BaseException | None) -> bool:
    return bool(error) and USAGE_LIMIT_MARK in str(error)


# ------------------------------------------------------------------ prompt
def _text(content: Any) -> str:
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return "\n".join(c.get("text", "") if isinstance(c, dict) else str(c) for c in content)
    return str(content)


def render(messages: Sequence[BaseMessage]) -> tuple[str, str]:
    """(system prompt, conversation) for one ``claude -p`` call."""
    system = "\n\n".join(_text(m.content) for m in messages if isinstance(m, SystemMessage))
    rest = [m for m in messages if not isinstance(m, SystemMessage)]
    if len(rest) == 1 and isinstance(rest[0], HumanMessage):
        return system, _text(rest[0].content)
    parts = []
    for m in rest:
        if isinstance(m, HumanMessage):
            parts.append(f"[USER]\n{_text(m.content)}")
        elif isinstance(m, AIMessage):
            said = _text(m.content).strip()
            calls = "".join(f"\n[YOU CALLED {c['name']}({json.dumps(c['args'], default=str)}) id={c.get('id')}]"
                            for c in (m.tool_calls or []))
            parts.append(f"[YOU]\n{said}{calls}".rstrip())
        elif isinstance(m, ToolMessage):
            parts.append(f"[TOOL RESULT {m.name or ''} id={m.tool_call_id}]\n{_text(m.content)}")
        else:
            parts.append(_text(m.content))
    parts.append("[Continue: write your next reply.]")
    return system, "\n\n".join(parts)


def tool_schema(tools: list[dict]) -> dict:
    names = [t["function"]["name"] for t in tools]
    return {
        "type": "object",
        "properties": {
            "content": {"type": "string", "description": "Your reply. Your full final answer when you call no tools."},
            "tool_calls": {
                "type": "array",
                "description": "Tools to call now; their results come back in the next turn. Empty when you are done.",
                "items": {
                    "type": "object",
                    "properties": {"name": {"type": "string", "enum": names}, "args": {"type": "object"}},
                    "required": ["name", "args"],
                },
            },
        },
        "required": ["content", "tool_calls"],
    }


def tool_instructions(tools: list[dict]) -> str:
    lines = ["\n\n## Tools you can call",
             "Answer in the JSON shape you are given. To fetch data, list the calls in `tool_calls` "
             "(several at once is fine) and keep `content` short; the results come back to you. "
             "When you have what you need, leave `tool_calls` empty and write your full answer in `content`.", ""]
    for t in tools:
        f = t["function"]
        lines.append(f"- `{f['name']}`: {f.get('description', '').strip()}\n  arguments: {json.dumps(f.get('parameters', {}))}")
    return "\n".join(lines)


def _strip_fences(s: str) -> str:
    s = s.strip()
    m = re.match(r"^```(?:json)?\s*(.*?)\s*```$", s, re.S)
    return m.group(1) if m else s


# ------------------------------------------------------------------- model
class ChatClaudeCode(BaseChatModel):
    model: str = "opus"
    effort: str | None = None
    timeout: float = 900
    max_retries: int = 2
    claude_bin: str = "claude"

    @property
    def _llm_type(self) -> str:
        return "claude-code"

    @property
    def _identifying_params(self) -> dict:
        return {"model": self.model, "effort": self.effort}

    # LangChain hooks -----------------------------------------------------
    def bind_tools(self, tools, **kwargs):
        return self.bind(cc_tools=[convert_to_openai_tool(t) for t in tools], **kwargs)

    def with_structured_output(self, schema, include_raw: bool = False, **kwargs):
        if isinstance(schema, dict):
            json_schema, parse = schema, (lambda d: d)
        else:
            json_schema, parse = schema.model_json_schema(), schema.model_validate

        def _parse(msg: AIMessage):
            data = msg.additional_kwargs.get("structured")
            return None if data is None else parse(data)

        return self.bind(cc_schema=json_schema) | RunnableLambda(_parse)

    def _generate(self, messages, stop=None, run_manager=None, cc_tools=None, cc_schema=None, **kwargs) -> ChatResult:
        system, prompt = render(messages)
        schema = cc_schema
        if cc_tools:
            system += tool_instructions(cc_tools)
            schema = tool_schema(cc_tools)
        if schema is not None:   # stated in the prompt too, in case --json-schema is not honoured
            system += ("\n\n## Answer format\nReply with only one JSON object matching this JSON Schema, no prose around it:\n"
                       + json.dumps(schema))
        data = self._call(system, prompt, schema)

        structured = data.get("structured_output")
        if structured is None and schema is not None:
            try:
                structured = json.loads(_strip_fences(data.get("result") or ""))
            except ValueError:
                structured = None

        if cc_tools:
            reply = structured if isinstance(structured, dict) else {"content": data.get("result") or "", "tool_calls": []}
            calls = [{"name": c["name"], "args": c.get("args") or {}, "id": f"call_{uuid.uuid4().hex[:12]}", "type": "tool_call"}
                     for c in reply.get("tool_calls") or [] if isinstance(c, dict) and c.get("name")]
            message = AIMessage(content=reply.get("content") or "", tool_calls=calls)
        elif schema is not None:
            message = AIMessage(content=json.dumps(structured) if structured is not None else (data.get("result") or ""),
                                additional_kwargs={"structured": structured})
        else:
            message = AIMessage(content=data.get("result") or "")

        u = data.get("usage") or {}
        tokens_in = (u.get("input_tokens") or 0) + (u.get("cache_read_input_tokens") or 0) + (u.get("cache_creation_input_tokens") or 0)
        tokens_out = u.get("output_tokens") or 0
        message.usage_metadata = {"input_tokens": tokens_in, "output_tokens": tokens_out, "total_tokens": tokens_in + tokens_out}
        message.response_metadata = {"model_name": self.model, "duration_ms": data.get("duration_ms")}
        return ChatResult(generations=[ChatGeneration(message=message)],
                          llm_output={"token_usage": {"prompt_tokens": tokens_in, "completion_tokens": tokens_out,
                                                      "total_tokens": tokens_in + tokens_out}, "model_name": self.model})

    # The subprocess ------------------------------------------------------
    def _env(self) -> dict:
        env = {k: os.environ[k] for k in ("PATH", "HOME", "LANG", "TZ", TOKEN_ENV) if os.environ.get(k)}
        env.update(DISABLE_AUTOUPDATER="1", DISABLE_TELEMETRY="1", DISABLE_ERROR_REPORTING="1",
                   CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC="1")
        return env

    def _call(self, system: str, prompt: str, schema: dict | None) -> dict:
        if not os.environ.get(TOKEN_ENV):
            raise RuntimeError(f"{TOKEN_ENV} is not set: run `claude setup-token` and add the token to the server's variables.")
        binary = shutil.which(self.claude_bin) or self.claude_bin
        attempt = 0
        while True:
            with tempfile.TemporaryDirectory(prefix="cc-") as work:
                sys_file = os.path.join(work, "system.md")
                with open(sys_file, "w", encoding="utf-8") as fh:
                    fh.write(system or "You are a careful financial analyst.")
                cmd = [binary, "-p", "--output-format", "json", "--model", self.model, "--tools", "",
                       "--no-session-persistence", "--strict-mcp-config", "--system-prompt-file", sys_file]
                if self.effort:
                    cmd += ["--effort", self.effort]
                if schema is not None:
                    cmd += ["--json-schema", json.dumps(schema)]
                try:
                    proc = subprocess.run(cmd, input=prompt, capture_output=True, text=True, encoding="utf-8", errors="replace",
                                          timeout=self.timeout, cwd=work, env=self._env())
                    out = proc.stdout.strip()
                    data = json.loads(out[out.find("{"):]) if "{" in out else {}
                    error = None
                    if not data:
                        error = (proc.stderr or out or f"exit {proc.returncode}").strip()[-800:]
                    elif data.get("is_error"):
                        error = f"{data.get('api_error') or ''} {data.get('api_error_status') or ''} {data.get('result') or ''}".strip()
                except subprocess.TimeoutExpired:
                    data, error = {}, f"timed out after {self.timeout:.0f}s"
                except ValueError:
                    data, error = {}, f"unreadable output: {proc.stdout[-500:]} {proc.stderr[-300:]}"
            if error is None:
                return data
            if _LIMIT_RE.search(error):
                raise ClaudeUsageLimit(error[:400])
            if _AUTH_RE.search(error):
                raise RuntimeError(f"Claude Code could not sign in (check {TOKEN_ENV}): {error[:300]}")
            if attempt < self.max_retries and _TRANSIENT_RE.search(error):
                attempt += 1
                logger.warning("claude -p failed (%s); retry %d", error[:200], attempt)
                time.sleep(10 * attempt)
                continue
            raise RuntimeError(f"claude -p failed: {error[:600]}")


class ClaudeCodeClient(BaseLLMClient):
    """Provider ``claude_code``: models by Claude Code alias (opus, sonnet, haiku) or full id."""

    provider = "claude_code"

    def get_llm(self) -> Any:
        kw = {"model": self.model}
        for key in ("effort", "timeout", "max_retries", "callbacks"):
            if self.kwargs.get(key) is not None:
                kw[key] = self.kwargs[key]
        return ChatClaudeCode(**kw)

    def validate_model(self) -> bool:
        return True
