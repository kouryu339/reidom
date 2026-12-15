"""Test the staged Orbit release and the actual packaged sidecar with a scratch JUCE project."""
from __future__ import annotations

import importlib
import json
import os
import queue
import secrets
import socket
import subprocess
import sys
import tempfile
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import grpc
from grpc_tools import protoc


ROOT = Path(__file__).resolve().parents[1]
PIN = json.loads((ROOT / "config/orbit-runtime.lock.json").read_text(encoding="utf-8"))
ENGINE_TOKEN, ORBIT_TOKEN, CONNECTION_TOKEN = (secrets.token_hex(32) for _ in range(3))


def port() -> int:
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        return int(listener.getsockname()[1])


def wire_request(port_number: int, **request) -> dict:
    with socket.create_connection(("127.0.0.1", port_number), timeout=10) as conn:
        conn.sendall(json.dumps(request).encode() + b"\n")
        conn.shutdown(socket.SHUT_WR)
        response = json.load(conn.makefile("rb"))
    return response


def engine_request(port_number: int, **request) -> dict:
    response = wire_request(port_number, _token=ENGINE_TOKEN, **request)
    assert response["ok"], response
    return response["result"]


def wait_engine(process: subprocess.Popen, engine_port: int) -> None:
    until = time.monotonic() + 10
    while process.poll() is None and time.monotonic() < until:
        try:
            if engine_request(engine_port, method="engine.health"):
                return
        except OSError:
            time.sleep(.05)
    raise RuntimeError("Scratch engine did not start")


def rename_edit(document: dict, rename: str) -> dict:
    return {
        "project_id": document["project_id"],
        "expected_revision": document["revision"],
        "edit_epoch": document["edit_epoch"],
        "request_id": str(uuid.uuid4()),
        "reason": "isolated compatibility smoke",
        "changes": [{"op": "merge", "target": "song", "fields": {"name": rename}}],
    }


def tool_request(client, pb, edit: dict, context: dict) -> tuple[int, dict]:
    request = pb.ToolStreamMessage(
        call_id=edit["request_id"],
        execute_request=pb.ExecuteRequest(
            tool_name="ProjectEdit",
            args_json=json.dumps({"edit_json": json.dumps(edit)}),
            host_context_json=json.dumps({"reidom": context}),
        ),
    )
    reply = next((item.ai_output for item in client.Execute(iter([request]), timeout=15)
                  if item.HasField("ai_output")), None)
    assert reply is not None, "No tool reply"
    return reply.error_code, json.loads(reply.result_json)


class Stdio:
    def __init__(self, process):
        self.process, self.answers, self.id = process, queue.Queue(), 0
        def read():
            for line in self.process.stdout:
                self.answers.put(json.loads(line))
            self.answers.put(None)
        threading.Thread(target=read, daemon=True).start()

    def send(self, method: str, params: dict | None = None, notification=False) -> dict | None:
        message = {"jsonrpc": "2.0", "method": method, "params": params or {}}
        if not notification:
            self.id += 1
            message["id"] = self.id
        self.process.stdin.write(json.dumps(message).encode() + b"\n")
        self.process.stdin.flush()
        if notification:
            return None
        answer = self.answers.get(timeout=25)
        assert answer and answer["id"] == self.id, answer
        assert "error" not in answer, answer
        return answer["result"]

    def edit(self, edit: dict, code: str | None = None) -> dict:
        return self.call("project_edit", edit, code)

    def create(self, creation: dict, code: str | None = None) -> dict:
        return self.call("project_create", creation, code)

    def call(self, name: str, arguments: dict, code: str | None = None) -> dict:
        result = self.send("tools/call", {"name": name, "arguments": arguments})
        assert result["isError"] == (code is not None), result
        payload = result["structuredContent"]
        if code is not None:
            assert payload["code"] == code, payload
        return payload

    def status(self, code: str | None = None) -> dict:
        result = self.send("tools/call", {"name": "reidom_status"})
        assert result["isError"] == (code is not None), result
        payload = result["structuredContent"]
        assert (payload["code"] == code if code else payload["connected"]), payload
        return payload


