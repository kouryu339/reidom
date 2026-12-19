"""Local JSON-RPC adapter; the Orbit gRPC host still executes ProjectEdit."""
from __future__ import annotations

import json
import re
import sys
import uuid
from . import disband
from pathlib import Path

import grpc
from corework_agent_tool import ToolErrorCode, _load_proto_modules


VERSIONS = ("2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05")
MAX_LINE = 2_000_000
TOOL_NAME = "project_edit"
REVIEW = "project_review"
AUDIO_REVIEW = "audio_review"
CREATE = "project_create"
STATUS = "reidom_status"
IMPORT_SOURCE = "import_sound_source"
SEPARATE = "disband_separate"
LOCAL_MODELS = "local_models"


def read_connection(path: Path) -> dict:
    with path.open("rb") as file:
        data = file.read(8193)
    if len(data) > 8192:
        raise ValueError("Invalid Reidom connection")
    connection = json.loads(data)
    if (connection["schema"] != "reidom-agent-connection/v2"
            or not re.fullmatch(r"127\.0\.0\.1:[1-9][0-9]{0,4}", connection["endpoint"])
            or int(connection["endpoint"].split(":")[1]) > 65535
            or not re.fullmatch(r"[0-9a-f]{64}", connection["connection_token"])):
        raise ValueError("Invalid Reidom connection")
    return connection


def tool_result(value: dict, failed: bool) -> dict:
    return {
        "content": [{"type": "text", "text": json.dumps(value, ensure_ascii=False)}],
        "structuredContent": value,
        "isError": failed,
    }


def host_context(tool: str, token: str) -> dict:
    return {"reidom": {
        "connection_token": token,
        "import_source_only": tool == IMPORT_SOURCE,
        "review_only": tool == REVIEW,
        "audio_review_only": tool == AUDIO_REVIEW,
        "status_only": tool == STATUS, "create_only": tool == CREATE,
    }}


