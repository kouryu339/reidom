"""Small AI surface. The engine owns validation, authority and transactions."""
from __future__ import annotations

import hmac
import json
import os
import re
import subprocess
from . import disband
from pathlib import Path
from corework_agent_tool import AIOutput, ToolErrorCode, register_tool, serve
from .runtime_rpc import RuntimeHostClient, RuntimeHostError


@register_tool(
    name="ProjectEdit",
    description="Validate or atomically edit the active project. Use native GrepJson on projects/current.json, schema.json and editing-guide.json first. Manual editing blocks AI writes.",
    parameters=[{"name":"edit_json", "param_type":"String", "required":True,
        "description":"JSON object with project_id, expected_revision, edit_epoch, request_id, reason, changes, optional mode (validate or commit, default commit). Read editing-guide.json for the operation forms."}],
    outputs=[{"name":"result", "field_type":"Object", "description":"Committed project revision or structured rejection."}],
    readonly=False, destructive=False, idempotent=True, open_world=False, secret=False,
)
def project_edit(ctx, edit_json: str) -> AIOutput:
    try:
        channel, credential = authorized_context(ctx)
        engine = RuntimeHostClient(os.getenv("REIDOM_ENGINE_ENDPOINT", "127.0.0.1:47120"),
                                   token=os.getenv("REIDOM_ENGINE_TOKEN", ""))
        if engine.token and engine._request({"method": "engine.health"}).get("desktop_authenticated") is not True:
            raise RuntimeHostError("The engine does not support desktop authentication")
        if channel == "mcp" and ctx.host_context["reidom"].get("status_only") is True:
            result = engine._request({"method":"agent.status", "_connection_token":credential})
            return AIOutput(result=result, to_ai="已连接本机 Reidom。")
        if len(edit_json.encode("utf-8")) > 1_000_000:
            raise ValueError("Edit exceeds 1 MB; split by musical phrase")
        request = json.loads(edit_json)
        if channel == "mcp" and ctx.host_context["reidom"].get("audio_review_only") is True:
            if not isinstance(request, dict) or set(request) not in ({"path"}, {"path","reference"}, {"path","backing"}):
                raise RuntimeHostError("Expected path and at most one of reference or backing","invalid_audio_review")
            engine._request({"method":"agent.status", "_connection_token":credential})
            paths = {name: local_source_path({"path":value}, (".wav",".flac",".aiff",".aif",".mp3"))
                     for name,value in request.items()}
            result = engine._request({"method":"agent.audio_review", "_connection_token":credential, **paths}, timeout=300)
            return AIOutput(result=result, to_ai="本地音频检查完成；请对照原音试听，不要直接按提示改音。")
        if channel == "mcp" and ctx.host_context["reidom"].get("review_only") is True:
            if (not isinstance(request, dict) or not {"project_id","expected_revision"} <= set(request) <= {"project_id","expected_revision","profiles"}
                    or not isinstance(request.get("profiles",{}),dict)
                    or any(not k or len(k)>128 or not isinstance(v,str) for k,v in request.get("profiles",{}).items())
                    or not isinstance(request["project_id"], str) or not 1 <= len(request["project_id"]) <= 128
                    or type(request["expected_revision"]) is not int or request["expected_revision"] < 0):
                raise RuntimeHostError("Expected project_id, expected_revision and optional profiles map","invalid_project_review")
            result = engine._request({"method":"agent.review", "_connection_token":credential, **request}, timeout=60)
            return AIOutput(result=result, to_ai="只读编曲检查完成；试听后再决定是否修改。")
        if channel == "mcp" and ctx.host_context["reidom"].get("import_source_only") is True:
            # Authenticate the client before resolving or opening any local file.
            engine._request({"method":"agent.status", "_connection_token":credential})
            path = local_source_path(request)
            result = engine._request({"method":"agent.import_sound_source", "path":path,
                                      "_connection_token":credential}, timeout=300)
            return AIOutput(result=result, to_ai="音源已导入；未修改任何作品。")
        if channel == "mcp" and ctx.host_context["reidom"].get("create_only") is True:
            if not isinstance(request, dict) or not {"name", "request_id"} <= request.keys() <= {"name", "request_id", "tempo"}:
                return rejected("invalid_create", "Expected name, request_id, and optional tempo", ToolErrorCode.INVALID_ARGUMENT)
            if isinstance(request["name"], str) and any(ord(char) < 32 for char in request["name"]):
                return rejected("invalid_create", "Project name must not contain control characters", ToolErrorCode.INVALID_ARGUMENT)
            tempo = request.get("tempo", 120)
            if type(tempo) not in (int, float) or not 20 <= tempo <= 300:
                return rejected("invalid_create", "Tempo must be a number from 20 to 300 BPM", ToolErrorCode.INVALID_ARGUMENT)
            result = engine._request({**request, "method": "document.create", "_connection_token": credential})
            message = "空白作品已保存到作品库。" if result["created"] else "这次请求已创建过作品。"
            if result.get("index_updated") is False:
                message += " 作品已保存，但作品索引尚未刷新。"
            return AIOutput(result=result, to_ai=message)
        check_edit(request)
        if channel == "orbit" and request["project_id"] != credential:
            raise RuntimeHostError("The project is outside this Orbit conversation", "project_scope")
        result = engine._request({**request, "method": "document.edit",
                                  "_external": channel == "mcp", "_connection_token": credential if channel == "mcp" else ""}, timeout=60)
        message = f"已提交 r{result['revision']}。" if result["applied"] else "校验通过，未修改作品。"
        if result.get("index_updated") is False:
            message += " 作品已保存，但作品索引尚未刷新。"
        return AIOutput(result=result, to_ai=message)
    except RuntimeHostError as error:
        tool_code = {
            "unauthorized": ToolErrorCode.PERMISSION_DENIED,
            "connection_inactive": ToolErrorCode.PERMISSION_DENIED,
            "project_scope": ToolErrorCode.PERMISSION_DENIED,
            "manual_edit_active": ToolErrorCode.PERMISSION_DENIED,
            "revision_conflict": ToolErrorCode.CONFLICT,
            "duplicate_request": ToolErrorCode.CONFLICT,
            "engine_unavailable": ToolErrorCode.UNAVAILABLE,
            "review_busy": ToolErrorCode.UNAVAILABLE,
            "library_unavailable": ToolErrorCode.UNAVAILABLE,
            "library_save_failed": ToolErrorCode.UNAVAILABLE,
        }.get(error.code, ToolErrorCode.INVALID_ARGUMENT)
        return rejected(error.code, str(error), tool_code)
    except (ValueError, TypeError, RecursionError):
        return rejected("invalid_edit", "Invalid edit JSON or request fields", ToolErrorCode.INVALID_ARGUMENT)


