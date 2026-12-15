"""Disband provider for Reidom. No project mutation or client-supplied URLs."""
import hashlib
import json
import math
import os
import re
import subprocess
import tempfile
from pathlib import Path
from urllib import error, parse, request

BASE = "https://api.disband.io/v1/"
DEFAULT = ["vocals", "instrumental.drums", "instrumental.bass", "instrumental.piano",
           "instrumental.guitar", "instrumental.other"]
AUDIO = (".mp3", ".wav", ".flac", ".m4a", ".ogg", ".opus")
ACTIONS = ["catalog", "estimate", "submit", "status", "download"]
SCHEMA = {"type": "object", "additionalProperties": False, "required": ["action"],
          "properties": {"action": {"type": "string", "enum": ACTIONS},
                         "path": {"type": "string", "description": "Absolute local audio file for estimate/submit"},
                         "stems": {"type": "array", "items": {"type": "string"}, "uniqueItems": True,
                                   "description": "IDs from catalog; defaults to six tracks"},
                         "quote": {"type": "string", "description": "Only after user approves upload and estimated credits"},
                         "id": {"type": "string", "description": "Separation ID for status/download"}}}
HELP = ("Reidom Disband cloud stem separation. catalog; estimate(path, optional stems) sends only duration and "
        "stem IDs; submit(same arguments, quote) uploads audio and spends credits ONLY after user approval; "
        "status(id); download(id) saves FLAC stems and timing metadata locally. Never send API keys in arguments.")


class DisbandError(Exception):
    pass


class NoRedirect(request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def open_url(req):
    req.add_header("User-Agent", "Reidom/0.1")
    try:
        return request.build_opener(NoRedirect()).open(req, timeout=45)
    except error.HTTPError as exc:
        raise DisbandError(f"Disband HTTP {exc.code}: check key, credits, input or expiration") from None
    except OSError:
        raise DisbandError("Disband network failure; check task history before retrying an upload") from None


def credential(target="Reidom/Disband"):
    if os.name != "nt":
        return None
    import ctypes as c
    from ctypes import wintypes as w

    class Credential(c.Structure):
        _fields_ = [("flags", w.DWORD), ("type", w.DWORD), ("target", w.LPWSTR),
                    ("comment", w.LPWSTR), ("written", w.FILETIME),
                    ("size", w.DWORD), ("blob", c.c_void_p)]

    api32 = c.WinDLL("advapi32", use_last_error=True)
    entry = c.POINTER(Credential)()
    api32.CredReadW.argtypes = [w.LPCWSTR, w.DWORD, w.DWORD, c.POINTER(c.POINTER(Credential))]
    api32.CredFree.argtypes = [c.c_void_p]
    api32.CredFree.restype = None
    if not api32.CredReadW(target, 1, 0, c.byref(entry)):
        if c.get_last_error() == 1168:
            return None
        raise DisbandError("Windows Credential Manager unavailable")
    try:
        return c.string_at(entry.contents.blob, entry.contents.size).decode("ascii")
    finally:
        api32.CredFree(entry)


def key():
    value = credential()
    if not value:
        raise DisbandError("Configure the key in Reidom Settings > Stem separation. Never send keys in chat.")
    return value


def api(route, params=None, data=None):
    headers = {}
    if route not in ("catalog", "estimate"):
        headers["Authorization"] = "Bearer " + key()
    if data is not None:
        headers["Content-Type"] = "application/octet-stream"
        headers["Content-Length"] = str(len(data))
    url = BASE + route + ("?" + parse.urlencode(params, doseq=True) if params else "")
    with open_url(request.Request(url, data=data, headers=headers)) as response:
        return json.loads(response.read(2_000_000))


def probe(path):
    raw = subprocess.run(["ffprobe", "-v", "error", "-protocol_whitelist", "file",
                          "-format_whitelist", "mp3,wav,flac,mov,ogg", "-select_streams", "a:0",
                          "-show_entries", "stream=channels:format=duration", "-of", "json", str(path)],
                         stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=15,
                         creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0), check=True)
    info = json.loads(raw.stdout)
    duration = float(info["format"]["duration"])
    if info["streams"][0]["channels"] not in (1, 2) or not math.isfinite(duration) or duration <= 0:
        raise DisbandError("Expected mono or stereo audio with a known duration")
    return duration


def root():
    return Path(os.getenv("REIDOM_STEMS_DIR") or Path.home() / "Music" / "Reidom Stems")


