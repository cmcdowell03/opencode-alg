# Installing ALG from this folder

When the user asks to install or update ALG for OpenCode 2 on Linux, use
the repository folder they supplied. The repository root also contains a
separate V1 plugin. The Linux V2 installer takes its package directly from
this checkout and works without a network connection.

1. Set `repo` to the absolute path containing this file. Confirm that
   `opencode --version` reports a stable 2.x release from 2.3.0 onward.
2. For an Orchestrator installation, run the following as the user who
   runs OpenCode, from any working directory.

   ```bash
   bash "$repo/scripts/install-v2.sh" --orchestrator --dry-run
   bash "$repo/scripts/install-v2.sh" --orchestrator
   ```

   For a package-only update that keeps the existing owner and default
   agent, omit `--orchestrator` from both commands. If the user specified a
   binary, pass the same `--opencode /absolute/path/to/opencode` to both.
3. Stop on a failed check. Report the specific conflict or missing file.
   Do not bypass verification, fetch packages, change credentials or
   permission policies, or edit the runtime to get past a check.
4. Report the version, server SHA-256, selected owner and config path.
   Leave the installing session running. Tell the user to restart the
   OpenCode server and TUI when ready, then open a fresh Orchestrator
   session. Old sessions keep their original ownership.

After restart, an explicit request for ALG diagnostics can be answered by
calling `alg_investigation` with `{"action":"diagnostics"}` in the owner
session and comparing `runtimeSha256` with the installer output. No data
queries or paid test runs are needed to install. See the
[Linux guide](packages/v2-preview/README.md#linux-install-and-update).