def rejected(code: str, message: str, tool_code: ToolErrorCode) -> AIOutput:
    return AIOutput(
        result={"code": code, "message": message},
        to_ai=f"{code}: {message}",
        error_code=tool_code,
    )


def authorized_context(ctx) -> tuple[str, str]:
    host = ctx.host_context if isinstance(ctx.host_context, dict) else {}
    context = host.get("reidom")
    if not isinstance(context, dict):
        raise RuntimeHostError("Reidom host authorization required", "unauthorized")
    grant = context.get("connection_token")
    if isinstance(grant, str) and re.fullmatch(r"[0-9a-f]{64}", grant):
        return "mcp", grant
    orbit = context.get("orbit_token")
    project = context.get("project_id")
    expected = os.getenv("REIDOM_ORBIT_TOKEN", "")
    if expected and isinstance(project, str) and project and isinstance(orbit, str) and hmac.compare_digest(orbit.encode(), expected.encode()):
        return "orbit", project
    raise RuntimeHostError("Reidom host authorization required", "unauthorized")


@register_tool(
    name="DisbandSeparate", description=disband.HELP,
    parameters=[{"name":"request_json", "param_type":"String", "required":True,
                 "description":"JSON object. action: catalog, estimate, submit, status or download. " + disband.HELP}],
    outputs=[{"name":"result", "field_type":"Object", "description":"Estimate, job receipt, status or local stems."}],
    readonly=False, destructive=False, idempotent=False, open_world=True, secret=False,
)
def disband_separate(ctx, request_json: str) -> AIOutput:
    try:
        channel, credential = authorized_context(ctx)
        engine = RuntimeHostClient(os.environ["REIDOM_ENGINE_ENDPOINT"], token=os.environ["REIDOM_ENGINE_TOKEN"])
        if channel == "mcp":
            engine._request({"method":"agent.status", "_connection_token":credential})
        elif engine._request({"method":"document.get"}).get("project_id") != credential:
            raise RuntimeHostError("Project changed", "project_scope")
        if len(request_json) > 16384:
            raise disband.DisbandError("Request too large")
        result = disband.run(json.loads(request_json), local_source_path)
        return AIOutput(result=result, to_ai=json.dumps(result, ensure_ascii=False))
    except RuntimeHostError as exc:
        return rejected(exc.code, str(exc), ToolErrorCode.PERMISSION_DENIED)
    except disband.DisbandError as exc:
        return rejected("disband_error", str(exc), ToolErrorCode.INVALID_ARGUMENT)
    except (ValueError, TypeError, KeyError, IndexError, OSError, subprocess.SubprocessError):
        return rejected("disband_unavailable", "Check ffprobe, local files and Disband response. Retry downloads by ID.", ToolErrorCode.UNAVAILABLE)


