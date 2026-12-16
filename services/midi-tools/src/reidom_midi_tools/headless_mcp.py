"""Direct execution of the shared tool handlers under the CLI-owned JUCE host."""
import json
import os
import subprocess
import tempfile
import uuid
from pathlib import Path
from types import SimpleNamespace

from corework_agent_tool import ToolErrorCode
from . import project_tools as tools
from .mcp_stdio import (LOCAL_MODELS, SEPARATE, STATUS, ReidomMcp, host_context,
                        serve_stdio, tool_result)
from .runtime_rpc import RuntimeHostClient, RuntimeHostError

FORMATS = {"reidom": ("", "reidom"), "midi": ("midi", "mid"), "wav": ("render", "wav")}
EXTRA = (
    {"name": "project_import", "description": "Import a local .reidom into the CLI library. Conflicting IDs create a copy; check index before retrying.",
     "inputSchema": {"type": "object", "additionalProperties": False, "required": ["path"],
                     "properties": {"path": {"type": "string", "maxLength": 4096}}},
     "annotations": {"destructiveHint": False, "idempotentHint": False, "openWorldHint": False}},
    {"name": "project_export", "description": "Export an exact saved revision to a new file under workspace/exports. Returns its absolute path.",
     "inputSchema": {"type": "object", "additionalProperties": False,
                     "required": ["project_id", "expected_revision", "format"],
                     "properties": {"project_id": {"type": "string", "minLength": 1, "maxLength": 128},
                                    "expected_revision": {"type": "integer", "minimum": 0},
                                    "format": {"type": "string", "enum": list(FORMATS)}}},
     "annotations": {"destructiveHint": False, "idempotentHint": False, "openWorldHint": False}},
    {"name": "list_sound_sources", "description": "List sound sources installed for this host.",
     "inputSchema": {"type": "object", "additionalProperties": False, "properties": {}},
     "annotations": {"readOnlyHint": True, "openWorldHint": False}},
)


class HeadlessMcp(ReidomMcp):
    additional_tools = EXTRA

    def __init__(self):
        super().__init__(None, None, None)
        self.version = os.environ["REIDOM_CLI_VERSION"]
        self.grant = os.environ["REIDOM_MCP_TOKEN"]
        self.engine = RuntimeHostClient(os.environ["REIDOM_ENGINE_ENDPOINT"],
                                        token=os.environ["REIDOM_ENGINE_TOKEN"])
        self.docs = Path(os.environ["REIDOM_DOCUMENT_DIR"])
        self.index = self.docs / "index.json"

    def call(self, arguments, *, tool):
        try:
            if any(t["name"] == tool for t in EXTRA):
                self.engine._request({"method": "agent.status", "_connection_token": self.grant})
                if tool == "project_import":
                    result = self.import_file(arguments)
                elif tool == "project_export":
                    result = self.export_file(arguments)
                elif not arguments:
                    result = self.engine._request({"method": "sources.list"})
                else:
                    raise ValueError()
                return tool_result(result, False)
            ctx = SimpleNamespace(host_context=host_context(tool, self.grant))
            handler = {LOCAL_MODELS: tools.local_models, SEPARATE: tools.disband_separate}.get(tool, tools.project_edit)
            output = handler(ctx, json.dumps(arguments, ensure_ascii=False))
            failed = output.error_code != ToolErrorCode.OK
            if tool == STATUS and not failed:
                output.result.update(host="cli", workspace=str(self.docs.parent),
                                     library_index=str(self.index), editing_guide=str(self.docs / "editing-guide.json"),
                                     project_schema=str(self.docs / "schema.json"))
            return tool_result(output.result, failed)
        except RuntimeHostError as e:
            return tool_result({"code": e.code, "message": str(e)}, True)
        except subprocess.TimeoutExpired:
            return tool_result({"code": "export_timeout", "message": "Export exceeded 10 minutes."}, True)
        except (OSError, ValueError, TypeError, KeyError, RecursionError) as e:
            return tool_result({"code": "invalid_request", "message": str(e) or "Check arguments or project file."}, True)

    def import_file(self, args):
        path = Path(tools.local_source_path(args, (".reidom",)))
        with path.open("rb") as f:
            data = f.read(16 * 1024 * 1024 + 1)
        if len(data) > 16 * 1024 * 1024:
            raise ValueError("Import exceeds 16 MiB")
        doc = json.loads(data)
        if not isinstance(doc, dict) or doc.get("schema") != "reidom-project-file/v1" or not isinstance(doc.get("project"), dict):
            raise ValueError("Expected reidom-project-file/v1")
        return self.engine._request({"method": "document.library", "action": "import", "project": doc["project"]}, timeout=60)

    def export_file(self, args):
        pid, revision, fmt = args["project_id"], args["expected_revision"], args["format"]
        if (len(args) != 3 or not isinstance(pid, str) or not 0 < len(pid.encode()) <= 128
                or type(revision) is not int or revision < 0 or fmt not in FORMATS):
            raise ValueError("Expected project_id, expected_revision and format")
        items = json.loads(self.index.read_bytes())["projects"]
        item = next((p for p in items if p["id"] == pid), None)
        if not item:
            raise RuntimeHostError("Unknown CLI project", "project_not_found")
        path = Path(item["archive_path"])
        if (path.parent != Path(os.environ["REIDOM_LIBRARY_DIR"]) or path.stem != pid.encode().hex()
                or path.suffix not in (".json", ".bak") or path.is_symlink()):
            raise ValueError("Invalid project archive")
        doc = json.loads(path.read_bytes())["document"]
        if doc["project"]["project_id"] != pid or doc["project"]["revision"] != revision:
            raise RuntimeHostError("Re-read the project before exporting", "revision_conflict")
        command, ext = FORMATS[fmt]
        folder = self.docs.parent / "exports"
        dest = folder / f"{uuid.uuid4().hex}.{ext}"
        with tempfile.TemporaryDirectory(dir=folder) as tmp:
            snapshot = Path(tmp) / "snapshot.reidom"
            snapshot.write_text(json.dumps(doc, ensure_ascii=False), encoding="utf-8")
            if command:
                # Render the checked snapshot in an isolated file session, never the live library.
                env = {k: v for k, v in os.environ.items() if not k.startswith("REIDOM_")
                       or k in ("REIDOM_ENGINE_PATH", "REIDOM_SOUND_PACK_DIR", "REIDOM_SOUND_PACK_LOCATION")}
                proc = subprocess.run([os.environ["REIDOM_CLI_EXE"], command, str(snapshot), str(dest)],
                                      stdin=subprocess.DEVNULL, capture_output=True, env=env, timeout=600)
                if proc.returncode:
                    raise RuntimeHostError(proc.stderr.decode(errors="replace")[:512], "export_failed")
            else:
                os.link(snapshot, dest)
        return {"project_id": pid, "revision": revision, "format": fmt, "path": str(dest)}


def run():
    serve_stdio(HeadlessMcp())