def write_connection(path: Path, tool_port: int, token: str) -> None:
    path.write_text(json.dumps({"schema": "reidom-agent-connection/v2",
        "endpoint": f"127.0.0.1:{tool_port}", "connection_token": token}), encoding="utf-8")


def set_playing(engine_port: int, playing: bool) -> None:
    doc = engine_request(engine_port, method="document.get")
    request_id = str(uuid.uuid4())
    engine_request(engine_port, method="command.apply", command={
        "schema":"reidom-command/v2", "command_id":request_id, "idempotency_key":request_id,
        "project_id":doc["project_id"], "base_revision":doc["revision"], "source":"user",
        "type":"transport.set_state", "payload":{"playing":playing},
    })


def verify_create(mcp: Stdio, engine_port: int, scratch: Path) -> dict:
    request = {"name": "Blank from MCP", "request_id": uuid.uuid4().hex}
    mcp.create({**request, "tempo": 400}, "invalid_create")
    mcp.create({**request, "name": " "}, "invalid_create")
    mcp.create({**request, "project_id": "other"}, "invalid_create")
    mcp.edit(request, "invalid_edit")
    engine_request(engine_port, method="edit.mode", source="user", mode="manual")
    mcp.create(request, "manual_edit_active")
    engine_request(engine_port, method="edit.mode", source="user", mode="ai")
    set_playing(engine_port, True)
    before = engine_request(engine_port, method="document.get")
    log_before = engine_request(engine_port, method="history.get")
    clock = engine_request(engine_port, method="audio.telemetry")
    result = mcp.create(request)
    changed = engine_request(engine_port, method="audio.telemetry")
    assert changed["library_generation"] == clock["library_generation"] + 1
    assert (changed["project_id"], changed["revision"]) == (clock["project_id"], clock["revision"])
    assert result["created"] and result["index_updated"]
    assert result["revision"] == 0 and result["edit_epoch"] == 0
    repeated = mcp.create({**request, "name":"Do not overwrite the original"})
    assert not repeated["created"] and repeated["project_id"] == result["project_id"]
    assert repeated["name"] == request["name"]
    index = json.loads((scratch / "projects/index.json").read_text(encoding="utf-8"))["projects"]
    matches = [item for item in index if item["id"] == result["project_id"]]
    assert len(matches) == 1
    archive = json.loads(Path(matches[0]["archive_path"]).read_text(encoding="utf-8"))
    project = archive["document"]["project"]
    assert project["name"] == request["name"] and project["revision"] == 0
    assert project["tracks"] == [] and project["clips"] == []
    assert project["tempo_map"][0]["bpm"] == 120
    assert project["time_signatures"][0] == {"start_beats":0, "numerator":4, "denominator":4}
    assert archive["external_edits"][-1]["type"] == "project.create"
    assert engine_request(engine_port, method="document.get") == before
    assert engine_request(engine_port, method="history.get") == log_before
    assert engine_request(engine_port, method="transport.state")["transport"]["playing"]
    set_playing(engine_port, False)
    return request


def verify_tempo_map(mcp: Stdio, scratch: Path) -> None:
    created = mcp.create({"name": "Tempo map regression", "request_id": uuid.uuid4().hex})
    entries = json.loads((scratch / "projects/index.json").read_text(encoding="utf-8"))["projects"]
    path = Path(next(item["archive_path"] for item in entries if item["id"] == created["project_id"]))

    def apply(fields, revision, *, reject=False):
        request = {"project_id": created["project_id"], "expected_revision": revision, "edit_epoch": 0,
                   "reason": "Tempo map regression", "request_id": uuid.uuid4().hex,
                   "changes": [{"op": "merge", "target": "song", "fields": fields}]}
        before = path.read_bytes()
        preview = mcp.edit({**request, "mode": "validate"}, "document_rejected" if reject else None)
        assert path.read_bytes() == before
        if reject:
            mcp.edit(request, "document_rejected")
            assert path.read_bytes() == before
            return
        assert preview["validated"] and not preview["applied"] and preview["revision"] == revision
        receipt = mcp.edit(request)
        assert receipt["applied"] and receipt["revision"] == revision + 1
        project = json.loads(path.read_bytes())["document"]["project"]
        assert project["revision"] == receipt["revision"]
        return project

    timing = [{"start_beats": 0, "bpm": 80}, {"start_beats": 32, "bpm": 160}]
    first = apply({"tempo_map": timing, "master": {"volume": 0.75}}, 0)
    assert first["tempo_map"] == timing and first["transport"]["tempo"] == 80
    apply({"tempo_map": list(reversed(timing))}, 1, reject=True)
    apply({"master": []}, 1, reject=True)
    second = apply({"tempo_map": timing[:1], "master": {"mute": True}}, 1)
    assert second["tempo_map"] == timing[:1]
    assert second["master"] == {"volume": 0.75, "mute": True}