class ReidomMcp:
    additional_tools = ()
    version = "0.1.0"

    def __init__(self, connection_path: Path, grpc_api, pb):
        self.connection_path = connection_path
        self.grpc_api = grpc_api
        self.pb = pb
        self.initialized = False
        self.ready = False
        base = Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parents[4] / "contracts"))
        self.input_schema = json.loads((base / "project-edit.v1.json").read_text(encoding="utf-8"))

    def call(self, arguments: dict, *, tool: str) -> dict:
        # Restart can replace the endpoint and token without restarting the MCP client.
        try:
            connection = read_connection(self.connection_path)
        except (OSError, ValueError, KeyError, TypeError, RecursionError):
            return tool_result({"code":"host_unavailable", "message":"Reidom connection unavailable. Open Reidom."}, True)
        message = self.pb.ToolStreamMessage(
            call_id=str(uuid.uuid4()),
            execute_request=self.pb.ExecuteRequest(
                tool_name={SEPARATE:"DisbandSeparate",LOCAL_MODELS:"LocalModels"}.get(tool,"ProjectEdit"),
                args_json=json.dumps({("request_json" if tool in (SEPARATE,LOCAL_MODELS) else "edit_json"): json.dumps(arguments, ensure_ascii=False)}),
                host_context_json=json.dumps(host_context(tool, connection["connection_token"])),
            ),
        )
        with grpc.insecure_channel(connection["endpoint"], options=(("grpc.enable_retries", 0),)) as channel:
            timeout = {SEPARATE:300, IMPORT_SOURCE:315, AUDIO_REVIEW:315, TOOL_NAME:75, REVIEW:75}.get(tool,15)
            replies = self.grpc_api.AgentToolServiceStub(channel).Execute(iter([message]), timeout=timeout)
            try:
                for reply in replies:
                    if reply.HasField("ai_output"):
                        output = reply.ai_output
                        return tool_result(json.loads(output.result_json), output.error_code != ToolErrorCode.OK)
            except grpc.RpcError:
                pass
            finally:
                replies.cancel()
        message = ("Check Disband history before retrying. Do not repeat uploads blindly." if tool == SEPARATE else
                   "Open Reidom and verify the connection again." if tool == STATUS else
                   "No import receipt. Retry with the same unchanged source file." if tool == IMPORT_SOURCE else
                   "No receipt. Verify the library and reuse the same request_id if retrying.")
        return tool_result({"code":"host_unavailable", "message":message}, True)

    def handle(self, request: dict) -> dict | None:
        if not isinstance(request, dict) or request.get("jsonrpc") != "2.0" or not isinstance(request.get("method"), str):
            return error(None, -32600, "Invalid Request")
        method = request["method"]
        if "id" not in request:
            if method == "notifications/initialized" and self.initialized:
                self.ready = True
            return None
        id_ = request["id"]
        if type(id_) not in (int, str):
            return error(None, -32600, "Invalid Request ID")
        params = request.get("params", {})
        if not isinstance(params, dict):
            return error(id_, -32602, "Expected an object for params")
        if not isinstance(params, dict):
            return error(id_, -32602, "Expected an object for params")
        if method == "ping":
            result = {}
        elif method == "initialize" and not self.initialized:
            version = params.get("protocolVersion")
            if not isinstance(version, str):
                return error(id_, -32602, "Missing protocolVersion")
            self.initialized = True
            result = {"protocolVersion": version if version in VERSIONS else VERSIONS[0],
                      "serverInfo": {"name": "reidom", "version": self.version}, "capabilities": {"tools": {}}}
        elif not self.ready:
            return error(id_, -32002, "MCP is not ready")
        elif method == "tools/list":
            result = {"tools": [{
                "name": TOOL_NAME, "inputSchema": self.input_schema,
                "description": "Validate or commit an atomic edit to a project in the local Reidom library. Read the target's live or saved JSON and the editing guide using native file tools first.",
                "annotations": {"readOnlyHint": False, "destructiveHint": True, "idempotentHint": True, "openWorldHint": False},
            }, {
                "name": REVIEW,
                "description": "Read-only score review: cross-clip voices, sample coverage, playability and harmony. Up to three examples per issue per track. Playback conflicts differ from listen suggestions: audition before edits. No pedal, effects or audio analysis.",
                "inputSchema": {"type":"object","additionalProperties":False,"required":["project_id","expected_revision"],
                                "properties":{"project_id":{"type":"string","minLength":1,"maxLength":128},
                                              "expected_revision":{"type":"integer","minimum":0},
                                              "profiles":{"type":"object","description":"Optional read-only track ID to playing family overrides, e.g. for SFZ instruments.",
                                                  "additionalProperties":{"type":"string","enum":["drums","wind","solo_string","strings","bass","pitched"]}}}},
                "annotations":{"readOnlyHint":True,"openWorldHint":False},
            }, {
                "name": AUDIO_REVIEW,
                "description": "Read-only local audio analysis. Supply path alone for mix meters, or compare an isolated rendered melody to its aligned original solo reference, or a lead to aligned backing at actual mix levels. Heuristics only; no upload or edits. WAV/FLAC/AIFF/MP3, mono/stereo, up to ten minutes per file.",
                "inputSchema": {"type":"object","required":["path"],"additionalProperties":False,
                                "maxProperties":2,"properties":{k:{"type":"string","minLength":1,"maxLength":4096}
                                for k in ("path","reference","backing")}},
                "annotations":{"readOnlyHint":True,"openWorldHint":False},
            }, {
                "name": CREATE,
                "inputSchema": {
                    "type":"object", "additionalProperties":False, "required":["name", "request_id"],
                    "properties":{
                        "name":{"type":"string", "minLength":1, "maxLength":120, "description":"Name of the blank project."},
                        "request_id":{"type":"string", "pattern":"^[0-9a-f]{32}$",
                                      "description":"A new UUID as 32 lowercase hex characters without hyphens; reuse on retry."},
                        "tempo":{"type":"number", "minimum":20, "maximum":300, "default":120},
                    },
                },
                "description": "Create and save one blank 4/4 project in the local library without opening it or replacing the active project.",
                "annotations": {"readOnlyHint":False, "destructiveHint":False, "idempotentHint":True, "openWorldHint":False},
            }, {
                "name": IMPORT_SOURCE,
                "inputSchema": {"type":"object","required":["path"],"additionalProperties":False,
                                "properties":{"path":{"type":"string","minLength":1,"maxLength":4096}}},
                "description": "Import a user-requested local SF2, Vorbis SF3, basic SFZ, Decent Sampler preset/single-preset library, Bitwig multisample, PCM DLS/simple GIG, basic EXS24, WAV/FLAC/AIFF or .reidom-source.json by absolute host path. Sample maps require local relative samples. Returns bank ID and presets. No download or project edit.",
                "annotations": {"readOnlyHint":False, "destructiveHint":False, "idempotentHint":True, "openWorldHint":False},
            }, {
                "name": SEPARATE, "description":disband.HELP, "inputSchema":disband.SCHEMA,
                "annotations":{"readOnlyHint":False, "openWorldHint":True, "idempotentHint":False},
            }, {
                "name": LOCAL_MODELS,
                "description":"List, explicitly download or transcribe offline. Use game-medium for solo singing, basic-pitch for pitched instrument stems, oaf-drums for isolated drums (GM channel 10, estimated velocities). Language applies to GAME only. Poll status with the returned id as job_id. Returns draft MIDI and JSON paths without editing a project. bpm sets MIDI grid only.",
                "inputSchema":{"type":"object","additionalProperties":False,"required":["action"],"properties":{
                    "action":{"type":"string","enum":["list","download","transcribe","status"]},
                    "model":{"type":"string","description":"Model id from list"},
                    "path":{"type":"string","description":"Absolute local WAV, FLAC or MP3 path"},
                    "language":{"type":"string","enum":["zh","en","ja","yue"]},
                    "bpm":{"type":"number","minimum":20,"maximum":300},
                    "job_id":{"type":"string"}}},
                "annotations":{"readOnlyHint":False,"destructiveHint":False,"openWorldHint":True,"idempotentHint":False},
            }, {
                "name": STATUS,
                "inputSchema": {"type":"object", "properties":{}, "additionalProperties":False},
                "description": "Verify the local Reidom host is running and this MCP connection is usable, without editing a project.",
                "annotations": {"readOnlyHint":True, "openWorldHint":False},
            }]}
            result["tools"].extend(self.additional_tools)
        elif method == "tools/call":
            name, arguments = params.get("name"), params.get("arguments", {})
            if name == STATUS and arguments == {}:
                result = self.call({}, tool=name)
            elif isinstance(arguments, dict) and (name in (TOOL_NAME, REVIEW, AUDIO_REVIEW, CREATE, IMPORT_SOURCE, SEPARATE, LOCAL_MODELS)
                                                  or any(t["name"] == name for t in self.additional_tools)):
                result = self.call(arguments, tool=name)
            else:
                return error(id_, -32602, "Expected a Reidom tool name and valid arguments")
        else:
            return error(id_, -32601, "Method not found")
        return {"jsonrpc": "2.0", "id": id_, "result": result}


def error(id_, code: int, message: str) -> dict:
    return {"jsonrpc": "2.0", "id": id_, "error": {"code": code, "message": message}}


def run(connection_path: Path) -> None:
    pb, grpc_api = _load_proto_modules()
    serve_stdio(ReidomMcp(connection_path, grpc_api, pb))


def serve_stdio(server: ReidomMcp) -> None:
    while line := sys.stdin.buffer.readline(MAX_LINE + 1):
        if len(line) > MAX_LINE:
            sys.exit("MCP input exceeds size limit")
        try:
            request = json.loads(line)
            reply = server.handle(request)
        except (ValueError, RecursionError, UnicodeError):
            reply = error(None, -32700, "Invalid JSON")
        if reply is not None:
            sys.stdout.buffer.write(json.dumps(reply, ensure_ascii=False).encode("utf-8") + b"\n")
            sys.stdout.buffer.flush()
