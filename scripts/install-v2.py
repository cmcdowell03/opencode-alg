#!/usr/bin/env python3
"""Install the verified local ALG package in the current user's OpenCode 2 config."""

import argparse
from contextlib import ExitStack, contextmanager
from dataclasses import dataclass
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


PACKAGE = "opencode-alg-v2-preview"
RELEASE_PREFIX = "alg-v2-offline-"
OWNER = "orchestrator"
WORKER = "alg-v2-worker"
CHECKER = "alg-v2-checker"
VERSION = re.compile(
    r"(?:opencode[ \t]+)?v?2\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?"
)
TRIVIA = re.compile(r"(?:[ \t\r\n]+|//[^\r\n]*|/\*[\s\S]*?\*/)*")
LITERALS = re.compile(r'-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?|true|false|null')
AGENT_ID = re.compile(r"[\w-]{1,80}", re.ASCII)


class InstallError(Exception):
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


def initial_setup(evidence_tool):
    read = permits(("read", "glob", "grep"))
    worker_permissions = [rule("*", effect="deny"), *read]
    tools = ["alg_team", "alg_investigation"]
    if evidence_tool:
        tools.append(evidence_tool)
    profiles = {
        OWNER: {"mode": "primary", "description": "ALG orchestrator with read-only investigation and delegation",
                "permissions": [*read, *permits(tools)]},
        WORKER: {"mode": "subagent", "description": "Read-only ALG evidence worker", "permissions": worker_permissions},
        CHECKER: {"mode": "subagent", "description": "Read-only ALG independent checker", "permissions": worker_permissions},
    }
    options = {
        "enabled": True, "investigationMode": "read-only", "ownerAgent": OWNER,
        "team": {"specialists": [
            {"id": "worker", "agent": WORKER, "kind": "worker",
             "instructions": "Inspect the assigned evidence and cite exact sources for your findings.",
             "when": "Read-only investigation, source review, and counting."},
            {"id": "checker", "agent": CHECKER, "kind": "checker",
             "instructions": "Check the result independently against source evidence and report discrepancies.",
             "when": "Independent checks of evidence, conclusions, and arithmetic."},
        ]},
    }
    if evidence_tool:
        options["readOnlyEvidenceTools"] = [evidence_tool]
    return profiles, options


def local_package(spec, config_dir):
    if spec.startswith("file:"):
        uri = urlsplit(spec)
        if uri.netloc not in ("", "localhost") or uri.query or uri.fragment:
            return None
        path = Path(unquote(uri.path))
        # pathlib.as_uri emits a leading slash before the drive on Windows.
        if os.name == "nt" and re.match(r"^/[a-zA-Z]:", uri.path):
            path = Path(unquote(uri.path[1:]))
        return config_dir / path
    path = Path(spec)
    if path.is_absolute() or spec.startswith(("./", "../")):
        return config_dir / path
    return None


def is_alg(spec, config_dir, runtime):
    if spec == PACKAGE or spec.startswith((PACKAGE + "@", "npm:" + PACKAGE + "@")) or spec == "npm:" + PACKAGE:
        return True
    local = local_package(spec, config_dir)
    if local is None:
        return False
    if local.name == "index.js" and local.parent.name == "dist":
        local = local.parent.parent
    if local.resolve() == runtime or (
        local.parent.name == PACKAGE and re.fullmatch(RELEASE_PREFIX + r"[0-9a-f]{64}", local.name)
    ):
        return True
    manifest = local / "package.json"
    if manifest.is_file():
        try:
            metadata = json.loads(manifest.read_bytes())
        except (ValueError, UnicodeError) as error:
            raise InstallError(f"Cannot identify the local plugin at {local}: invalid package.json") from error
        return isinstance(metadata, dict) and metadata.get("name") == PACKAGE
    if local.name == PACKAGE:
        raise InstallError(f"Cannot identify the missing local ALG package at {local}")
    return False


def check_orchestrator_roles(options, default_team):
    """Check the identities that the migrated registration will use."""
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
                    raise InstallError(
                        f"Cannot select Orchestrator: {left_role} and {right_role} "
                        f"both use agent {left_agent!r}"
                    )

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

    reject([("ownerAgent", OWNER)], checker + audits + researchers + specialists)
    reject(checker, researchers)
    reject(specialists, checker + audits)