def verify_library(mcp: Stdio, engine_port: int, scratch: Path) -> tuple[dict, dict]:
    live = engine_request(engine_port, method="document.get")
    engine_request(engine_port, method="document.library", action="save")
    engine_request(engine_port, method="project.new", name="Saved B")
    saved = engine_request(engine_port, method="document.get")
    engine_request(engine_port, method="document.library", action="save")
    engine_request(engine_port, method="document.library", action="open", id=live["project_id"])
    index = scratch / "projects" / "index.json"
    indexed = next(item for item in json.loads(index.read_text(encoding="utf-8"))["projects"]
                   if item["id"] == saved["project_id"])
    archive = Path(indexed["archive_path"])
    before = json.loads(archive.read_text(encoding="utf-8"))["document"]["project"]
    request = rename_edit({**saved, "edit_epoch":indexed["edit_epoch"]}, "B from MCP")
    mcp.edit(rename_edit(saved, "stale live epoch"), "revision_conflict")
    engine_request(engine_port, method="edit.mode", source="user", mode="manual")
    mcp.edit(request, "manual_edit_active")
    engine_request(engine_port, method="edit.mode", source="user", mode="ai")
    set_playing(engine_port, True)
    active_before = engine_request(engine_port, method="document.get")
    log_before = engine_request(engine_port, method="history.get")
    assert mcp.edit({**request, "mode":"validate"})["validated"]
    assert json.loads(archive.read_text(encoding="utf-8"))["document"]["project"] == before
    result = mcp.edit(request)
    assert result["target"] == "library" and result["index_updated"], result
    entry = json.loads(archive.read_text(encoding="utf-8"))
    assert entry["document"]["project"]["name"] == "B from MCP"
    assert entry["external_edits"][-1]["command_id"] == request["request_id"]
    mcp.edit(request, "duplicate_request")
    mcp.edit(rename_edit({**saved, "edit_epoch":0}, "conflict"), "revision_conflict")
    assert engine_request(engine_port, method="document.get") == active_before
    assert engine_request(engine_port, method="history.get") == log_before
    assert engine_request(engine_port, method="transport.state")["transport"]["playing"]
    set_playing(engine_port, False)
    opened = engine_request(engine_port, method="document.library", action="open", id=saved["project_id"])
    assert opened["ui_snapshot"]["project"]["name"] == "B from MCP"
    assert opened["ui_snapshot"]["history"]["undo_available"]
    engine_request(engine_port, method="edit.mode", source="user", mode="manual")
    engine_request(engine_port, method="history.undo")
    assert engine_request(engine_port, method="document.get")["song"]["name"] == "Saved B"
    engine_request(engine_port, method="edit.mode", source="user", mode="ai")
    return before, request