@register_tool(
    name="LocalModels", description="Use the desktop Rust model manager for offline vocal transcription. MCP only.",
    parameters=[{"name":"request_json","param_type":"String","required":True,
                 "description":"JSON object: list, download, transcribe or status."}],
    outputs=[{"name":"result","field_type":"Object","description":"Catalog, job or file paths."}],
    readonly=False, destructive=False, idempotent=False, open_world=True, secret=False,
)
def local_models(ctx, request_json: str) -> AIOutput:
    try:
        channel, grant = authorized_context(ctx)
        if channel != "mcp":
            return rejected("unauthorized","Desktop MCP connection required",ToolErrorCode.PERMISSION_DENIED)
        request = json.loads(request_json)
        if not isinstance(request, dict) or len(request_json)>16384:
            raise ValueError()
        if request.get("action")=="transcribe":
            request["path"]=local_source_path({"path":request.get("path")},(".wav",".flac",".mp3"))
        client=RuntimeHostClient(os.environ["REIDOM_MODELS_ENDPOINT"],token=grant)
        result=client._request({"request":request})
        return AIOutput(result=result,to_ai=json.dumps(result,ensure_ascii=False))
    except RuntimeHostError as exc:
        return rejected(exc.code,str(exc),ToolErrorCode.INVALID_ARGUMENT)
    except (KeyError, ValueError, TypeError, OSError):
        return rejected("model_unavailable","Check the request and restart Reidom if needed.",ToolErrorCode.UNAVAILABLE)


def local_source_path(request, extensions=(".sf2", ".sf3", ".sfz", ".dspreset", ".dslibrary",
                                           ".multisample", ".dls", ".gig", ".exs",
                                           ".wav", ".flac", ".aif", ".aiff", ".reidom-source.json")) -> str:
    raw = request.get("path") if isinstance(request, dict) and request.keys() == {"path"} else None
    if not isinstance(raw, str) or not 0 < len(raw) <= 4096 or any(ord(c) < 32 for c in raw):
        raise RuntimeHostError("Expected one absolute local source path", "invalid_source_path")
    path = Path(raw)
    if (not path.is_absolute() or raw.replace("\\", "/").startswith("//")
            or ".." in path.parts or ":" in raw[len(path.drive):]
            or not raw.lower().endswith(extensions)):
        raise RuntimeHostError("Choose a local file: " + ", ".join(extensions), "invalid_source_path")
    if os.name == "nt" and (not re.fullmatch(r"[A-Za-z]:", path.drive) or path.is_reserved()):
        raise RuntimeHostError("Expected a local drive path", "invalid_source_path")
    # Reject junctions and symbolic links, including those in parent directories.
    if any(p.is_symlink() or (getattr(p, "is_junction", lambda: False)()) for p in (path, *path.parents)):
        raise RuntimeHostError("Linked source paths are not supported", "invalid_source_path")
    return str(path)


def check_edit(request) -> None:
    required = {"project_id", "expected_revision", "edit_epoch", "request_id", "reason", "changes"}
    if not isinstance(request, dict) or not required <= request.keys() <= required | {"mode"}:
        raise ValueError("Invalid keys")
    for key, bound in (("project_id", 256), ("request_id", 128), ("reason", 500)):
        if not isinstance(request[key], str) or not request[key].strip() or len(request[key]) > bound:
            raise ValueError(f"Invalid {key}")
    for key in ("expected_revision", "edit_epoch"):
        if type(request[key]) is not int or not 0 <= request[key] <= (1 << 53) - 1:
            raise ValueError(f"Invalid {key}")
    if request.get("mode", "commit") not in ("validate", "commit"):
        raise ValueError("Invalid mode")
    if not isinstance(request["changes"], list) or not 1 <= len(request["changes"]) <= 128:
        raise ValueError("Invalid changes")


def main() -> None:
    serve(host="127.0.0.1", port=int(os.getenv("REIDOM_MIDI_TOOL_PORT", "50120")))


if __name__ == "__main__":
    main()
