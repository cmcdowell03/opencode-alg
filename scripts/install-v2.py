#!/usr/bin/env python3
"""Install the verified local ALG package in the current user's OpenCode 2 config."""

import argparse
from contextlib import ExitStack, contextmanager
from dataclasses import dataclass, field
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys
import tempfile
from urllib.parse import unquote, urlsplit

sys.dont_write_bytecode = True  # Leave the repository folder as it was delivered.
sys.path.insert(0, str(Path(__file__).resolve().parent))
import v2_host  # noqa: E402


PACKAGE = "opencode-alg-v2-preview"
V1_PACKAGE = "opencode-alg"
RELEASE_PREFIX = "alg-v2-offline-"
OWNER = "orchestrator"
WORKER = "alg-v2-worker"
CHECKER = "alg-v2-checker"
IMPLEMENTER = "alg-v2-implementer"
CONFIG_NAMES = ("opencode.json", "opencode.jsonc")
# References only. Neither setting stores source text or makes an extra model request.
GRAPH = {"graphLoop": True, "graphMemory": "references"}
# The team setting behind the published benchmark results.
SIZING = {"mode": "measured"}
# Opt-in: workers that change files, and how often a failing command sends one back.
DEVELOPMENT = {"verifyAttempts": 3, "verifyTimeoutMs": 600000}
BUILDER = {"id": "implementer", "agent": IMPLEMENTER, "kind": "worker", "writes": True,
           "instructions": "Make the assigned change in the project's own style, with tests that prove it, and run them.",
           "when": "Any change to files: features, fixes, tests, refactoring and documentation."}
VERSION = re.compile(
    r"(?:opencode[ \t]+)?v?2\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?"
)
TRIVIA = re.compile(r"(?:[ \t\r\n]+|//[^\r\n]*|/\*[\s\S]*?\*/)*")
LITERALS = re.compile(r'-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?|true|false|null')
AGENT_ID = re.compile(r"[\w-]{1,80}", re.ASCII)


class InstallError(Exception):
    pass


class RoleConflict(Exception):
    pass


@dataclass
class Node:
    start: int
    end: int
    value: object
    trailing_comma: bool = False


class Jsonc:
    """Keep value spans so edits never round-trip existing JSONC through a serializer."""

    def __init__(self, source):
        self.source = source
        self.pos = int(source.startswith("\ufeff"))
        self.root = self.parse()
        if self.skip() != "" or not isinstance(self.root.value, dict):
            self.error("Expected one config object")

    def error(self, message):
        raise InstallError(f"{message} at config line {self.source.count(chr(10), 0, self.pos) + 1}")

    def skip(self):
        self.pos = TRIVIA.match(self.source, self.pos).end()
        return self.source[self.pos:self.pos + 1]

    def string(self):
        value, self.pos = json.decoder.scanstring(self.source, self.pos + 1)
        return value

    def parse(self):
        token = self.skip()
        start = self.pos
        if token in ("{", "["):
            is_object = token == "{"
            close = "}" if is_object else "]"
            children = {} if is_object else []
            self.pos += 1
            comma = False
            while self.skip() != close:
                if is_object:
                    if self.skip() != '"':
                        self.error("Expected a quoted property name")
                    key = self.string()
                    if key in children:
                        self.error(f"Duplicate property {key!r}")
                    if self.skip() != ":":
                        self.error("Expected ':'")
                    self.pos += 1
                    children[key] = self.parse()
                else:
                    children.append(self.parse())
                comma = self.skip() == ","
                if not comma and self.skip() != close:
                    self.error(f"Expected ',' or {close!r}")
                if not comma:
                    break
                self.pos += 1
            self.pos += 1
            return Node(start, self.pos, children, comma)
        if token == '"':
            value = self.string()
        else:
            literal = LITERALS.match(self.source, self.pos)
            if not literal:
                self.error("Expected a JSON value")
            value = json.loads(literal.group())
            self.pos = literal.end()
        return Node(start, self.pos, value)

    def append(self, container, entries):
        children = container.value
        if not entries:
            return []
        previous = list(children.values()) if isinstance(children, dict) else children
        close = container.end - 1
        line_start = self.source.rfind("\n", 0, close) + 1
        indent = self.source[line_start:close]
        own_line = line_start > container.start and not indent.strip()
        if not own_line:
            line_start = close
            indent = re.match(r"[ \t]*", self.source[self.source.rfind("\n", 0, container.start) + 1:]).group()
        pad = indent + "  "
        newline = "\r\n" if "\r\n" in self.source else "\n"
        rows = (row.replace("\n", newline + pad) for row in entries)
        insertion = ("" if own_line else newline) + pad + ("," + newline + pad).join(rows)
        insertion += ("," if container.trailing_comma else "") + newline
        if not own_line:
            insertion += indent
        if previous and not container.trailing_comma:
            end = previous[-1].end
            if end == line_start:
                return [(line_start, line_start, "," + insertion)]
            return [(end, end, ","), (line_start, line_start, insertion)]
        return [(line_start, line_start, insertion)]


def json_text(value):
    return json.dumps(value, indent=2, ensure_ascii=True)


def properties(values):
    return [f"{json_text(key)}: {json_text(value)}" for key, value in values.items()]


def get(mapping, key, default=None):
    node = mapping.get(key)
    return node.value if node is not None else default


def rule(action, resource="*", effect="allow"):
    return {"action": action, "resource": resource, "effect": effect}


def permits(tools):
    return [entry for tool in tools for entry in (rule("tool.use", tool), rule(tool))]


