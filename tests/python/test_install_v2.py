import contextlib
import importlib.util
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch


REPO = Path(__file__).resolve().parents[2]
MODULE = REPO / "scripts" / "install-v2.py"
spec = importlib.util.spec_from_file_location("install_v2", MODULE)
installer = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = installer
spec.loader.exec_module(installer)


def values(node):
    data = node.value
    if isinstance(data, dict):
        return {key: values(child) for key, child in data.items()}
    if isinstance(data, list):
        return [values(child) for child in data]
    return data


verify_spec = importlib.util.spec_from_file_location("verify_v2_bundle", REPO / "scripts" / "verify-v2-bundle.py")
bundle_verifier = importlib.util.module_from_spec(verify_spec)
verify_spec.loader.exec_module(bundle_verifier)


def loaded(binary, runtime, options, config, config_dir):
    """A host that defines every configured agent and offers the owner every ALG tool."""
    return {"error": None, "agents": {"build", *config["agents"]}, "tools": {"alg_team", "alg_investigation"}}


def load(path):
    return values(installer.Jsonc(path.read_text(encoding="utf-8")).root)


class InstallerTests(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory(prefix="alg-v2-")
        self.addCleanup(scratch.cleanup)
        self.base = Path(scratch.name).resolve()
        self.repo = self.base / "source checkout"
        self.config_dir = self.base / "config" / "opencode"
        self.data = self.base / "data space #"
        self.runtime = self.repo / "packages" / "v2-preview" / "offline"
        self.dist = self.runtime / "dist"
        self.dist.mkdir(parents=True)
        self.metadata = {
            "name": installer.PACKAGE,
            "main": "./dist/index.js",
            "exports": {".": "./dist/index.js", "./tui": "./dist/tui.tsx"},
        }
        (self.runtime / "package.json").write_text(json.dumps(self.metadata), encoding="utf-8")
        for member in ("index.js", "tui.tsx", "activity.ts"):
            (self.dist / member).write_text(f"// {member}\n", encoding="utf-8")
        self.verifier = self.repo / "scripts" / "verify-v2-bundle.py"
        self.verifier.parent.mkdir()
        self.verifier.write_text(
            "from pathlib import Path\nimport sys\n"
            "assert Path.cwd() == Path(__file__).resolve().parents[1]\n"
            "p = Path(sys.argv[1])\n"
            "assert p == Path.cwd() / 'packages' / 'v2-preview' / 'offline'\n"
            "assert (p / 'dist' / 'index.js').is_file()\n",
            encoding="utf-8",
        )
        self.args = SimpleNamespace(opencode="test-opencode", dry_run=False, evidence_tool=None, orchestrator=False,
                                    package_only=False, graph_recovery=False, development=False)
        environment = {key: value for key, value in os.environ.items()
                       if key not in {"OPENCODE_CONFIG_DIR", "OPENCODE_CONFIG", "OPENCODE_CONFIG_CONTENT"}}
        environment.update(XDG_CONFIG_HOME=str(self.config_dir.parent), XDG_DATA_HOME=str(self.data))
        env = patch.dict(os.environ, environment, clear=True)
        env.start()
        self.addCleanup(env.stop)
        version = patch.object(installer, "version_check")
        self.version = version.start()
        self.version.return_value = "2.3.2"
        self.addCleanup(version.stop)
        host = patch.object(installer.v2_host, "inspect", side_effect=loaded)
        self.host = host.start()
        self.addCleanup(host.stop)
        if os.name == "nt":
            lock = patch.object(installer, "install_lock", contextlib.nullcontext)
            lock.start()
            self.addCleanup(lock.stop)

            # The Windows sandbox denies hardlinks. The Linux CLI test uses
            # the real publication operation and directory locks.
            def exclusive_copy(source, destination):
                with destination.open("xb") as stream:
                    stream.write(source.read_bytes())

            link = patch.object(installer.os, "link", exclusive_copy)
            link.start()
            self.addCleanup(link.stop)

    def install(self):
        output = io.StringIO()
        with contextlib.redirect_stdout(output):
            installer.run(self.args, self.repo)
        return output.getvalue()

    def destination(self):
        return self.data / installer.PACKAGE / (installer.RELEASE_PREFIX + installer.fingerprint(self.runtime))

    def config(self, raw, filename="opencode.jsonc"):
        path = self.config_dir / filename
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(raw)
        return path

    def test_fresh_dry_run_install_update_and_no_op(self):
        self.args.dry_run = True
        self.assertIn("would be installed", self.install())
        self.assertFalse(self.config_dir.parent.exists())
        self.assertFalse(self.data.exists())

        self.args.dry_run = False
        self.args.evidence_tool = "sources_read"
        self.install()
        path = self.config_dir / "opencode.json"
        previous = path.read_bytes()
        config = load(path)
        self.assertEqual(config["default_agent"], "orchestrator")
        owner = config["agents"]["orchestrator"]
        self.assertEqual(owner["mode"], "primary")
        for tool in ("alg_team", "alg_investigation", "sources_read"):
            self.assertIn(installer.rule("tool.use", tool), owner["permissions"])
            self.assertIn(installer.rule(tool), owner["permissions"])
        registration, = config["plugins"]
        self.assertEqual(registration["package"], self.destination().as_uri())
        self.assertIn("%23", registration["package"])
        options = registration["options"]
        self.assertTrue(options["enabled"])
        self.assertEqual(options["investigationMode"], "read-only")
        self.assertEqual(options["readOnlyEvidenceTools"], ["sources_read"])
        self.assertEqual((options["graphLoop"], options["graphMemory"]), (True, "references"))
        self.assertEqual(options["team"]["sizing"], {"mode": "measured"})
        # Storing source text is a separate choice.
        self.assertNotIn("readOnlyCacheSourceBytes", options)
        self.assertNotIn("graphRecovery", options)
        self.assertNotIn("model", options)
        for specialist in options["team"]["specialists"]:
            role = config["agents"][specialist["agent"]]
            self.assertEqual(role["mode"], "subagent")
            self.assertEqual(role["permissions"][0], installer.rule("*", effect="deny"))
            for rule in role["permissions"][1:]:
                if rule["action"] == "tool.use":
                    self.assertIn(rule["resource"], {"read", "glob", "grep"})
                else:
                    self.assertIn(rule["action"], {"read", "glob", "grep"})
            self.assertNotIn("model", specialist)
        self.assertEqual([row["kind"] for row in options["team"]["specialists"]], ["worker", "checker"])
        old = self.destination()
        self.assertEqual((old / "dist" / "tui.tsx").read_bytes(), (self.dist / "tui.tsx").read_bytes())
        self.assertEqual((old / "dist" / "activity.ts").read_bytes(), (self.dist / "activity.ts").read_bytes())
        self.assertEqual(json.loads((old / "package.json").read_bytes()), self.metadata)
        first_stat = path.stat()
        self.install()
        self.assertEqual(path.stat().st_mtime_ns, first_stat.st_mtime_ns)
        self.assertEqual(list(self.config_dir.glob("*.alg-v2-backup-*")), [])

        state = self.data / "opencode" / "session.db"
        state.parent.mkdir()
        state.write_bytes(b"session state")
        (self.dist / "activity.ts").write_bytes(b"// new activity\n")
        self.install()
        self.assertTrue(old.is_dir())
        self.assertEqual(state.read_bytes(), b"session state")
        self.assertEqual(load(path)["plugins"], [{"package": self.destination().as_uri(), "options": options}])
        backup, = self.config_dir.glob("*.alg-v2-backup-*")
        self.assertEqual(backup.read_bytes(), previous)
        self.install()
        self.assertEqual(list(self.config_dir.glob("*.alg-v2-backup-*")), [backup])

    def test_first_registration_preserves_jsonc_and_custom_agent_policies(self):
        original = (
            b'\xef\xbb\xbf{\r\n  // global settings\r\n'
            b'  "default_agent": "lead",\r\n'
            b'  "agents": {"orchestrator": {"mode": "primary", "permissions": []}, /* keep */},\r\n'
            b'  "plugins": ["some-plugin@1", // pin\r\n  ],\r\n'
            b'  "notes": "https://example.invalid/kept",\r\n}\r\n'
        )
        path = self.config(original)
        self.install()
        updated = path.read_bytes()
        self.assertTrue(updated.startswith(b'\xef\xbb\xbf{\r\n  // global settings\r\n'))
        self.assertIn(b'"orchestrator": {"mode": "primary", "permissions": []}, /* keep */', updated)
        self.assertIn(b'"some-plugin@1", // pin\r\n', updated)
        self.assertIn(b'"notes": "https://example.invalid/kept",\r\n', updated)
        self.assertNotIn(b"\n", updated.replace(b"\r\n", b""))
        self.assertEqual(load(path)["default_agent"], "lead")
        self.assertEqual(load(path)["agents"]["orchestrator"]["permissions"], [])
        backup, = self.config_dir.glob("*.alg-v2-backup-*")
        self.assertEqual(backup.read_bytes(), original)

    def test_compact_config_and_comment_only_containers(self):
        raw = b'{"plugins":["other"],"agents":{/* agents */},"another":1}'
        path = self.config(raw, "opencode.json")
        self.install()
        self.assertIn(b"/* agents */", path.read_bytes())
        self.assertEqual(load(path)["plugins"][0], "other")
        self.assertEqual(load(path)["another"], 1)

    def test_existing_local_registration_changes_only_package_span(self):
        bundle = self.base / "arbitrary legacy bundle"
        bundle.mkdir()
        (bundle / "package.json").write_text(json.dumps(self.metadata), encoding="utf-8")
        legacy = json.dumps(bundle.as_uri())
        original = (
            '{"default_agent":"my-lead","agents":{"my-lead":{"mode":"primary","permissions":[]}},'
            '"plugins":[{"package":' + legacy + ', "options":{ /* important */ "ownerAgent":"my-lead",'
            '"enabled":false,"checkerAgent":"my-reviewer","team":{"specialists":[]}}},"other"]}'
        )
        path = self.config(original.encode())
        self.args.package_only = True
        mode = path.stat().st_mode
        self.install()
        expected = original.replace(legacy, json.dumps(self.destination().as_uri()))
        self.assertEqual(path.read_bytes(), expected.encode())
        if os.name != "nt":
            self.assertEqual(path.stat().st_mode, mode)
        self.assertEqual(load(path)["plugins"][0]["options"]["ownerAgent"], "my-lead")
        self.assertEqual(load(path)["agents"]["my-lead"]["permissions"], [])

    def test_migrate_build_to_orchestrator_keeping_existing_policy_and_disabled_adapter(self):
        old = (b'{"plugins":[{"package":"opencode-alg-v2-preview","options":{"ownerAgent":"build",'
               b'"enabled":false /* disabled deliberately */}}],"default_agent":"build",'
               b'"agents":{"build":{"mode":"primary","permissions":[]}}}')
        path = self.config(old)
        self.args.orchestrator = True
        self.install()
        data = load(path)
        self.assertEqual(data["default_agent"], "orchestrator")
        self.assertEqual(data["agents"]["build"]["permissions"], [])
        self.assertEqual(data["agents"]["orchestrator"]["mode"], "primary")
        options = data["plugins"][0]["options"]
        self.assertEqual(options["ownerAgent"], "orchestrator")
        self.assertEqual(len(options["team"]["specialists"]), 2)
        self.assertFalse(options["enabled"])
        self.assertIn(b"disabled deliberately", path.read_bytes())
        self.assertIn("is current", self.install())

    def test_orchestrator_migration_rejects_role_conflicts_before_writing(self):
        cases = [
            ({"checkerAgent": "ORCHESTRATOR"}, r"ownerAgent and checkerAgent"),
            ({"childAudit": {"agent": "Orchestrator"}}, r"ownerAgent and childAudit\.agent"),
            ({"readOnlyScreen": {"nativeChecker": {"agent": "Orchestrator"}}},
             r"ownerAgent and readOnlyScreen\.nativeChecker\.agent"),
            ({"researchRoles": [{"agent": "Orchestrator"}]}, r"ownerAgent and researchRoles"),
            ({"team": {"specialists": [{"agent": "Orchestrator"}]}}, r"ownerAgent and team\.specialists"),
            ({"checkerAgent": "ALG-V2-WORKER"}, r"default team.* and checkerAgent"),
            ({"childAudit": {"agent": "ALG-V2-CHECKER"}}, r"default team.* and childAudit\.agent"),
            ({"readOnlyScreen": {"nativeChecker": {"agent": "Alg-V2-Worker"}}},
             r"default team.* and readOnlyScreen\.nativeChecker\.agent"),
            ({"team": {"specialists": [{"agent": "ALG-INVESTIGATION-CHECKER"}]}},
             r"team\.specialists.* and checkerAgent"),
            ({"checkerAgent": "reviewer", "researchRoles": [{"agent": "Reviewer"}]},
             r"checkerAgent and researchRoles"),
        ]
        self.args.orchestrator = True
        for options, message in cases:
            raw = json.dumps({
                "plugins": [{"package": installer.PACKAGE, "options": {"ownerAgent": "build", **options}}],
                "default_agent": "build",
            }).encode()
            path = self.config(raw)
            for dry_run in (True, False):
                with self.subTest(options=options, dry_run=dry_run):
                    self.args.dry_run = dry_run
                    with self.assertRaisesRegex(installer.InstallError, message):
                        self.install()
                    self.assertEqual(path.read_bytes(), raw)
                    self.assertFalse(self.data.exists())
                    self.assertEqual(list(self.config_dir.glob("*.alg-v2-backup-*")), [])

    def test_package_only_update_preserves_roles_reserved_for_orchestrator_migration(self):
        raw = (
            b'{"default_agent":"build","agents":{"build":{"permissions":[]}},'
            b'"plugins":[{"package":"opencode-alg-v2-preview@previous","options":'
            b'{"ownerAgent":"build","checkerAgent":"Orchestrator",'
            b'"childAudit":{"agent":"ALG-V2-WORKER"} /* keep custom roles */}}]}'
        )
        path = self.config(raw)
        self.args.package_only = True
        self.args.dry_run = True
        self.assertRegex(self.install(), r"owner +build\n")
        self.assertEqual(path.read_bytes(), raw)
        self.assertFalse(self.data.exists())
        self.args.dry_run = False
        self.install()
        self.assertEqual(path.read_bytes(), raw.replace(
            b'"opencode-alg-v2-preview@previous"', json.dumps(self.destination().as_uri()).encode()
        ))

    def test_unconfigured_registration_gets_one_usable_team(self):
        for entry in (installer.PACKAGE, {"package": installer.PACKAGE},
                      {"package": installer.PACKAGE, "options": {}}):
            with self.subTest(entry=entry):
                path = self.config(json.dumps({"plugins": [entry]}).encode())
                self.install()
                installed = load(path)
                registration, = installed["plugins"]
                self.assertEqual(registration["package"], self.destination().as_uri())
                self.assertTrue(registration["options"]["enabled"])
                self.assertEqual(installed["agents"]["orchestrator"]["mode"], "primary")
                self.assertEqual(len(registration["options"]["team"]["specialists"]), 2)
                self.assertIn("is current", self.install())

    def test_plain_update_completes_an_older_orchestrator_installation(self):
        path = self.config(
            b'{\n  "default_agent": "lead", // mine\n  "plugins": [\n    {"package": "opencode-alg-v2-preview@0.1.0-preview.42", '
            b'"options": {"enabled": true, "investigationMode": "read-only", "ownerAgent": "orchestrator"}}\n  ],\n'
            b'  "agents": {"orchestrator": {"mode": "primary", "model": "site/large", "permissions": []}}\n}\n')
        output = self.install()
        data = load(path)
        options = data["plugins"][0]["options"]
        self.assertEqual(data["default_agent"], "lead")
        self.assertEqual(data["agents"]["orchestrator"], {"mode": "primary", "model": "site/large", "permissions": []})
        self.assertEqual(set(data["agents"]), {"orchestrator", "alg-v2-worker", "alg-v2-checker"})
        self.assertEqual((options["graphLoop"], options["graphMemory"]), (True, "references"))
        self.assertEqual(len(options["team"]["specialists"]), 2)
        self.assertIn(b'"lead", // mine', path.read_bytes())
        self.assertIn("(was 0.1.0-preview.42)", output)
        self.assertIn("on: investigation graph", output)
        self.assertIn("idle: graph memory (waits for the site's reader tool", output)
        self.assertIn("off: graph recovery", output)
        self.assertNotIn("Needs attention", output)
        before = path.read_bytes()
        self.assertIn("is current", self.install())
        self.assertEqual(path.read_bytes(), before)

    def test_update_never_changes_a_setting_the_user_made(self):
        options = {"enabled": True, "investigationMode": "read-only", "ownerAgent": "build", "graphLoop": False,
                   "team": {"specialists": [{"id": "mine", "agent": "my-reader", "instructions": "x", "when": "y"}],
                            "sizing": {"mode": "off"}}}
        path = self.config(json.dumps({"plugins": [{"package": installer.PACKAGE, "options": options}],
                                       "default_agent": "build", "agents": {"my-reader": {"mode": "subagent"}}}).encode())
        output = self.install()
        data = load(path)
        self.assertEqual(data["plugins"][0]["options"], options)
        self.assertEqual((data["default_agent"], set(data["agents"])), ("build", {"my-reader"}))
        self.assertIn("off: investigation graph", output)
        self.assertIn('"graphLoop" is false', output)
        # A job-backed or disabled ledger has no read-only graph to enable.
        for options in ({"enabled": False, "team": {"specialists": []}}, {"enabled": True, "adapter": {}, "team": {}}):
            with self.subTest(options=options):
                path = self.config(json.dumps({"plugins": [{"package": installer.PACKAGE, "options": options}]}).encode())
                self.install()
                self.assertFalse({"graphLoop", "graphMemory"} & set(load(path)["plugins"][0]["options"]))

    def test_repeated_registrations_that_add_nothing_are_dropped(self):
        full = {"package": installer.PACKAGE + "@old", "options": {"ownerAgent": "build", "enabled": True}}
        for plugins in ([installer.PACKAGE, "other@1", full], [full, "other@1", installer.PACKAGE, full], [full, {**full}]):
            with self.subTest(plugins=plugins):
                path = self.config(json.dumps({"plugins": plugins}, indent=2).encode())
                output = self.install()
                rows = load(path)["plugins"]
                self.assertEqual([row for row in rows if isinstance(row, str)], ["other@1"] * plugins.count("other@1"))
                registration, = [row for row in rows if isinstance(row, dict)]
                self.assertEqual(registration["options"]["ownerAgent"], "build")
                self.assertIn(f"removed   {len(plugins) - plugins.count('other@1') - 1} repeated ALG registration", output)

    def test_disagreeing_registrations_are_left_to_the_user(self):
        raw = (b'{"plugins":[\n{"package":"opencode-alg-v2-preview","options":{"ownerAgent":"build"}},\n'
               b'{"package":"opencode-alg-v2-preview@old","options":{"ownerAgent":"orchestrator"}}]}')
        path = self.config(raw)
        with self.assertRaisesRegex(installer.InstallError, "Multiple ALG.* at lines 2, 3"):
            self.install()
        self.assertEqual(path.read_bytes(), raw)
        self.config(b'{"plugins":["opencode-alg-v2-preview"]}', "opencode.json")
        path.write_bytes(b'{"agents":[]}')
        with self.assertRaisesRegex(installer.InstallError, "agents object in .*jsonc"):
            self.install()
        path.write_bytes(b'{"plugins":["opencode-alg-v2-preview"]}')
        with self.assertRaisesRegex(installer.InstallError, "more than one config file.*json line 1 and .*jsonc line 1"):
            self.install()
        self.assertFalse(self.data.exists())

    def test_settings_spread_over_several_config_files(self):
        first = self.config(b'{"plugins":[{"package":"opencode-alg-v2-preview","options":{"enabled":true}}]}', "opencode.json")
        second = self.config(b'{"default_agent":"lead","agents":{"orchestrator":{"mode":"primary","permissions":[]}}}')
        (self.config_dir / "agents").mkdir()
        (self.config_dir / "agents" / "alg-v2-worker.md").write_text("---\nmode: subagent\n---\n", encoding="utf-8")
        site = self.base / "site.json"
        site.write_bytes(b'{"agents":{"alg-v2-checker":{"mode":"subagent"}}}')
        kept = second.read_bytes(), site.read_bytes()
        with patch.dict(os.environ, {"OPENCODE_CONFIG": str(site), "OPENCODE_CONFIG_CONTENT": '{"share":"disabled"}'}):
            self.install()
            self.assertEqual((second.read_bytes(), site.read_bytes()), kept)
            self.assertEqual(len(load(first)["plugins"][0]["options"]["team"]["specialists"]), 2)
            self.assertNotIn("agents", load(first))
            self.assertNotIn("default_agent", load(first))
            self.assertEqual(set(self.host.call_args.args[3]["agents"]), {"orchestrator", "alg-v2-checker"})
            self.args.orchestrator = True
            with self.assertRaisesRegex(installer.InstallError, "default_agent is 'lead' in .*opencode.jsonc"):
                self.install()
        # With nothing registered yet, the file that OpenCode reads last is the one to edit.
        first.write_bytes(b"{}")
        self.install()
        self.assertEqual(load(second)["default_agent"], "orchestrator")
        self.assertEqual(first.read_bytes(), b"{}")
        self.assertEqual(len(load(second)["plugins"]), 1)

    def test_registration_whose_folder_is_gone_is_repaired(self):
        for spec, options in (("file:///srv/old/opencode-alg-v2-preview", {"ownerAgent": "build"}),
                              ("/srv/git/moved/packages/v2-preview", {"ownerAgent": "build"}),
                              ("/srv/old/alg-bundle", {"ownerAgent": "build", "investigationMode": "read-only"})):
            with self.subTest(spec=spec):
                path = self.config(json.dumps({"plugins": [{"package": spec, "options": options}]}).encode())
                self.assertIn("(was a missing folder, ", self.install())
                registration, = load(path)["plugins"]
                self.assertEqual(registration["package"], self.destination().as_uri())
                self.assertEqual(registration["options"]["ownerAgent"], "build")

    def test_leftovers_that_also_load_are_reported(self):
        project = self.base / "project"
        (project / ".opencode").mkdir(parents=True)
        (project / ".git").mkdir()
        (project / ".opencode" / "opencode.json").write_text('{"plugins":["opencode-alg-v2-preview@old"]}', encoding="utf-8")
        raw = b'{"plugin":["opencode-alg@0.5.13"],\n"plugins":["file:///srv/opencode-alg"]}'
        path = self.config(raw)
        here = Path.cwd()
        self.addCleanup(os.chdir, here)
        os.chdir(project)
        output = self.install()
        self.assertIn("line 1 still registers ALG V1", output)
        self.assertIn("line 2 still registers ALG V1", output)
        self.assertRegex(output, "Its folder .*opencode-alg no longer exists")
        self.assertRegex(output, r"project.*opencode\.json line 1 registers ALG again for that project only")
        self.assertEqual(load(path)["plugin"], ["opencode-alg@0.5.13"])

    def test_older_folder_does_not_replace_a_newer_installation(self):
        self.metadata["version"] = "0.1.0-preview.9"
        (self.runtime / "package.json").write_text(json.dumps(self.metadata), encoding="utf-8")
        raw = b'{"plugins":["opencode-alg-v2-preview@0.1.0-preview.10"]}'
        path = self.config(raw)
        with self.assertRaisesRegex(installer.InstallError, "preview.9, older than the installed 0.1.0-preview.10"):
            self.install()
        self.assertEqual(path.read_bytes(), raw)
        path.write_bytes(raw.replace(b"preview.10", b"preview.8"))
        self.assertIn("ALG 0.1.0-preview.9 installed (was 0.1.0-preview.8)", self.install())

    def test_host_refusal_leaves_everything_unchanged(self):
        raw = b'{"plugins":[{"package":"opencode-alg-v2-preview","options":{"typo":true}}]}'
        path = self.config(raw)
        self.host.side_effect = lambda *_: {"error": "Error: V2_PREVIEW_OPTIONS_UNSUPPORTED", "agents": [], "tools": []}
        with self.assertRaisesRegex(installer.InstallError, "OPTIONS_UNSUPPORTED.*typo"):
            self.install()
        self.assertEqual(path.read_bytes(), raw)
        self.assertFalse(self.data.exists())
        # The isolated check cannot see what a project-specific option points to.
        path.write_bytes(raw.replace(b'"typo":true', b'"approvedProcedure":"p.md"'))
        self.assertIn("approvedProcedure refers to, so confirm it in the real project", self.install())

    def test_check_that_cannot_run_is_reported_and_does_not_block(self):
        self.host.side_effect = installer.v2_host.Unavailable("no loopback")
        output = self.install()
        self.assertIn("not checked", output)
        self.assertIn("The load check could not run (no loopback)", output)
        self.assertTrue((self.config_dir / "opencode.json").is_file())

    def test_parts_that_openCode_does_not_offer_are_reported_as_blocked(self):
        def host(tools, agents):
            return lambda *_: {"error": None, "agents": agents, "tools": tools}

        everyone = {"orchestrator", "alg-v2-worker", "alg-v2-checker"}
        self.host.side_effect = host({"read"}, everyone)
        output = self.install()
        self.assertIn("orchestrator can call: no ALG tools", output)
        self.assertIn("blocked, see below: investigation graph", output)
        self.assertIn('append these rules to its permissions: [{"action": "tool.use", "resource": "alg_investigation"', output)
        self.host.side_effect = host({"alg_team", "alg_investigation"}, {"orchestrator"})
        output = self.install()
        self.assertIn("blocked, see below: sub-agent team", output)
        self.assertIn("on: investigation graph", output)
        self.assertIn("'checker' uses the agent 'alg-v2-checker', which OpenCode does not define", output)
        self.host.side_effect = host({"alg_team"}, {"build"})
        self.assertIn("OpenCode has no agent named 'orchestrator'", self.install())

    def test_development_is_an_explicit_choice(self):
        self.assertIn("off: application development", self.install())
        path = self.config_dir / "opencode.json"
        plain = load(path)
        self.assertNotIn("alg-v2-implementer", plain["agents"])
        self.assertNotIn("development", plain["plugins"][0]["options"]["team"])

        self.args.development = True
        output = self.install()
        self.assertIn("on: application development", output)
        self.assertIn("added     team member implementer, team.development, agent alg-v2-implementer", output)
        config = load(path)
        team = config["plugins"][0]["options"]["team"]
        self.assertEqual([row["id"] for row in team["specialists"]], ["worker", "checker", "implementer"])
        self.assertEqual([row["id"] for row in team["specialists"] if row.get("writes")], ["implementer"])
        # Nothing in the profile widens what the user's own rules allow.
        self.assertEqual({rule["effect"] for rule in config["agents"]["alg-v2-implementer"]["permissions"]}, {"deny"})
        for name, agent in plain["agents"].items():
            self.assertEqual(config["agents"][name], agent)
        self.assertIn("is current", self.install())
        self.args.development = False
        self.assertIn("is current", self.install())

    def test_development_keeps_a_team_the_user_made(self):
        self.args.development = True
        team = {"specialists": [{"id": "dev", "agent": "my-dev", "writes": True, "instructions": "i", "when": "w"},
                                {"id": "checker", "agent": "alg-v2-checker", "kind": "checker", "instructions": "i", "when": "w"}],
                "development": {"verifyAttempts": 5}}

        def configured():
            raw = json.dumps({"agents": {"my-dev": {"mode": "subagent"}}, "plugins": [
                {"package": "opencode-alg-v2-preview@0.1.0", "options": {"team": team}}]})
            return self.config(raw.encode())

        path = configured()
        self.install()
        kept = load(path)["plugins"][0]["options"]["team"]
        self.assertEqual((kept["specialists"], kept["development"]), (team["specialists"], team["development"]))
        self.assertNotIn("alg-v2-implementer", load(path)["agents"])
        for change, message in ((lambda: team["specialists"][0].update(id="implementer", writes=False), "name 'implementer' is taken"),
                                (lambda: team.update(specialists=team["specialists"][:1]) or team["specialists"][0].update(writes=True), "needs a checker")):
            change()
            path = configured()
            before = path.read_bytes()
            with self.assertRaisesRegex(installer.InstallError, message):
                self.install()
            self.assertEqual(path.read_bytes(), before)

    def test_graph_recovery_is_an_explicit_choice(self):
        self.args.graph_recovery = True
        with self.assertRaisesRegex(installer.InstallError, "--evidence-tool"):
            self.install()
        self.args.graph_recovery = False
        self.install()
        path = self.config_dir / "opencode.json"
        self.args.graph_recovery, self.args.evidence_tool = True, "sources_read"
        output = self.install()
        self.assertIn("on: graph memory\n", output)
        self.assertIn("on: graph recovery", output)
        options = load(path)["plugins"][0]["options"]
        self.assertEqual(options["readOnlyEvidenceTools"], ["sources_read"])
        self.assertTrue(options["readOnlyCacheSourceBytes"] and options["graphRecovery"])
        self.assertIn("is current", self.install())
        before = path.read_bytes()
        path.write_bytes(before.replace(b'"graphRecovery": true', b'"graphRecovery": false'))
        with self.assertRaisesRegex(installer.InstallError, "--graph-recovery conflicts"):
            self.install()
        path.write_bytes(before)
        self.args.evidence_tool = "another_reader"
        with self.assertRaisesRegex(installer.InstallError, "would change the existing readOnlyEvidenceTools"):
            self.install()

    def test_files_dropped_by_an_import_are_named_with_the_remedy(self):
        (self.dist / "activity.ts").unlink()
        (self.dist / "index.js").unlink()
        with self.assertRaisesRegex(installer.InstallError, r"lacks dist/index\.js, dist/activity\.ts\. .*release ZIP"):
            self.install()

    @unittest.skipUnless(shutil.which("git"), "Git")
    def test_package_survives_an_import_that_ignores_dist(self):
        site = self.base / "site"
        package = site / "packages" / "v2-preview"
        shutil.copytree(self.runtime, package / "offline")
        shutil.copy(REPO / "packages" / "v2-preview" / ".gitignore", package)
        (package / "dist").mkdir()
        (package / "dist" / "scratch.js").write_text("", encoding="utf-8")
        (site / ".gitignore").write_text("dist/\n**/dist/\n*.js\n", encoding="utf-8")
        for command in (["init", "--quiet"], ["add", "--all"]):
            subprocess.run(["git", *command], cwd=site, check=True, stderr=subprocess.DEVNULL)
        tracked = subprocess.run(["git", "ls-files"], cwd=site, check=True, stdout=subprocess.PIPE, text=True).stdout.split()
        self.assertEqual({name for name in tracked if "dist" in name},
                         {f"packages/v2-preview/offline/dist/{name}" for name in ("index.js", "tui.tsx", "activity.ts")})

    def test_malformed_duplicate_and_colliding_config_rejected(self):
        bad_configs = [
            (b'{"plugins":{} }', "plugins array"),
            (br'{"plugins":[], "plug\u0069ns":[]}', "Duplicate property"),
            (b'{"plugins":[}', "Expected a JSON value"),
            (b'{"agents":{"orchestrator":{"mode":"subagent"}}}', "unavailable as a primary"),
        ]
        for raw, message in bad_configs:
            with self.subTest(raw=raw):
                path = self.config(raw)
                with self.assertRaisesRegex(installer.InstallError, message):
                    self.install()
                self.assertEqual(path.read_bytes(), raw)
                self.assertFalse(self.data.exists())
                self.assertEqual(list(self.config_dir.glob("*.alg-v2-backup-*")), [])

    def test_verifier_failure_or_changed_bundle_does_not_install(self):
        self.verifier.write_text("raise SystemExit(5)\n", encoding="utf-8")
        with self.assertRaisesRegex(installer.InstallError, "verification failed"):
            self.install()
        self.verifier.write_text(
            "from pathlib import Path\nimport sys\n(Path(sys.argv[1]) / 'dist' / 'index.js').write_bytes(b'changed')\n",
            encoding="utf-8",
        )
        with self.assertRaisesRegex(installer.InstallError, "changed during verification"):
            self.install()
        self.assertFalse(self.config_dir.parent.exists())
        self.assertFalse(self.data.exists())

    def test_existing_release_and_backup_collisions_are_never_overwritten(self):
        self.destination().mkdir(parents=True)
        sentinel = self.destination() / "unrelated"
        sentinel.write_bytes(b"keep")
        with self.assertRaisesRegex(installer.InstallError, "Conflicting contents"):
            self.install()
        self.assertEqual(sentinel.read_bytes(), b"keep")
        shutil.rmtree(self.destination())
        path = self.config(b"{}\n")
        backup = installer.backup_path(path, path.read_bytes())
        backup.write_bytes(b"unrelated backup")
        with self.assertRaisesRegex(installer.InstallError, "backup path is occupied"):
            self.install()
        self.assertEqual(backup.read_bytes(), b"unrelated backup")
        self.assertEqual(path.read_bytes(), b"{}\n")
        self.assertFalse(self.destination().exists())

    def test_detects_config_edit_during_copy(self):
        path = self.config(b"{}\n")
        original_install = installer.install_release

        def raced_copy(*args):
            original_install(*args)
            path.write_bytes(b'{"model":"user-selected"}\n')

        with patch.object(installer, "install_release", side_effect=raced_copy):
            with self.assertRaisesRegex(installer.InstallError, "config changed during installation"):
                self.install()
        self.assertEqual(path.read_bytes(), b'{"model":"user-selected"}\n')
        self.assertEqual(list(self.config_dir.glob("*.alg-v2-backup-*")), [])
        self.install()
        self.assertEqual(load(path)["model"], "user-selected")

    def test_overrides_select_a_user_config_or_fail_closed(self):
        directory = self.base / "custom config"
        with patch.dict(os.environ, {"OPENCODE_CONFIG_DIR": str(directory)}):
            self.install()
        self.assertEqual(load(directory / "opencode.json")["default_agent"], "orchestrator")
        # An installation in a site config is updated where it is.
        with patch.dict(os.environ, {"OPENCODE_CONFIG": str(directory / "opencode.json")}):
            self.assertIn("is current", self.install())
        self.assertFalse(self.config_dir.exists())
        with patch.dict(os.environ, {"OPENCODE_CONFIG_CONTENT": '{"plugins":["opencode-alg-v2-preview"]}'}):
            with self.assertRaisesRegex(installer.InstallError, "CONFIG_CONTENT registers ALG itself"):
                self.install()

    @unittest.skipUnless(os.name == "posix", "POSIX symlink and file mode checks")
    def test_symlinked_config_and_runtime_are_rejected(self):
        self.config_dir.mkdir(parents=True)
        actual = self.base / "original.json"
        actual.write_bytes(b"{}")
        alias = self.config_dir / "opencode.json"
        alias.symlink_to(actual)
        with self.assertRaisesRegex(installer.InstallError, "without links"):
            self.install()
        alias.unlink()
        (self.dist / "link").symlink_to(actual)
        with self.assertRaisesRegex(installer.InstallError, "link or special file"):
            self.install()
        self.assertEqual(actual.read_bytes(), b"{}")
        self.assertFalse(self.data.exists())

    @unittest.skipUnless(sys.platform.startswith("linux"), "Linux command and advisory locks")
    def test_shell_entry_point(self):
        scripts = self.repo / "scripts"
        shutil.copy(MODULE, scripts)
        shutil.copy(MODULE.with_name("v2_host.py"), scripts)
        launcher = scripts / "install-v2.sh"
        shutil.copy(MODULE.with_suffix(".sh"), launcher)
        binary = self.base / "opencode"
        binary.write_text('#!/bin/sh\n[ "$1" = "--version" ] && echo "opencode v2.3.0"\n', encoding="utf-8")
        binary.chmod(0o700)
        for flag in ("--dry-run", None):
            command = ["sh", str(launcher), "--opencode", str(binary)]
            if flag:
                command.append(flag)
            subprocess.run(command, cwd=self.base, check=True)
            self.assertEqual((self.config_dir / "opencode.json").is_file(), flag is None)


    @unittest.skipUnless(sys.platform.startswith("linux"), "/proc")
    def test_finds_the_openCode_that_started_it(self):
        binary = self.base / "opencode"
        shutil.copy(shutil.which("sh"), binary)
        script = (f"import importlib.util as u; s = u.spec_from_file_location('i', {str(MODULE)!r}); m = u.module_from_spec(s); "
                  "import sys; sys.modules['i'] = m; s.loader.exec_module(m); print(m.find_opencode())")
        found = subprocess.run([str(binary), "-c", '"$0" -c "$1"; exit $?', sys.executable, script],
                               stdout=subprocess.PIPE, text=True, check=True)
        self.assertEqual(found.stdout.strip(), str(binary))


class ReceiptTests(unittest.TestCase):
    def receipt(self, **sources):
        return {"version": "1", "files": {name: name for name in bundle_verifier.FILES}, "sources": sources}

    def test_mismatches_name_their_files(self):
        released = self.receipt(a="1", b="2")
        self.assertEqual(bundle_verifier.compare(released, self.receipt(a="1", b="2")), [])
        # Unzipping over an older tree leaves files the release no longer has.
        self.assertEqual(bundle_verifier.compare(released, self.receipt(a="1", b="2", old="3")), ["old"])
        for actual in (self.receipt(a="1"), self.receipt(a="1", b="edited")):
            with self.assertRaisesRegex(ValueError, "missing or differ from release 1: b\\."):
                bundle_verifier.compare(released, actual)
        damaged = self.receipt(a="1", b="2")
        damaged["files"]["dist/index.js"] = "changed"
        with self.assertRaisesRegex(ValueError, "not the released ones: dist/index.js"):
            bundle_verifier.compare(released, damaged)


class VersionTests(unittest.TestCase):
    def test_supported_stable_semver_only(self):
        supported = ("2.3.0", "2.3.2", "2.10.12", "2.3.0+local.42", "opencode v2.3.0", "v2.3.0")
        rejected = ("2.2.99", "2.3.0-beta", "2.9.1-alpha+build", "2.03.0", "3.0.0",
                    "opencode v2.3.0-beta", "opencode v3.0.0", "unknown 2.3.0")
        for version in supported + rejected:
            with self.subTest(version=version), patch.object(
                installer.subprocess, "run", return_value=SimpleNamespace(stdout=version + "\n")
            ) as probe:
                if version in supported:
                    self.assertTrue(installer.version_check("opencode").startswith("2."))
                else:
                    with self.assertRaisesRegex(installer.InstallError, "unsupported"):
                        installer.version_check("opencode")
                self.assertEqual(probe.call_args.args[0], ["opencode", "--version"])
        with patch.object(installer.subprocess, "run", return_value=SimpleNamespace(stdout="1.18.32\n")):
            with self.assertRaisesRegex(installer.InstallError, "OpenCode 1, which uses the separate ALG V1 plugin"):
                installer.version_check("opencode")


if __name__ == "__main__":
    unittest.main()