class OrbitProvider(BaseHTTPRequestHandler):
    """A local deterministic provider exercises the real Orbit tool invocation."""

    def log_message(self, *_args):
        pass

    def do_POST(self):
        body = self.rfile.read(int(self.headers["Content-Length"]))
        if ORBIT_TOKEN.encode() in body:
            self.server.failure = "Orbit secret reached provider context"
            self.send_error(400)
            return
        request = json.loads(body)
        is_followup = any(message.get("role") == "tool" for message in request["messages"])
        if is_followup:
            response = {"role": "assistant", "content": "Fixture complete."}
        else:
            name = next((item["function"]["name"] for item in request.get("tools", [])
                         if item.get("function", {}).get("name", "").endswith("ProjectEdit")), None)
            if not name:
                self.server.failure = "Provider did not receive the ProjectEdit tool definition"
                self.send_error(400)
                return
            response = {"role": "assistant", "tool_calls": [{
                "id": "call_reidom_smoke", "type": "function",
                "function": {"name": name, "arguments": json.dumps({"edit_json": json.dumps(self.server.edit)})},
            }]}
        finish = "stop" if is_followup else "tool_calls"
        common = {"id": "chatcmpl-reidom-smoke", "created": int(time.time()), "model": request["model"]}
        if request.get("stream"):
            for index, call in enumerate(response.get("tool_calls", [])):
                call["index"] = index
            chunk = {**common, "object": "chat.completion.chunk",
                     "choices": [{"index":0, "delta":response, "finish_reason":None}]}
            tail = {**common, "object": "chat.completion.chunk",
                    "choices": [{"index":0, "delta":{}, "finish_reason":finish}]}
            payload = "".join(f"data: {json.dumps(item)}\n\n" for item in (chunk, tail)) + "data: [DONE]\n\n"
            content_type = "text/event-stream"
        else:
            payload = json.dumps({**common, "object":"chat.completion",
                "choices":[{"index":0, "message":response, "finish_reason":finish}],
                "usage":{"prompt_tokens":1, "completion_tokens":1, "total_tokens":2}})
            content_type = "application/json"
        data = payload.encode()
        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


def verify_orbit_call(runtime, provider, engine_port):
    document = engine_request(engine_port, method="document.get")
    provider.edit = rename_edit(document, "Real Orbit RPC fixture")
    conversation = runtime.spawn_conversation(cluster_id="reidom-music", tool_host_context={
        "reidom": {"orbit_token": ORBIT_TOKEN, "project_id":document["project_id"]},
    })
    id_ = conversation["conversation_id"]
    checkpoint = runtime.export_conversation_snapshot(id_)
    assert ORBIT_TOKEN not in json.dumps(checkpoint), "Orbit credential leaked into exported conversation"
    runtime.send_message(id_, "Update the test song via ProjectEdit")
    until = time.monotonic() + 18
    while time.monotonic() < until:
        assert not provider.failure, provider.failure
        live = engine_request(engine_port, method="document.get")
        if live["song"]["name"] == "Real Orbit RPC fixture":
            assert live["revision"] == document["revision"] + 1
            return
        runtime.next_event(150)
    raise AssertionError("Real Orbit tool invocation did not commit the test edit")