def initial_setup(evidence_tool, development=False):
    read = permits(("read", "glob", "grep"))
    worker_permissions = [rule("*", effect="deny"), *read]
    tools = ["alg_team", "alg_investigation"]
    if evidence_tool:
        tools.append(evidence_tool)
    profiles = {
        OWNER: {"mode": "primary", "description": "ALG orchestrator: investigates, delegates to a team and checks its results",
                "permissions": [*read, *permits(tools)]},
        WORKER: {"mode": "subagent", "description": "Read-only ALG evidence worker", "permissions": worker_permissions},
        CHECKER: {"mode": "subagent", "description": "Read-only ALG independent checker", "permissions": worker_permissions},
        # It starts from the user's own rules, as OpenCode's build agent does, so it can never do more than they allow.
        # It works unattended: the plugin refuses whatever those rules would ask about.
        IMPLEMENTER: {"mode": "subagent", "description": "ALG worker that edits files and runs commands",
                      "permissions": [entry for tool in ("subagent", "question")
                                      for entry in (rule("tool.use", tool, "deny"), rule(tool, effect="deny"))]},
    }
    options = {
        "enabled": True, "investigationMode": "read-only", "ownerAgent": OWNER, **GRAPH,
        "team": {"specialists": [
            {"id": "worker", "agent": WORKER, "kind": "worker",
             "instructions": "Inspect the assigned evidence and cite exact sources for your findings.",
             "when": "Read-only investigation, source review, and counting."},
            {"id": "checker", "agent": CHECKER, "kind": "checker",
             "instructions": "Check the result independently against source evidence and report discrepancies.",
             "when": "Independent checks of evidence, conclusions, and arithmetic."},
        ], "sizing": SIZING},
    }
    if development:
        options["team"]["specialists"].insert(1, BUILDER)
        options["team"]["development"] = DEVELOPMENT
    if evidence_tool:
        options["readOnlyEvidenceTools"] = [evidence_tool]
    return profiles, options


def plain(node):
    if isinstance(node.value, dict):
        return {key: plain(child) for key, child in node.value.items()}
    if isinstance(node.value, list):
        return [plain(child) for child in node.value]
    return node.value


def local_package(spec, config_dir):
    if spec.startswith("file:"):
        uri = urlsplit(spec)
        if uri.netloc not in ("", "localhost") or uri.query or uri.fragment:
            return None
        path = Path(unquote(uri.path))
        # pathlib.as_uri emits a leading slash before the drive on Windows.
        if os.name == "nt" and re.match(r"^/[a-zA-Z]:", uri.path):
            path = Path(unquote(uri.path[1:]))
    else:
        path = Path(spec)
        if not path.is_absolute() and not spec.startswith(("./", "../")):
            return None
    path = config_dir / path
    return path.parent.parent if path.name == "index.js" and path.parent.name == "dist" else path


def metadata(local):
    """The local package's manifest, or None where a moved or deleted folder left only a path."""
    manifest = local / "package.json"
    if not manifest.is_file():
        return None
    try:
        value = json.loads(manifest.read_bytes())
    except (ValueError, UnicodeError) as error:
        raise InstallError(f"Cannot identify the local plugin at {local}: invalid package.json") from error
    return value if isinstance(value, dict) else {}


def named(spec, package):
    return spec in (package, "npm:" + package) or spec.startswith((package + "@", "npm:" + package + "@"))


def is_alg(spec, config_dir, runtime, options=()):
    if named(spec, PACKAGE):
        return True
    local = local_package(spec, config_dir)
    if local is None:
        return False
    if local.resolve() == runtime or (
        local.parent.name == PACKAGE and re.fullmatch(RELEASE_PREFIX + r"[0-9a-f]{64}", local.name)
    ):
        return True
    manifest = metadata(local)
    if manifest is not None:
        return manifest.get("name") == PACKAGE
    # Nothing is left to read. Recognize our folder names and the options only this plugin has.
    return (local.name == PACKAGE or local.parts[-2:] == ("packages", "v2-preview")
            or local.parts[-3:] == ("packages", "v2-preview", "offline") or "investigationMode" in options)


def is_v1(spec, config_dir):
    if named(spec, V1_PACKAGE):
        return True
    local = local_package(spec, config_dir)
    if local is None:
        return False
    manifest = metadata(local)
    return local.name == V1_PACKAGE if manifest is None else manifest.get("name") == V1_PACKAGE


@dataclass
class Registration:
    index: int
    entry: Node
    target: Node
    options: dict


def registrations(doc, path, runtime):
    found = []
    plugins = get(doc.root.value, "plugins", [])
    if not isinstance(plugins, list):
        raise InstallError(f"Expected an OpenCode V2 plugins array in {path}")
    for index, entry in enumerate(plugins):
        spec, target, options = entry.value, entry, {}
        if isinstance(spec, dict):
            target = spec.get("package")
            options = get(spec, "options", {})
            if target is None or not isinstance(options, dict):
                raise InstallError(f"Invalid V2 plugin entry in {path}: expected package and optional options object")
            spec = target.value
        if not isinstance(spec, str) or not spec:
            raise InstallError(f"Invalid V2 plugin entry in {path}: expected a nonempty package string")
        if is_alg(spec, path.parent, runtime, options):
            found.append(Registration(index, entry, target, options))
    return found


def line(doc, node):
    return doc.source.count("\n", 0, node.start) + 1


def single_registration(doc, path, runtime):
    """Drop repeated ALG entries that add nothing. Entries that disagree are the user's to settle."""
    removed = 0
    while True:
        found = registrations(doc, path, runtime)
        if len(found) < 2:
            return doc, found, removed
        chosen = [row for row in found if row.options]
        wanted = {json.dumps({key: plain(node) for key, node in row.options.items()}, sort_keys=True) for row in chosen}
        if len(wanted) > 1:
            lines = ", ".join(str(line(doc, row.entry)) for row in chosen)
            raise InstallError(f"Multiple ALG V2 registrations with different options in {path} at lines {lines}. "
                               "Ask the user which one to keep, delete the others, then rerun")
        keep = (chosen or found)[0]
        extra = next(row for row in found if row is not keep)
        rows = doc.root.value["plugins"].value
        start, end = ((rows[extra.index - 1].end, extra.entry.end) if extra.index
                      else (extra.entry.start, rows[1].start))
        doc = Jsonc(doc.source[:start] + doc.source[end:])
        removed += 1