def merge(source, path, runtime, registration, evidence_tool, orchestrator=False):
    doc = Jsonc(source)
    root = doc.root.value
    plugins = get(root, "plugins", [])
    agents = get(root, "agents", {})
    if not isinstance(plugins, list) or not isinstance(agents, dict):
        raise InstallError("Expected an OpenCode V2 plugins array and agents object")
    default = get(root, "default_agent")
    if "default_agent" in root and (not isinstance(default, str) or not default):
        raise InstallError("Expected a nonempty default_agent")

    matches = []
    for entry in plugins:
        spec = entry.value
        target = entry
        if isinstance(spec, dict):
            target = spec.get("package")
            if target is None or ("options" in spec and not isinstance(get(spec, "options"), dict)):
                raise InstallError("Invalid V2 plugin entry: expected package and optional options object")
            spec = target.value
        if not isinstance(spec, str) or not spec:
            raise InstallError("Invalid V2 plugin entry: expected a nonempty package string")
        if is_alg(spec, path.parent, runtime):
            matches.append((entry, target, get(entry.value, "options", {}) if isinstance(entry.value, dict) else {}))
    if len(matches) > 1:
        raise InstallError("Multiple ALG V2 registrations; select one before installing")

    profiles, initial = initial_setup(evidence_tool)
    edits = []
    root_additions = {}
    owner = OWNER
    customized = bool(matches and matches[0][2])
    if customized:
        old, target, options = matches[0]
        if evidence_tool:
            readers = get(options, "readOnlyEvidenceTools", [])
            if not isinstance(readers, list) or [node.value for node in readers] != [evidence_tool]:
                raise InstallError("--evidence-tool would change existing options; set the reader in OpenCode config")
        owner = get(options, "ownerAgent", OWNER)
        if not isinstance(owner, str) or not AGENT_ID.fullmatch(owner):
            raise InstallError("Invalid existing ALG ownerAgent")
        if target.value != registration:
            edits.append((target.start, target.end, json_text(registration)))
        if orchestrator:
            check_orchestrator_roles(options, initial["team"])
            if owner != OWNER:
                node = options["ownerAgent"]
                edits.append((node.start, node.end, json_text(OWNER)))
                owner = OWNER
            if "team" in options:
                profiles = {OWNER: profiles[OWNER]}
            else:
                edits.extend(doc.append(old.value["options"], properties({"team": initial["team"]})))
    else:
        options = initial
        entry = {"package": registration, "options": options}
        if matches:
            # A package string, or an entry without options, only loaded the
            # disabled plugin. Provide the same team as a fresh install.
            old, target, _ = matches[0]
            if old is target:
                edits.append((old.start, old.end, json_text(entry)))
            else:
                if "options" in old.value:
                    edits.extend(doc.append(old.value["options"], properties(options)))
                else:
                    edits.extend(doc.append(old, properties({"options": options})))
                edits.append((target.start, target.end, json_text(registration)))
        elif "plugins" in root:
            edits.extend(doc.append(root["plugins"], [json_text(entry)]))
        else:
            root_additions["plugins"] = [entry]

    if not customized or orchestrator:
        if "default_agent" not in root:
            root_additions["default_agent"] = owner
        elif orchestrator and default != owner:
            node = root["default_agent"]
            edits.append((node.start, node.end, json_text(owner)))
        if owner in agents:
            configured = get(agents, owner)
            if (not isinstance(configured, dict) or get(configured, "mode") not in (None, "primary", "all")
                    or get(configured, "disabled", False) or get(configured, "hidden", False)):
                raise InstallError(f"Existing {owner!r} agent is unavailable as a primary agent")
            del profiles[owner]
        for name in profiles:
            if name in agents:
                raise InstallError(f"Agent {name!r} already exists without a matching ALG registration")
        if "agents" in root:
            edits.extend(doc.append(root["agents"], properties(profiles)))
        else:
            root_additions["agents"] = profiles
    edits.extend(doc.append(doc.root, properties(root_additions)))

    for start, end, replacement in sorted(edits, reverse=True):
        source = source[:start] + replacement + source[end:]
    Jsonc(source)
    return source, owner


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


def read_config(directory):
    paths = [directory / name for name in ("opencode.json", "opencode.jsonc")]
    found = [(path, info) for path in paths if (info := present(path)) is not None]
    if len(found) > 1:
        raise InstallError("Both opencode.json and opencode.jsonc exist; choose one user config before installing")
    if os.environ.get("OPENCODE_CONFIG_CONTENT"):
        raise InstallError("OPENCODE_CONFIG_CONTENT overrides user config; unset it before installing")
    if os.environ.get("OPENCODE_CONFIG"):
        explicit = absolute_env("OPENCODE_CONFIG", paths[0]).resolve()
        if not found or explicit != found[0][0]:
            raise InstallError("OPENCODE_CONFIG points outside the selected user config; unset it before installing")
    if not found:
        return paths[0], None, None
    path, info = found[0]
    if not stat.S_ISREG(info.st_mode) or not owned(info) or info.st_nlink != 1:
        raise InstallError(f"Expected a user-owned regular config file without links: {path}")
    return path, file_identity(info), path.read_bytes()