def main() -> None:
    release = ROOT / "build/orbit-release" / PIN["release_tag"]
    sdk = release / f"orbit-runtime-sdk-{PIN['release_tag']}" / "sdk/python"
    proto = release / f"orbit-runtime-{PIN['release_commit']}" / "corework/proto/corework_agent_tool_v1.proto"
    sys.path.insert(0, str(sdk))
    from corework_runtime import RuntimeHostBuilder

    engine = ROOT / "build/engine-ninja/reidom-engine_artefacts/Release/reidom-engine.exe"
    tools = ROOT / "apps/studio-web/src-tauri/binaries/reidom-midi-tools-x86_64-pc-windows-msvc.exe"
    dll = ROOT / "bin/agent_runtime.dll"
    engine_port, tools_port = port(), port()
    assert engine_port != tools_port, "Temporary ports collided; retry"
    with tempfile.TemporaryDirectory(prefix="reidom-orbit-smoke-") as folder, ExitStack() as cleanup:
        scratch = Path(folder)
        proto_result = protoc.main(["grpc_tools.protoc", f"-I{proto.parent}", f"--python_out={scratch}",
                                    f"--grpc_python_out={scratch}", str(proto)])
        assert proto_result == 0, "Tool proto generation failed"
        sys.path.insert(0, folder)
        pb = importlib.import_module("corework_agent_tool_v1_pb2")
        stubs = importlib.import_module("corework_agent_tool_v1_pb2_grpc")
        base_env = {**os.environ, "REIDOM_DOCUMENT_DIR": str(scratch / "projects"),
                    "REIDOM_LIBRARY_DIR": str(scratch / "library"), "REIDOM_MCP_TOKEN": CONNECTION_TOKEN,
                    "REIDOM_SOUND_PACK_DIR": str(scratch / "sounds"), "REIDOM_SOUND_PACK_LOCATION":"",
                    "REIDOM_ENGINE_ENDPOINT": f"127.0.0.1:{engine_port}",
                    "REIDOM_ENGINE_TOKEN": ENGINE_TOKEN, "REIDOM_ORBIT_TOKEN": ORBIT_TOKEN,
                    "REIDOM_MIDI_TOOL_HOST": "127.0.0.1", "REIDOM_MIDI_TOOL_PORT": str(tools_port),
                    "REIDOM_PARENT_PID": str(os.getpid())}
        # The test deliberately does not read any user LLM or project configuration.
        for key in ("LLM_API_KEY", "LLM_BASE_URL", "LLM_MODEL_ID", "COREWORK_AGENT_TOOL_PROTO"):
            base_env.pop(key, None)
        engine_process = subprocess.Popen([engine, "--port", str(engine_port), "--parent-pid", str(os.getpid())],
                                          env=base_env, stdout=subprocess.DEVNULL,
                                          creationflags=subprocess.CREATE_NO_WINDOW)
        cleanup.callback(stop, engine_process)
        wait_engine(engine_process, engine_port)
        tool_process = subprocess.Popen([tools], env=base_env, creationflags=subprocess.CREATE_NO_WINDOW)
        cleanup.callback(stop, tool_process)
        channel = cleanup.enter_context(grpc.insecure_channel(f"127.0.0.1:{tools_port}"))
        grpc.channel_ready_future(channel).result(timeout=15)
        client = stubs.AgentToolServiceStub(channel)
        catalog = client.ListTools(pb.ListToolsRequest(runtime_version=PIN["runtime_version"],
                                                        accepted_schema=["corework-agent-tool/v1"]), timeout=8)
        assert {"ProjectEdit", "DisbandSeparate", "LocalModels"} == {tool.name for tool in catalog.tools}
        resources = json.loads((ROOT / "config/resources.json").read_text(encoding="utf-8"))
        resources["skills"]["root_dir"] = str(ROOT / "skills")
        resources["data"]["data_dir"] = str(scratch / "runtime")
        resources["data"]["logs_dir"] = str(scratch / "runtime/logs")
        resources["rpc_endpoints"][0]["endpoint"] = f"127.0.0.1:{tools_port}"
        cluster = json.loads((ROOT / "config/agent-cluster.json").read_text(encoding="utf-8"))
        create = {"schema": "agent-runtime-create-options/v1", "language": "zh-CN",
                  "restore_policy": "strict", "data_dir": str(scratch / "runtime")}
        providers = json.loads((ROOT / "config/llm-providers.example.json").read_text(encoding="utf-8"))
        provider = cleanup.enter_context(ThreadingHTTPServer(("127.0.0.1", 0), OrbitProvider))
        provider.failure = None
        threading.Thread(target=provider.serve_forever, daemon=True).start()
        cleanup.callback(provider.shutdown)
        providers["providers"][0].update(api_key="fixture", base_url=f"http://127.0.0.1:{provider.server_port}/v1")
        providers["providers"][0]["enabled_models"][0]["model_id"] = "smoke-only"
        with RuntimeHostBuilder(dll).create_options(create).resources_json(resources).llm_json(providers).agent_cluster_json(cluster).start() as runtime:
            assert PIN["runtime_version"] == runtime.runtime.version.lstrip("v")
            assert "ProjectEdit" in json.dumps(runtime.tool_definitions())
            before = engine_request(engine_port, method="document.get")
            assert wire_request(engine_port, method="edit.mode", mode="ai")["error"]["code"] == "unauthorized"
            orbit = {"orbit_token": ORBIT_TOKEN, "project_id": before["project_id"]}
            edit = rename_edit(before, "Orbit 0.5.5 smoke")
            assert tool_request(client, pb, edit, {"engine_endpoint": "127.0.0.1:1"})[1]["code"] == "unauthorized"
            assert tool_request(client, pb, edit, {**orbit, "project_id": "other"})[1]["code"] == "project_scope"
            code, preview = tool_request(client, pb, {**edit, "mode": "validate"}, orbit)
            assert code == 1 and preview["validated"] and not preview["applied"]
            assert engine_request(engine_port, method="document.get") == before
            code, committed = tool_request(client, pb, edit, orbit)
            assert code == 1 and committed["revision"] == before["revision"] + 1, (code, committed)
            after = engine_request(engine_port, method="document.get")
            assert after["song"]["name"] == "Orbit 0.5.5 smoke"
            assert tool_request(client, pb, {**edit, "expected_revision": after["revision"]}, orbit)[1]["code"] == "duplicate_request"
            connection_path = scratch / "connection.json"
            write_connection(connection_path, tools_port, CONNECTION_TOKEN)
            view = scratch / "projects" / "current.json"
            assert json.loads(view.read_text(encoding="utf-8")) == after
            # The client gets no Orbit or engine credential.
            mcp_process = subprocess.Popen([tools, "--mcp", "--connection", connection_path],
                stdin=subprocess.PIPE, stdout=subprocess.PIPE, creationflags=subprocess.CREATE_NO_WINDOW)
            cleanup.callback(stop, mcp_process)
            mcp = Stdio(mcp_process)
            assert mcp.send("initialize", {"protocolVersion": "2025-11-25"})["protocolVersion"] == "2025-11-25"
            mcp.send("notifications/initialized", notification=True)
            assert {tool["name"] for tool in mcp.send("tools/list")["tools"]} == {
                "project_create", "project_edit", "reidom_status", "import_sound_source", "disband_separate", "local_models"}
            mcp.call("disband_separate", {"action":"estimate","path":"../invalid.mp3"}, "invalid_source_path")
            assert mcp.status()["scope"] == "library"
            source = {"path": str(ROOT / "engine/assets/starter/band.sf2")}
            for invalid in [{"path":"../bad.sf2"}, {"path":"https://invalid.test/bank.sf2"}, {**source,"project_id":"bad"}]:
                mcp.call("import_sound_source", invalid, "invalid_source_path")
            receipt = mcp.call("import_sound_source", source)
            assert receipt["count"] == len(receipt["presets"]) == 3 and receipt["family"] == "custom"
            assert mcp.call("import_sound_source", source) == receipt
            assert len(list((scratch / "sounds").glob("*.sf2"))) == 1
            assert engine_request(engine_port, method="document.get") == after
            external = rename_edit(after, "MCP 共用编辑")
            mcp.edit({**external, "project_id": "../other"}, "project_not_found")
            mcp.edit({**external, "_connection_token": CONNECTION_TOKEN}, "invalid_edit")
            clock = engine_request(engine_port, method="audio.telemetry")
            assert mcp.edit({**external, "mode": "validate"})["validated"]
            broken = {**external, "changes": [*external["changes"], {"op": "merge", "target": "song", "fields": {"vst3_path": "external"}}]}
            mcp.edit(broken, "document_rejected")
            assert engine_request(engine_port, method="document.get") == after
            assert engine_request(engine_port, method="audio.telemetry")["library_generation"] == clock["library_generation"]
            assert mcp.edit(external)["revision"] == after["revision"] + 1
            changed = engine_request(engine_port, method="audio.telemetry")
            assert changed["revision"] == after["revision"] + 1 and changed["edit_epoch"] == after["edit_epoch"]
            assert changed["library_generation"] == clock["library_generation"] + 1
            assert json.loads(view.read_text(encoding="utf-8"))["song"]["name"] == "MCP 共用编辑"
            assert tool_request(client, pb, rename_edit(after, "Stale Orbit"), orbit)[1]["code"] == "revision_conflict"
            history = engine_request(engine_port, method="history.get")["entries"]
            assert [item["source"] for item in history if item["type"] == "document.edit"] == ["ai", "mcp"]
            engine_request(engine_port, method="edit.mode", source="user", mode="manual")
            manual = engine_request(engine_port, method="document.get")
            code, _ = tool_request(client, pb, rename_edit(manual, "must not write"), orbit)
            mcp.edit(rename_edit(manual, "must not write either"), "manual_edit_active")
            assert code != 1 and engine_request(engine_port, method="document.get") == manual
            engine_request(engine_port, method="history.undo")
            undone = engine_request(engine_port, method="document.get")
            assert undone["song"]["name"] == after["song"]["name"]
            engine_request(engine_port, method="edit.mode", source="user", mode="ai")
            current = engine_request(engine_port, method="document.get")
            with ThreadPoolExecutor(max_workers=1) as parallel:
                other = parallel.submit(tool_request, client, pb, rename_edit(current, "Orbit race"), orbit)
                reply = mcp.send("tools/call", {"name": "project_edit", "arguments": rename_edit(current, "MCP race")})
                orbit_code, orbit_result = other.result()
            assert (orbit_code == 1) == reply["isError"], (orbit_result, reply)
            rejected = reply["structuredContent"] if reply["isError"] else orbit_result
            assert rejected["code"] == "revision_conflict"
            assert engine_request(engine_port, method="document.get")["revision"] == current["revision"] + 1
            write_connection(connection_path, tools_port, secrets.token_hex(32))
            mcp.status("connection_inactive")
            mcp.call("import_sound_source", source, "connection_inactive")
            mcp.create({"name":"Unauthorized", "request_id":uuid.uuid4().hex}, "connection_inactive")
            write_connection(connection_path, tools_port, CONNECTION_TOKEN)
            assert mcp.status()["connected"]
            creation = verify_create(mcp, engine_port, scratch)
            verify_tempo_map(mcp, scratch)
            before_saved, background = verify_library(mcp, engine_port, scratch)
            verify_orbit_call(runtime, provider, engine_port)
        engine_request(engine_port, method="engine.shutdown")
        engine_process.wait(timeout=10)
        mcp.status("engine_unavailable")
        # Existing archives still discover the last good backup when a primary is damaged.
        old_name = "backup-fixture"
        old_key = old_name.encode().hex()
        backup = scratch / "library" / f"{old_key}.bak"
        backup.with_suffix(".json").write_text("truncated", encoding="utf-8")
        backup.write_text(json.dumps({"id":old_name, "name":old_name, "updated_at":1,
            "track_count":0, "document":{"project":{**before_saved, "project_id":old_name}}}), encoding="utf-8")
        restarted_port, restarted_tools = port(), port()
        new_token = secrets.token_hex(32)
        restarted_env = {**base_env, "REIDOM_MCP_TOKEN": new_token,
                         "REIDOM_ENGINE_ENDPOINT":f"127.0.0.1:{restarted_port}",
                         "REIDOM_MIDI_TOOL_PORT":str(restarted_tools)}
        restarted = subprocess.Popen([engine, "--port", str(restarted_port)], env=restarted_env,
                                     stdout=subprocess.DEVNULL, creationflags=subprocess.CREATE_NO_WINDOW)
        cleanup.callback(stop, restarted)
        wait_engine(restarted, restarted_port)
        restarted_service = subprocess.Popen([tools], env=restarted_env, creationflags=subprocess.CREATE_NO_WINDOW)
        cleanup.callback(stop, restarted_service)
        with grpc.insecure_channel(f"127.0.0.1:{restarted_tools}") as channel:
            grpc.channel_ready_future(channel).result(timeout=15)
        write_connection(connection_path, restarted_tools, new_token)
        assert mcp.status()["connected"], "The same MCP process must reconnect"
        assert not mcp.create(creation)["created"], "Creation must be idempotent after restart"
        indexed = json.loads((scratch / "projects/index.json").read_text(encoding="utf-8"))["projects"]
        assert Path(next(item["archive_path"] for item in indexed if item["id"] == old_name)) == backup
        recovered = engine_request(restarted_port, method="document.library", action="recover", project=before_saved)
        recovered_project = recovered["ui_snapshot"]["project"]
        assert recovered_project["name"] == "B from MCP"
        assert recovered_project["revision"] == background["expected_revision"] + 1
        assert recovered_project["editing"]["edit_epoch"] != 0
        mcp.edit(background, "duplicate_request")
        print(f"PASS: Orbit {PIN['runtime_version']}; MCP creation and retry, live and background edits, playback isolation, undo, conflict, recovery and reconnection")


def stop(process: subprocess.Popen) -> None:
    if process.stdin:
        process.stdin.close()
        try:
            process.wait(timeout=3)
        except subprocess.TimeoutExpired:
            pass
    if process.poll() is None:
        process.terminate()
    process.wait(timeout=5)


if __name__ == "__main__":
    main()