def check_orchestrator_roles(options, default_team, owner=OWNER):
    """Check the identities that the resulting registration will use."""
    def member(value, key, default=None):
        return get(value, key, default) if isinstance(value, dict) else default

    def roles(value, label):
        if isinstance(value, list):
            for index, node in enumerate(value):
                yield f"{label}[{index}].agent", member(node.value, "agent")

    def reject(left, right):
        for left_role, left_agent in left:
            for right_role, right_agent in right:
                if (isinstance(left_agent, str) and isinstance(right_agent, str)
                        and left_agent.casefold() == right_agent.casefold()):
                    raise RoleConflict(f"{left_role} and {right_role} both use agent {left_agent!r}")

    checker = [("checkerAgent", get(options, "checkerAgent", "alg-investigation-checker"))]
    native = member(get(options, "readOnlyScreen"), "nativeChecker")
    audits = [
        ("childAudit.agent", member(get(options, "childAudit"), "agent")),
        ("readOnlyScreen.nativeChecker.agent", member(native, "agent")),
    ]
    researchers = list(roles(get(options, "researchRoles"), "researchRoles"))
    if "team" in options:
        specialists = list(roles(member(get(options, "team"), "specialists"), "team.specialists"))
    else:
        specialists = [
            (f"default team.specialists[{index}].agent", specialist["agent"])
            for index, specialist in enumerate(default_team["specialists"])
        ]

    reject([("ownerAgent", owner)], checker + audits + researchers + specialists)
    reject(checker, researchers)
    reject(specialists, checker + audits)


def missing_options(options, owner, initial, args, notes):
    """Standard settings an existing registration has never set. Present values are the user's."""
    added = {}
    jobs = {"adapter", "approvedJob", "researchRoles", "researchEvidence", "preQueryPolicy", "continueOnEvidence"}
    if "enabled" not in options and not jobs & set(options):
        added["enabled"] = True
    if "investigationMode" not in options and not jobs & set(options):
        added["investigationMode"] = "read-only"
    now = {**{key: plain(node) for key, node in options.items()}, **added}
    read_only = now.get("enabled") is True and now.get("investigationMode") == "read-only"
    screen = now.get("readOnlyScreen")
    if args.evidence_tool and now.setdefault("readOnlyEvidenceTools", [args.evidence_tool]) != [args.evidence_tool]:
        raise InstallError("--evidence-tool would change the existing readOnlyEvidenceTools; edit the OpenCode config instead")
    if args.evidence_tool and "readOnlyEvidenceTools" not in options:
        added["readOnlyEvidenceTools"] = [args.evidence_tool]
    if read_only and not (isinstance(screen, dict) and screen.get("nativeChecker")):
        if now.get("graphLoop", True) is True:
            added.update((key, value) for key, value in GRAPH.items() if key not in options)
        else:
            notes.append('The graph features stay off because "graphLoop" is false in the existing options.')
    if "team" not in options:
        try:
            check_orchestrator_roles(options, initial["team"], owner)
            added["team"] = initial["team"]
        except RoleConflict as conflict:
            notes.append(f"No agent team was added: {conflict}.")
    return added


def development_parts(team):
    """What an existing team lacks to build software: (settings, specialists). Its own entries stay as they are."""
    rows = [row for row in team.get("specialists") or [] if isinstance(row, dict)]
    if any(row.get("writes") for row in rows):
        specialists = []
    elif any(row.get("id") == BUILDER["id"] for row in rows):
        raise InstallError(f"--development needs a team member that may change files, and the name {BUILDER['id']!r} is taken by "
                           'one that may not. Rename it, or add "writes": true to a worker, in the OpenCode config')
    else:
        specialists = [BUILDER]
    if not any(row.get("kind") == "checker" for row in rows):
        raise InstallError("--development needs a checker in the team, which decides whether a milestone is done. "
                           "Add one in the OpenCode config")
    return {} if "development" in team else {"development": DEVELOPMENT}, specialists


def recovery_options(options):
    if not options.get("readOnlyEvidenceTools"):
        raise InstallError("--graph-recovery also needs --evidence-tool NAME, the site's reader that returns receipts")
    if (options.get("enabled") is not True or options.get("graphMemory") != "references"
            or options.get("readOnlyCacheSourceBytes") is False or options.get("graphRecovery") is False):
        raise InstallError("--graph-recovery conflicts with the existing ALG options, which turn off the read-only "
                           "investigation graph, the source cache or recovery. Change them in the OpenCode config")
    return {"readOnlyCacheSourceBytes": True, "graphRecovery": True}


@dataclass
class Result:
    source: str
    owner: str
    options: dict
    previous: object = None
    added: list = field(default_factory=list)
    notes: list = field(default_factory=list)
    repeated: int = 0