def quote_file(path, stems):
    if not path.is_file() or not 0 < path.stat().st_size <= 100_000_000:
        raise DisbandError("Choose a local audio file of at most 100 MB")
    if not isinstance(stems, list) or not 1 <= len(stems) <= 32 or not all(
            isinstance(s, str) and re.fullmatch(r"[a-z][a-z.]{0,79}", s) for s in stems):
        raise DisbandError("Invalid stem IDs")
    if len(set(stems)) != len(stems):
        raise DisbandError("Duplicate stems")
    duration = probe(path)
    with path.open("rb") as f:
        data = f.read(100_000_001)
    if len(data) > 100_000_000:
        raise DisbandError("Source too large")
    cost = api("estimate", {"duration": duration, "stems": stems})["charge"]
    digest = hashlib.sha256(data)
    digest.update(json.dumps([str(path), sorted(stems), cost]).encode())
    return {"duration": duration, "stems": stems, "credits": cost, "quote": digest.hexdigest(),
            "configured": bool(credential())}, data


def job_id(value):
    if not isinstance(value, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", value):
        raise DisbandError("Invalid separation ID")
    return value


def submit(path, quote, data):
    key()
    folder = root() / ".receipts"
    folder.mkdir(parents=True, exist_ok=True)
    receipt = folder / (quote["quote"] + ".json")
    try:
        with receipt.open("x") as f:
            f.write("{}")
    except FileExistsError:
        old = json.loads(receipt.read_text())
        if old.get("id"):
            return old
        raise DisbandError("Upload in progress or unknown outcome. Check Disband history before retrying.")
    try:
        result = api("separations", {"stems": quote["stems"], "formats": "flac",
                                     "name": "reidom" + path.suffix.lower()}, data)
        safe = {k: result[k] for k in ("status", "charge", "expires_at") if k in result}
        safe["id"] = job_id(result["id"])
        receipt.write_text(json.dumps(safe))
        return safe
    except Exception as exc:
        if isinstance(exc, DisbandError) and re.match(r"Disband HTTP (400|401|402|403|413|422|429):", str(exc)):
            receipt.unlink(missing_ok=True)
            raise
        raise DisbandError("Upload outcome unknown. Check Disband history before retrying.") from None

def download(track, file, folder):
    url = file["url"]
    parts = parse.urlsplit(url)
    size = file["bytes"]
    if (parts.scheme != "https" or not parts.hostname or parts.username or parts.port not in (443, None)
            or type(size) is not int or not 0 < size <= 1_000_000_000):
        raise DisbandError("Invalid download descriptor")
    dest = folder / (track + ".flac")
    if dest.is_file() and dest.stat().st_size == size:
        return str(dest)
    with tempfile.NamedTemporaryFile(dir=folder, delete=False) as output:
        tmp = Path(output.name)
    try:
        with open_url(request.Request(url)) as response, tmp.open("wb") as output:
            while chunk := response.read(262144):
                if output.tell() + len(chunk) > size:
                    raise DisbandError("Oversized stem")
                output.write(chunk)
        with tmp.open("rb") as f:
            if tmp.stat().st_size != size or f.read(4) != b"fLaC":
                raise DisbandError("Incomplete FLAC. Retry download, not submit.")
        tmp.replace(dest)
        return str(dest)
    finally:
        tmp.unlink(missing_ok=True)


def inspect_job(id_, save):
    job = api("separations/" + job_id(id_))
    result = {k: job[k] for k in ("id", "status", "position", "charge", "expires_at", "duration", "key") if k in job}
    result["bpm"] = (job.get("tempo") or {}).get("bpm")
    if job["status"] != "ready":
        return result
    result["stems"] = {}
    folder = root() / ("job-" + id_)
    if save:
        folder.mkdir(parents=True, exist_ok=True)
    for name, item in job["stems"].items():
        if not re.fullmatch(r"[a-z][a-z.]{0,79}", name):
            raise DisbandError("Invalid stem name")
        if item.get("silent"):
            value = "silent"
        elif not save:
            value = "available"
        elif "flac" in item:
            value = download(name, item["flac"], folder)
        else:
            raise DisbandError("No FLAC supplied for " + name)
        result["stems"][name] = value
    if save:
        dest = folder / "timing.json"
        dest.write_text(json.dumps({**result, "tempo": job.get("tempo")}), encoding="utf-8")
        result["metadata"] = str(dest)
    return result


def run(args, validate_path):
    if not isinstance(args, dict) or args.get("action") not in ACTIONS:
        raise DisbandError("Unknown action")
    action = args["action"]
    allowed = {"catalog": set(), "estimate": {"path", "stems"}, "submit": {"path", "stems", "quote"},
               "status": {"id"}, "download": {"id"}}
    if args.keys() - allowed[action] - {"action"}:
        raise DisbandError("Unexpected arguments")
    if action == "catalog":
        return api("catalog")
    if action in ("status", "download"):
        return inspect_job(args.get("id"), action == "download")
    path = Path(validate_path({"path": args.get("path")}, AUDIO))
    quote, data = quote_file(path, args.get("stems", DEFAULT))
    if action == "estimate":
        return quote
    if args.get("quote") != quote["quote"]:
        raise DisbandError("Estimate again and confirm the unchanged file, stems and price before upload")
    return submit(path, quote, data)