def version_check(binary):
    try:
        version = subprocess.run([binary, "--version"], check=True, stdout=subprocess.PIPE,
                                 stderr=subprocess.PIPE, text=True, timeout=15).stdout.strip()
    except (OSError, subprocess.SubprocessError) as error:
        raise InstallError("Cannot run OpenCode --version; select an installed binary with --opencode") from error
    match = VERSION.fullmatch(version)
    if not match or int(match[1]) < 3:
        raise InstallError(f"OpenCode {version!r} is unsupported; install a stable release >=2.3.0 and <3.0.0")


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
    for part in (runtime / "package.json", runtime / "dist" / "index.js"):
        if not part.is_file():
            raise InstallError(f"Offline runtime is incomplete: missing {part}")
    digest = fingerprint(runtime)
    try:
        subprocess.run([sys.executable, str(verifier), str(runtime)], cwd=repo, check=True)
    except subprocess.CalledProcessError as error:
        raise InstallError("Offline bundle verification failed") from error
    if fingerprint(runtime) != digest:
        raise InstallError("Offline runtime changed during verification")
    return digest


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


def publish_config(config, identity, previous, new):
    fd, name = tempfile.mkstemp(prefix=".alg-v2-config-", dir=config.parent)
    staged = Path(name)
    try:
        with os.fdopen(fd, "wb") as stream:
            if identity:
                os.chmod(staged, identity[2] & 0o777)
            stream.write(new)
            stream.flush()
            os.fsync(stream.fileno())
        if read_config(config.parent) != (config, identity, previous):
            raise InstallError("OpenCode config changed during installation; rerun after checking it")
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
            if read_config(config.parent) != (config, identity, previous):
                raise InstallError("OpenCode config changed during installation; rerun after checking it")
            staged.replace(config)
    finally:
        staged.unlink(missing_ok=True)


def plan(directory, release, runtime, digest, args):
    config, identity, previous = read_config(directory)
    try:
        source = previous.decode("utf-8") if previous is not None else "{}\n"
        updated, owner = merge(source, config, runtime, release.as_uri(), args.evidence_tool, args.orchestrator)
    except (ValueError, RecursionError, UnicodeError) as error:
        raise InstallError(f"Invalid UTF-8 JSONC in {config}: {error}") from error
    new = updated.encode("utf-8")
    exists = present(release) is not None
    if exists and fingerprint(release) != digest:
        raise InstallError(f"Conflicting contents at the managed release path: {release}")
    if previous is not None and previous != new:
        backup_exists(backup_path(config, previous), previous)
    return config, identity, previous, new, owner, exists


def run(args, repo):
    home = Path.home()
    data = absolute_env("XDG_DATA_HOME", home / ".local" / "share").resolve()
    config_home = absolute_env("XDG_CONFIG_HOME", home / ".config")
    directory = absolute_env("OPENCODE_CONFIG_DIR", config_home / "opencode").resolve()
    root = data / PACKAGE
    runtime = repo / "packages" / "v2-preview" / "offline"
    version_check(args.opencode)
    digest = verified_runtime(repo, runtime)
    release = root / (RELEASE_PREFIX + digest)
    check_directory(root)
    check_directory(directory)
    config, identity, previous, new, owner, exists = plan(directory, release, runtime, digest, args)
    if args.dry_run:
        print(f"Dry run | {'reuse' if exists else 'install'} {release}")
        print(f"Dry run | {'keep' if previous == new else 'write'} {config} (ALG owner: {owner})")
        if previous is not None and previous != new:
            print(f"Dry run | backup {backup_path(config, previous)}")
        return
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    root.mkdir(parents=True, exist_ok=True, mode=0o700)
    check_directory(directory)
    check_directory(root)
    with ExitStack() as locks:
        for folder in sorted({directory, root}):
            locks.enter_context(install_lock(folder))
        config, identity, previous, new, owner, exists = plan(
            directory, release, runtime, digest, args
        )
        if not exists:
            install_release(runtime, release, digest)
        if previous != new:
            publish_config(config, identity, previous, new)
    print(f"ALG V2 {'is current' if exists and previous == new else 'installed'} at {release}")
    print(f"OpenCode config {config} | ALG owner {owner}")
    print(f"Restart the OpenCode server and terminal when ready. Select {owner} in a new session.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dry-run", action="store_true", help="verify and show the plan without writing")
    parser.add_argument("--orchestrator", action="store_true",
                        help="select orchestrator as owner and default agent, provisioning the team when absent")
    parser.add_argument("--opencode", default="opencode", metavar="PATH", help="OpenCode executable (default: on PATH)")
    parser.add_argument("--evidence-tool", metavar="NAME", help="existing receipt-producing reader for a new registration")
    args = parser.parse_args()
    if args.evidence_tool and (not re.fullmatch(r"[\w-]{1,128}", args.evidence_tool, re.ASCII)
                               or args.evidence_tool in {"alg_investigation", "alg_read_only_review", "alg_team"}):
        parser.error("invalid --evidence-tool name")
    try:
        run(args, Path(__file__).resolve().parent.parent)
    except (InstallError, OSError, ValueError, ImportError) as error:
        print(f"install-v2: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