def merge(doc, path, runtime, registration, args, others=(), files=frozenset()):
    """Plan one edit. `others` are the remaining config layers as (path, object, loads_later)."""
    doc, matches, removed = single_registration(doc, path, runtime)
    root = doc.root.value
    agents = get(root, "agents", {})
    if not isinstance(agents, dict):
        raise InstallError(f"Expected an agents object in {path}")
    default = get(root, "default_agent")
    if "default_agent" in root and (not isinstance(default, str) or not default):
        raise InstallError("Expected a nonempty default_agent")
    elsewhere = {name: agent for _, other, _ in others for name, agent in other["agents"].items()}
    overriding = [(where, other["default_agent"]) for where, other, later in others if later and other.get("default_agent")]
    inherited = [other["default_agent"] for _, other, later in others if not later and other.get("default_agent")]

    profiles, initial = initial_setup(args.evidence_tool, args.development)
    edits, root_additions, notes, added = [], {}, [], []
    if args.graph_recovery and not (matches and matches[0].options):
        initial.update(recovery_options(initial))
    owner = OWNER
    customized = bool(matches and matches[0].options)
    previous = matches[0].target.value if matches else None
    if customized:
        old, target, options = matches[0].entry, matches[0].target, matches[0].options
        owner = get(options, "ownerAgent", OWNER)
        if not isinstance(owner, str) or not AGENT_ID.fullmatch(owner):
            raise InstallError("Invalid existing ALG ownerAgent")
        if target.value != registration:
            edits.append((target.start, target.end, json_text(registration)))
        if args.orchestrator:
            try:
                check_orchestrator_roles(options, initial["team"])
            except RoleConflict as conflict:
                raise InstallError(f"Cannot select Orchestrator: {conflict}") from conflict
            if owner != OWNER and "ownerAgent" in options:
                node = options["ownerAgent"]
                edits.append((node.start, node.end, json_text(OWNER)))
                added.append(f"owner {OWNER} instead of {owner}")
                owner = OWNER
        final = {key: plain(node) for key, node in options.items()}
        final["ownerAgent"] = owner
        if not args.package_only:
            extra = missing_options(options, owner, initial, args, notes)
            if args.graph_recovery:
                extra.update((key, value) for key, value in recovery_options({**final, **extra}).items()
                             if key not in options)
            edits.extend(doc.append(old.value["options"], properties(extra)))
            team = get(options, "team")
            if isinstance(team, dict):
                settings = {} if "sizing" in team else {"sizing": SIZING}
                if args.development:
                    development, specialists = development_parts(final["team"])
                    settings.update(development)
                    if specialists:
                        edits.extend(doc.append(team["specialists"], [json_text(row) for row in specialists]))
                        final["team"]["specialists"].extend(specialists)
                        added.extend(f"team member {row['id']}" for row in specialists)
                if settings:
                    edits.extend(doc.append(options["team"], properties(settings)))
                    final["team"].update(settings)
                    added.extend(f"team.{key}" for key in settings)
            elif args.development and "team" not in extra:
                raise InstallError("--development needs an ALG team, and none could be added: " + " ".join(notes))
            final.update(extra)
            added.extend(sorted(extra))
    else:
        final = initial
        entry = {"package": registration, "options": final}
        added.append("the standard ALG setup")
        if matches:
            # A package string, or an entry without options, only loaded the
            # disabled plugin. Provide the same team as a fresh install.
            old, target = matches[0].entry, matches[0].target
            if old is target:
                edits.append((old.start, old.end, json_text(entry)))
            else:
                if "options" in old.value:
                    edits.extend(doc.append(old.value["options"], properties(final)))
                else:
                    edits.extend(doc.append(old, properties({"options": final})))
                edits.append((target.start, target.end, json_text(registration)))
        elif "plugins" in root:
            edits.extend(doc.append(root["plugins"], [json_text(entry)]))
        else:
            root_additions["plugins"] = [entry]

    if not (customized and args.package_only):
        selecting = not customized or args.orchestrator
        if selecting:
            if args.orchestrator and overriding and overriding[-1][1] != owner:
                raise InstallError(f"default_agent is {overriding[-1][1]!r} in {overriding[-1][0]}, which overrides {path}. "
                                   "Change it there, then rerun")
            if "default_agent" not in root and not overriding and (args.orchestrator or not inherited):
                root_additions["default_agent"] = owner
                added.append(f"default agent {owner}")
            elif args.orchestrator and "default_agent" in root and default != owner:
                node = root["default_agent"]
                edits.append((node.start, node.end, json_text(owner)))
                added.append(f"default agent {owner} instead of {default}")
        known = {**elsewhere, **{name: plain(node) for name, node in agents.items()}}
        if selecting and owner in known:
            configured = known[owner]
            if (not isinstance(configured, dict) or configured.get("mode") not in (None, "primary", "all")
                    or configured.get("disabled") or configured.get("hidden")):
                raise InstallError(f"Existing {owner!r} agent is unavailable as a primary agent")
        team = final.get("team")
        specialists = team.get("specialists") if isinstance(team, dict) else None
        used = {owner, *(row.get("agent") for row in specialists or [] if isinstance(row, dict))}
        profiles = {name: profile for name, profile in profiles.items()
                    if name in used and name not in known and name not in files}
        added.extend(f"agent {name}" for name in profiles)
        if not profiles:
            pass
        elif "agents" in root:
            edits.extend(doc.append(root["agents"], properties(profiles)))
        else:
            root_additions["agents"] = profiles
    edits.extend(doc.append(doc.root, properties(root_additions)))

    source = doc.source
    for start, end, replacement in sorted(edits, reverse=True):
        source = source[:start] + replacement + source[end:]
    Jsonc(source)
    return Result(source, owner, final, previous, added, notes, removed)


def absolute_env(name, fallback):
    value = os.environ.get(name)
    path = Path(value) if value else fallback
    if not path.is_absolute():
        raise InstallError(f"{name} must be an absolute path")
    return path


def present(path):
    try:
        return path.lstat()
    except FileNotFoundError:
        return None


def file_identity(info):
    return (info.st_dev, info.st_ino, info.st_mode, info.st_size, info.st_mtime_ns, info.st_ctime_ns)


