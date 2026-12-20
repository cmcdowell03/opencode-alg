# Installing or updating ALG from this folder

Follow this whenever the user asks to install, update, repair or check this
plugin, however briefly they put it ("look at the repo and update the
plugin"). Run one command as the user who runs OpenCode. Replace the path
with the absolute path of the folder that holds this file.

```bash
bash "/absolute/path/to/this/folder/scripts/install-v2.sh"
```

It needs no network and takes about ten seconds. It finds the OpenCode in use
and any existing ALG installation, tries the new setup in a separate throwaway
OpenCode, replaces the plugin, adds the parts that are missing and keeps every
setting the user made. It changes the config only after that trial, leaves a
backup beside it, and is safe to run again.

- **Add no options.** Those in `--help` are for things the user asks for in
  words, such as making Orchestrator the default agent of an installation
  that uses another one (`--orchestrator`), or having ALG build software
  (`--development`, which adds a worker that edits files and runs commands).
- **Use the folder as it is.** Pull or change it only if the user asks.
- **When it succeeds,** tell the user the version line, the owner, what was
  `added`, the backup, the server SHA-256, each feature that is `off`,
  `idle` or `blocked`, and the `Next` line. If there is a `Needs attention`
  section, pass on every item and ask before acting on one. If graph memory
  is `idle`, ask whether the site has a reader tool for its records. Leave
  the restart to the user.
- **When it says the version is current** and the user expected a newer one,
  tell them this folder has not received the newer release.
- **When it fails,** the OpenCode config is unchanged. Tell the user what the
  message says. It names the file and the remedy. Do not work around it with
  downloads, the other installers in this repository, or edits to the
  bundle, credentials or permissions.

OpenCode 1.x can run only the legacy V1 plugin at the repository root. The
command says so and stops. Then follow the
[V1 runbook](docs/agent-install-upgrade-runbook.md).

After the restart, the user can ask the owner for ALG diagnostics. Call
`alg_investigation` with `{"action":"diagnostics"}` and compare
`runtimeSha256` with the server SHA-256 that the command printed. Installing
needs no data queries or paid test runs. Details are in the
[Linux guide](packages/v2-preview/README.md#linux-install-and-update).

# Working on this repository

The V2 plugin in `packages/v2-preview` is the main product. Put new features
there. The V1 plugin at the repository root, for OpenCode 1.x, is legacy: fix
what breaks in it, but add nothing unless the user asks for V1 by name.
