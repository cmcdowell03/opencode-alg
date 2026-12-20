"""Ask the installed OpenCode what it loads from a config, before anyone's real config changes.

A private server runs in a disposable home with only ALG, the user's agents and a scripted
model on loopback. No credentials, other plugins, MCP servers or sessions are visible to it.
"""

import base64
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import signal
import subprocess
import tempfile
import threading
import time
import urllib.parse
import urllib.request


ADDRESS = re.compile(r"https?://(?:127\.0\.0\.1|localhost|\[::1\]):[0-9]+")
MODEL = "alg-check/check"


class Unavailable(Exception):
    """The check itself could not run, which says nothing about the installation."""


class Model(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_GET(self):
        self.reply("application/json", json.dumps({"object": "list", "data": []}))

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers.get("content-length", 0))))
        tools = {tool.get("function", {}).get("name") for tool in body.get("tools") or []}
        if tools:
            self.server.tools = tools
            self.server.asked.set()
        rows = [
            [{"index": 0, "delta": {"role": "assistant", "content": "ok"}, "finish_reason": None}],
            [{"index": 0, "delta": {}, "finish_reason": "stop"}],
        ]
        chunk = {"id": "alg-check", "created": 1, "model": "check", "object": "chat.completion.chunk"}
        self.reply("text/event-stream", "".join(
            f"data: {json.dumps({**chunk, 'choices': row})}\n\n" for row in rows) + "data: [DONE]\n\n")

    def reply(self, kind, text):
        self.send_response(200)
        self.send_header("content-type", kind)
        self.end_headers()
        self.wfile.write(text.encode())


def stop(process):
    if process is None:
        return
    for sent in (signal.SIGTERM, signal.SIGKILL):
        try:
            os.killpg(process.pid, sent)
            process.wait(3)
            return
        except subprocess.TimeoutExpired:
            continue
        except ProcessLookupError:
            process.wait(3)
            return


def wait_for(ready, process, seconds, what):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        value = ready()
        if value:
            return value
        if process.poll() is not None:
            raise Unavailable(f"OpenCode exited before {what}")
        time.sleep(0.1)
    raise Unavailable(f"OpenCode took over {seconds} seconds before {what}")


def inspect(binary, runtime, options, config, config_dir):
    """Return {error, agents, tools} as the host reports them for this configuration."""
    owner = options["ownerAgent"]
    # Site-specific models are out of reach here, and the question is about tools and permissions.
    agents = {name: {key: value for key, value in agent.items() if key != "model"}
              for name, agent in config.get("agents", {}).items() if isinstance(agent, dict)}
    model = ThreadingHTTPServer(("127.0.0.1", 0), Model)
    model.daemon_threads = True
    model.asked = threading.Event()
    model.tools = None
    threading.Thread(target=model.serve_forever, daemon=True).start()
    root = Path(tempfile.mkdtemp(prefix="alg-check-")).resolve()
    server = client = None
    try:
        folder = root / "config" / "opencode"
        project = root / "project"
        for path in (folder, project):
            path.mkdir(parents=True)
        for name in ("agent", "agents"):
            for source in sorted((config_dir / name).rglob("*.md")):
                target = folder / source.relative_to(config_dir)
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(source, target)
        shutil.copytree(runtime, root / "package")
        (folder / "opencode.json").write_text(json.dumps({
            "model": MODEL, "default_agent": owner, "update": "disable", "share": "disabled", "snapshots": False,
            "plugins": [{"package": (root / "package").as_uri(), "options": options}],
            "agents": agents, **({"permissions": config["permissions"]} if "permissions" in config else {}),
            "providers": {"alg-check": {
                "package": "@opencode/ai/providers/openai-compatible", "name": "ALG check",
                "settings": {"baseURL": f"http://127.0.0.1:{model.server_port}/v1"},
                "models": {"check": {"type": "chat", "limit": {"context": 64000, "output": 512},
                                     "capabilities": {"tools": True}}}}},
        }), encoding="utf-8")
        password = secrets.token_hex(24)
        env = {key: value for key, value in os.environ.items() if not key.startswith(("OPENCODE", "XDG_"))}
        env.update(
            {f"XDG_{name.upper()}_HOME": str(root / name) for name in ("config", "data", "state", "cache")},
            HOME=str(root / "home"), OPENCODE_DB=str(root / "opencode.db"),
            OPENCODE_SERVER_PASSWORD=password, OPENCODE_PASSWORD=password,
            OPENCODE_DISABLE_AUTOUPDATE="1", OPENCODE_DISABLE_MODELS_FETCH="1", OPENCODE_DISABLE_SHARE="1",
            OPENCODE_DISABLE_FREE_MODELS="1", NO_PROXY="127.0.0.1,localhost,::1", no_proxy="127.0.0.1,localhost,::1")
        (root / "home").mkdir()
        if shutil.which("git"):
            subprocess.run(["git", "init", "--quiet"], cwd=project, env=env, check=False, timeout=15,
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        log = root / "server.log"
        shared = dict(cwd=project, env=env, stdin=subprocess.DEVNULL, start_new_session=True)
        with log.open("wb") as stream:
            server = subprocess.Popen([binary, "serve", "--port", "0", "--print-logs"],
                                      stdout=stream, stderr=subprocess.STDOUT, **shared)
        url = wait_for(lambda: ADDRESS.search(log.read_text(encoding="utf-8", errors="replace")),
                       server, 20, "its server started").group()
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        query = "?" + urllib.parse.urlencode({"location[directory]": str(project)})
        secret = "Basic " + base64.b64encode(f"opencode:{password}".encode()).decode()

        def listed(name):
            request = urllib.request.Request(f"{url}/api/{name}{query}", headers={"authorization": secret})
            with opener.open(request, timeout=10) as response:
                return json.load(response)["data"]

        def settled():
            for plugin in listed("plugin"):  # The host lists its own plugins too.
                if (plugin.get("source", {}).get("path") == str(root / "package")
                        and plugin["state"]["status"] in ("active", "failed")):
                    return plugin["state"]

        state = wait_for(settled, server, 20, "it loaded the plugin")
        if state["status"] == "failed":
            return {"error": str(state.get("error", "Plugin failed to load")).splitlines()[0], "agents": [], "tools": []}
        names = {agent.get("id") or agent.get("name") for agent in listed("agent")}
        if owner not in names:
            return {"error": None, "agents": names, "tools": []}
        client = subprocess.Popen([binary, "run", "--server", url, "--agent", owner, "--model", MODEL, "ALG check"],
                                  stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, **shared)
        wait_for(model.asked.is_set, client, 20, "it prepared a request")
        return {"error": None, "agents": names, "tools": model.tools}
    except (OSError, ValueError, KeyError, TypeError, AttributeError, subprocess.SubprocessError) as error:
        raise Unavailable(f"{type(error).__name__}: {error}") from error
    finally:
        stop(client)
        stop(server)
        model.shutdown()
        model.server_close()
        shutil.rmtree(root, ignore_errors=True)