def owned(info):
    return not hasattr(os, "geteuid") or info.st_uid == os.geteuid()


@dataclass
class Layer:
    path: Path
    info: object
    raw: object

    def state(self):
        return (self.path, self.info and file_identity(self.info), self.raw)


def read_layers(directory):
    """Every user-level config file that OpenCode combines, in the order it loads them."""
    paths = [directory / name for name in ("opencode.json", "opencode.jsonc")]
    if os.environ.get("OPENCODE_CONFIG"):
        explicit = absolute_env("OPENCODE_CONFIG", paths[0])
        if explicit.resolve() not in [path.resolve() for path in paths]:
            paths.append(explicit)
    found = [(path, info) for path in paths if (info := present(path)) is not None]
    return [Layer(path, info, path.read_bytes()) for path, info in found] or [Layer(paths[0], None, None)]


def parse(layer):
    try:
        return Jsonc(layer.raw.decode("utf-8") if layer.raw is not None else "{}\n")
    except (ValueError, RecursionError, UnicodeError) as error:
        raise InstallError(f"Invalid UTF-8 JSONC in {layer.path}: {error}") from error


def other_layer(path, doc, later):
    value = plain(doc.root)
    if not isinstance(value.setdefault("agents", {}), dict):
        raise InstallError(f"Expected an agents object in {path}")
    return str(path), value, later


def agent_files(directory):
    return {path.relative_to(directory / name).with_suffix("").as_posix()
            for name in ("agent", "agents") for path in (directory / name).rglob("*.md")}


def select_layer(layers, docs, directory, runtime):
    holders = [index for index, (layer, doc) in enumerate(zip(layers, docs)) if registrations(doc, layer.path, runtime)]
    if len(holders) > 1:
        places = " and ".join(f"{layers[index].path} line {line(docs[index], row.entry)}" for index in holders
                              for row in registrations(docs[index], layers[index].path, runtime))
        raise InstallError(f"ALG is registered in more than one config file: {places}. "
                           "Ask the user which one to keep, delete the others, then rerun")
    if holders:
        return holders[0]
    return max([index for index, layer in enumerate(layers) if layer.path.parent == directory], default=len(layers) - 1)


def config_notes(layers, docs, runtime):
    """Leftovers that load beside the updated registration but belong to someone else."""
    notes = []
    for layer, doc in zip(layers, docs):
        for key in ("plugin", "plugins"):
            rows = get(doc.root.value, key, [])
            for entry in rows if isinstance(rows, list) else []:
                spec = entry.value
                if isinstance(spec, dict):
                    spec = get(spec, "package")
                elif isinstance(spec, list):
                    spec = spec[0].value if spec else None
                if isinstance(spec, str) and is_v1(spec, layer.path.parent):
                    local = local_package(spec, layer.path.parent)
                    gone = f" Its folder {local} no longer exists." if local and not local.exists() else ""
                    notes.append(f"{layer.path} line {line(doc, entry)} still registers ALG V1, which OpenCode 2 cannot load."
                                 f"{gone} Remove that entry unless OpenCode 1 also uses this file.")
    seen = {layer.path.resolve() for layer in layers}
    folder = Path.cwd()
    for parent in (folder, *folder.parents):
        for path in (*(parent / name for name in CONFIG_NAMES), *(parent / ".opencode" / name for name in CONFIG_NAMES)):
            if not path.is_file() or path.resolve() in seen:
                continue
            try:
                doc = Jsonc(path.read_bytes().decode("utf-8"))
                rows = registrations(doc, path, runtime)
            except (InstallError, OSError, ValueError, RecursionError):
                continue
            for row in rows:
                notes.append(f"{path} line {line(doc, row.entry)} registers ALG again for that project only. "
                             "Remove it so that the project uses the updated plugin.")
        if (parent / ".git").exists():
            break
    return notes


def running_opencode():
    """The OpenCode this command was started from, which is the one that will load the plugin."""
    process = os.getppid()
    for _ in range(40):
        try:
            binary = os.readlink(f"/proc/{process}/exe")
            process = int(Path(f"/proc/{process}/stat").read_text().rpartition(")")[2].split()[1])
        except (OSError, ValueError, IndexError):
            return None
        if Path(binary).name == "opencode" and os.access(binary, os.X_OK):
            return binary
    return None


def find_opencode():
    home = Path.home()
    usual = (home / ".opencode" / "bin" / "opencode", home / ".local" / "bin" / "opencode", Path("/usr/local/bin/opencode"))
    found = running_opencode() or shutil.which("opencode") or next(
        (str(path) for path in usual if os.access(path, os.X_OK)), None)
    if not found:
        raise InstallError("Cannot find the opencode program. Rerun with --opencode /absolute/path/to/opencode")
    return found


def version_check(binary):
    try:
        version = subprocess.run([binary, "--version"], check=True, stdout=subprocess.PIPE,
                                 stderr=subprocess.PIPE, text=True, timeout=15).stdout.strip()
    except (OSError, subprocess.SubprocessError) as error:
        raise InstallError(f"Cannot run {binary} --version; rerun with --opencode /absolute/path/to/opencode") from error
    match = VERSION.fullmatch(version)
    if not match or int(match[1]) < 3:
        advice = ("This machine runs OpenCode 1, which uses the separate ALG V1 plugin. For V1 follow "
                  "docs/agent-install-upgrade-runbook.md. For ALG V2 move to OpenCode 2.3.0 or later first"
                  if re.fullmatch(r"(?:opencode[ \t]+)?v?1\.[0-9.]+\S*", version)
                  else "install a stable release >=2.3.0 and <3.0.0")
        raise InstallError(f"OpenCode {version!r} at {binary} is unsupported. {advice}")
    return version.split()[-1].lstrip("v")


def fingerprint(directory):
    """Address all copied files and directories, excluding links and special files."""
    if not stat.S_ISDIR(directory.lstat().st_mode):
        raise InstallError(f"Expected a real runtime directory: {directory}")
    digest = hashlib.sha256()

    def visit(folder):
        for entry in sorted(folder.iterdir()):
            mode = entry.lstat().st_mode
            name = os.fsencode(entry.relative_to(directory).as_posix())
            if stat.S_ISDIR(mode):
                digest.update(b"d\0" + name + b"\0")
                visit(entry)
            elif stat.S_ISREG(mode):
                digest.update(b"x\0" if mode & 0o111 else b"f\0")
                digest.update(name + b"\0")
                content = hashlib.sha256()
                with entry.open("rb") as stream:
                    for chunk in iter(lambda: stream.read(1024 * 1024), b""):
                        content.update(chunk)
                digest.update(content.digest())
            else:
                raise InstallError(f"Runtime includes a link or special file: {entry}")

    visit(directory)
    return digest.hexdigest()


def verified_runtime(repo, runtime):
    verifier = repo / "scripts" / "verify-v2-bundle.py"
    if not verifier.is_file():
        raise InstallError(f"Local bundle verifier is missing: {verifier}")
    missing = [part for part in ("package.json", "dist/index.js", "dist/tui.tsx", "dist/activity.ts")
               if not (runtime / part).is_file()]
    if missing:
        raise InstallError(
            f"{runtime} lacks {', '.join(missing)}. An import into Git probably ignored them. Copy that folder here again "
            "from the release ZIP and rerun. To keep the files in Git, run: git add -f packages/v2-preview/offline")
    digest = fingerprint(runtime)
    checked = subprocess.run([sys.executable, str(verifier), str(runtime)], cwd=repo, check=False,
                             stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    if checked.returncode:
        reason = (checked.stderr.strip().splitlines() or ["no details"])[-1]
        raise InstallError(f"Offline bundle verification failed. {reason}")
    if fingerprint(runtime) != digest:
        raise InstallError("Offline runtime changed during verification")
    return digest, checked.stdout.strip().splitlines()[1:]


def check_directory(path):
    info = present(path)
    if info is not None and (not stat.S_ISDIR(info.st_mode) or not owned(info)):
        raise InstallError(f"Expected a user-owned real directory: {path}")
    return info is not None


@contextmanager
def install_lock(directory):
    import fcntl

    descriptor = os.open(directory, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        fcntl.flock(descriptor, fcntl.LOCK_EX)
        yield
        os.fsync(descriptor)
    finally:
        os.close(descriptor)


def install_release(runtime, release, digest):
    with tempfile.TemporaryDirectory(prefix=".stage-", dir=release.parent) as temp:
        staged = Path(temp) / "package"
        shutil.copytree(runtime, staged, symlinks=True)
        if fingerprint(staged) != digest:
            raise InstallError("Offline runtime changed while being copied")
        if present(release) is not None:
            raise InstallError(f"Release appeared during copying: {release}")
        staged.rename(release)


def backup_path(config, previous):
    return config.with_name(config.name + ".alg-v2-backup-" + hashlib.sha256(previous).hexdigest())


def backup_exists(path, previous):
    info = present(path)
    if info is None:
        return False
    if (not stat.S_ISREG(info.st_mode) or not owned(info) or info.st_mode & 0o077
            or path.read_bytes() != previous):
        raise InstallError(f"Existing backup path is occupied or unsafe: {path}")
    return True


def publish_config(directory, layers, layer, new):
    config, previous = layer.path, layer.raw
    before = [row.state() for row in layers]

    def unchanged():
        if [row.state() for row in read_layers(directory)] != before:
            raise InstallError("OpenCode config changed during installation; rerun after checking it")

    fd, name = tempfile.mkstemp(prefix=".alg-v2-config-", dir=config.parent)
    staged = Path(name)
    try:
        with os.fdopen(fd, "wb") as stream:
            if layer.info:
                os.chmod(staged, layer.info.st_mode & 0o777)
            stream.write(new)
            stream.flush()
            os.fsync(stream.fileno())
        unchanged()
        if previous is None:
            os.link(staged, config)  # Create without replacing a file added concurrently.
        else:
            backup = backup_path(config, previous)
            if not backup_exists(backup, previous):
                fd, name = tempfile.mkstemp(prefix=".alg-v2-backup-", dir=config.parent)
                staged_backup = Path(name)
                try:
                    with os.fdopen(fd, "wb") as stream:
                        stream.write(previous)
                        stream.flush()
                        os.fsync(stream.fileno())
                    os.link(staged_backup, backup)
                finally:
                    staged_backup.unlink()
            unchanged()
            staged.replace(config)
    finally:
        staged.unlink(missing_ok=True)


def release_order(version):
    match = re.fullmatch(r"([0-9]+)\.([0-9]+)\.([0-9]+)(?:-preview\.([0-9]+))?", str(version))
    return match and tuple(int(part) if part else sys.maxsize for part in match.groups())


@dataclass
class Plan:
    layers: list
    layer: Layer
    new: bytes
    result: Result
    config: dict
    exists: bool
    was: object


def plan(directory, release, runtime, digest, args):
    layers = read_layers(directory)
    docs = [parse(layer) for layer in layers]
    inline = os.environ.get("OPENCODE_CONFIG_CONTENT")
    extra = parse(Layer(Path("OPENCODE_CONFIG_CONTENT"), None, inline.encode())) if inline else None
    if extra and registrations(extra, directory / "opencode.json", runtime):
        raise InstallError("OPENCODE_CONFIG_CONTENT registers ALG itself. Remove that registration where the variable is set, "
                           "then rerun")
    index = select_layer(layers, docs, directory, runtime)
    layer = layers[index]
    if layer.info and (not stat.S_ISREG(layer.info.st_mode) or not owned(layer.info) or layer.info.st_nlink != 1):
        raise InstallError(f"Expected a user-owned regular config file without links: {layer.path}")
    others = [other_layer(row.path, doc, place > index)
              for place, (row, doc) in enumerate(zip(layers, docs)) if place != index]
    if extra:
        others.append(other_layer("OPENCODE_CONFIG_CONTENT", extra, True))
    result = merge(docs[index], layer.path, runtime, release.as_uri(), args, others, agent_files(directory))
    result.notes.extend(config_notes(layers, docs, runtime))
    was = None
    if result.previous:
        local = local_package(result.previous, layer.path.parent)
        was = (metadata(local) or {}).get("version") if local else result.previous.rpartition("@")[2]
        if local and not local.exists():
            was = f"a missing folder, {local}"
    now = (metadata(runtime) or {}).get("version")
    old, new = release_order(was), release_order(now)
    if old and new and new < old:
        raise InstallError(f"This folder holds ALG {now}, older than the installed {was}. Pull or import the newer release into "
                           f"{runtime.parents[2]} first. To go back on purpose, restore the config backup beside {layer.path}")
    updated = result.source.encode("utf-8")
    exists = present(release) is not None
    if exists and fingerprint(release) != digest:
        raise InstallError(f"Conflicting contents at the managed release path: {release}")
    if layer.raw is not None and layer.raw != updated:
        backup_exists(backup_path(layer.path, layer.raw), layer.raw)
    final = plain(Jsonc(result.source).root)
    config = {}
    for row in [*(value for _, value, later in others if not later), final, *(value for _, value, later in others if later)]:
        agents = config.get("agents", {})
        for name, agent in (row.get("agents") or {}).items():
            both = isinstance(agents.get(name), dict) and isinstance(agent, dict)
            agents[name] = {**agents[name], **agent} if both else agent
        config = {**config, **row, "agents": agents}
    return Plan(layers, layer, updated, result, config, exists, was)


def load_check(binary, version, runtime, planned, directory):
    """What OpenCode itself says it loads, as report lines and the tools nobody can use. Raises if it refuses."""
    result, notes = planned.result, planned.result.notes
    try:
        host = v2_host.inspect(binary, runtime, result.options, planned.config, directory)
    except v2_host.Unavailable as reason:
        notes.append(f"The load check could not run ({reason}). After the restart, ask {result.owner} for ALG diagnostics.")
        return ["not checked"], ()
    if host["error"]:
        reason = f"OpenCode {version} does not load ALG with these options: {host['error']}"
        bound = sorted({"approvedProcedure", "methodTrial", "adapter", "teamSourcesRegistrySha256"} & set(result.options))
        if not bound:
            raise InstallError(f"{reason}. Ask the user about the ALG options in {planned.layer.path}: "
                               + ", ".join(sorted(result.options)))
        notes.append(f"{reason}. The check has no access to what {', '.join(bound)} refers to, so confirm it in the real project.")
        return ["not confirmed"], ()
    if result.owner not in host["agents"]:
        notes.append(f"OpenCode has no agent named {result.owner!r}, so nothing can use ALG. Define it or rerun with --orchestrator.")
        return ["loaded, without a usable owner"], ("alg_investigation", "alg_team")
    team = result.options.get("team") or {}
    rows = [(row.get("id"), row.get("agent")) for row in team.get("specialists") or []]
    for name, agent in rows:
        if agent not in host["agents"]:
            notes.append(f"Team member {name!r} uses the agent {agent!r}, which OpenCode does not define at user level. "
                         "Define that agent or correct the team in the ALG options.")
    tools = [*(["alg_investigation"] if result.options.get("enabled") is True else []), *(["alg_team"] if rows else [])]
    blocked = [tool for tool in tools if tool not in host["tools"]]
    if blocked:
        rules = json.dumps([entry for tool in blocked for entry in permits([tool])])
        notes.append(f"The permissions of {result.owner!r} hide {' and '.join(blocked)}. If the user agrees, append these rules "
                     f"to its permissions: {rules}")
    lines = ["loaded by OpenCode " + version,
             f"{result.owner} can call: {', '.join(tool for tool in tools if tool not in blocked) or 'no ALG tools'}"]
    if rows:
        ready = [f"{name} ({agent})" for name, agent in rows if agent in host["agents"]]
        lines.append("sub-agents: " + (", ".join(ready) or "none"))
        if not ready:
            blocked.append("alg_team")
    return lines, blocked


def features(options, blocked):
    """(state, name) of each part. A part that is configured can still have nothing to work with."""
    team = options.get("team") or {}
    ledger = options.get("enabled") is True
    graph = ledger and options.get("graphLoop") is True
    reader = bool(options.get("readOnlyEvidenceTools"))
    rows = [
        ("alg_team", "sub-agent team", bool(team.get("specialists"))),
        ("alg_team", "measured sizing of fan-outs", (team.get("sizing") or {}).get("mode") == "measured"),
        ("alg_team", "application development (optional: adds a worker that edits files and runs commands, see --development)",
         "development" in team and any(row.get("writes") for row in team.get("specialists") or [])),
        ("alg_investigation", "investigation ledger", ledger),
        ("alg_investigation", "investigation graph", graph),
        ("alg_investigation", "graph memory" + ("" if reader else " (waits for the site's reader tool, see --evidence-tool)"),
         graph and options.get("graphMemory") == "references"),
        ("alg_investigation", "graph recovery after compaction (optional: needs the reader and stores the text it "
         "returns, see --graph-recovery)", graph and options.get("graphRecovery") is True),
        ("alg_investigation", 'method learning (optional: "methodLearning": true in the ALG options)', graph and options.get("methodLearning") is True),
    ]
    return [("off" if not on else "blocked, see below" if tool in blocked
             else "idle" if name.startswith("graph memory (") else "on", name) for tool, name, on in rows]


def revision(repo):
    try:
        shown = subprocess.run(["git", "-C", str(repo), "log", "-1", "--format=%h of %cs"], check=True, timeout=10,
                               stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True).stdout.strip()
    except (OSError, subprocess.SubprocessError):
        return ""
    return f" at commit {shown}" if shown else ""


def report(args, repo, runtime, release, planned, checked, leftovers):
    result, layer = planned.result, planned.layer
    changed = layer.raw != planned.new
    current = planned.exists and not changed
    version = (metadata(runtime) or {}).get("version", "")
    server = hashlib.sha256((runtime / "dist" / "index.js").read_bytes()).hexdigest()
    before = f" (was {planned.was})" if planned.was and planned.was != version else ""
    state = ("is current" if current else "would be installed" if args.dry_run else "installed") + before
    print(f"ALG {version} {state}")
    print(f"  source    {repo}{revision(repo)}")
    print(f"  package   {release}")
    print(f"  server    SHA-256 {server}")
    print(f"  config    {layer.path}{'' if changed else ' (unchanged)'}")
    if changed and layer.raw is not None:
        print(f"  backup    {backup_path(layer.path, layer.raw)}")
    print(f"  owner     {result.owner}")
    if result.added and changed:
        print(f"  added     {', '.join(result.added)}")
    if result.repeated and changed:
        print(f"  removed   {result.repeated} repeated ALG registration{'s' if result.repeated > 1 else ''}")
    lines, blocked = checked
    print("Check")
    for text in lines:
        print(f"  {text}")
    print("Features")
    for status, name in features(result.options, blocked):
        print(f"  {status}: {name}")
    notes = [*result.notes, *leftovers]
    if notes:
        print("Needs attention")
        for text in notes:
            print(f"  - {text}")
    if args.dry_run:
        print("Dry run: nothing was written.")
    elif current:
        print("Nothing changed. Restart OpenCode only if it has not restarted since the last update. "
              f"If a newer ALG was expected, {repo} has not received it yet.")
    else:
        print("Next: restart the OpenCode server (opencode service restart) and terminal, "
              f"then start a new session with {result.owner}.")


def run(args, repo):
    home = Path.home()
    data = absolute_env("XDG_DATA_HOME", home / ".local" / "share").resolve()
    config_home = absolute_env("XDG_CONFIG_HOME", home / ".config")
    directory = absolute_env("OPENCODE_CONFIG_DIR", config_home / "opencode").resolve()
    root = data / PACKAGE
    runtime = repo / "packages" / "v2-preview" / "offline"
    binary = args.opencode or find_opencode()
    version = version_check(binary)
    digest, leftovers = verified_runtime(repo, runtime)
    release = root / (RELEASE_PREFIX + digest)
    check_directory(root)
    check_directory(directory)
    planned = plan(directory, release, runtime, digest, args)
    checked = load_check(binary, version, runtime, planned, directory)
    if not args.dry_run:
        folders = sorted({planned.layer.path.parent, root})
        for folder in folders:
            folder.mkdir(parents=True, exist_ok=True, mode=0o700)
            check_directory(folder)
        with ExitStack() as locks:
            for folder in folders:
                locks.enter_context(install_lock(folder))
            again = plan(directory, release, runtime, digest, args)
            if again.new != planned.new or again.layer.path != planned.layer.path:
                raise InstallError("OpenCode config changed during installation; rerun after checking it")
            if not again.exists:
                install_release(runtime, release, digest)
            if again.layer.raw != again.new:
                publish_config(directory, again.layers, again.layer, again.new)
                args.written = True
    report(args, repo, runtime, release, planned, checked, leftovers)


def main():
    parser = argparse.ArgumentParser(
        description="Install or update ALG from this folder for the current user. Without options it finds the current state, "
                    "adds whatever is missing and keeps every existing setting.")
    parser.add_argument("--dry-run", action="store_true", help="verify and show the plan without writing")
    parser.add_argument("--orchestrator", action="store_true",
                        help="also make orchestrator the ALG owner and the default agent of an existing installation")
    parser.add_argument("--package-only", action="store_true", help="replace the plugin and add no missing settings")
    parser.add_argument("--opencode", metavar="PATH", help="OpenCode executable (default: the running one, then PATH)")
    parser.add_argument("--evidence-tool", metavar="NAME", help="existing reader tool whose results carry receipts")
    parser.add_argument("--graph-recovery", action="store_true",
                        help="restore evidence after compaction; stores the source text the reader returns in the project")
    parser.add_argument("--development", action="store_true",
                        help="add a team member that edits files and runs commands, and project plans with tested milestones")
    args = parser.parse_args()
    if args.package_only and (args.orchestrator or args.evidence_tool or args.graph_recovery or args.development):
        parser.error("--package-only keeps the existing options, so it cannot be combined with an option that changes them")
    if args.evidence_tool and (not re.fullmatch(r"[\w-]{1,128}", args.evidence_tool, re.ASCII)
                               or args.evidence_tool in {"alg_investigation", "alg_read_only_review", "alg_team"}):
        parser.error("invalid --evidence-tool name")
    try:
        run(args, Path(__file__).resolve().parent.parent)
    except (InstallError, OSError, ValueError, ImportError) as error:
        print(f"install-v2: {error}", file=sys.stderr)
        if not getattr(args, "written", False):
            print("install-v2: The OpenCode config was not changed.", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
