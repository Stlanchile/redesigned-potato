# RoadWatch development

Start from an agreed full main commit on a short-lived task/<lane>/<description> branch in a dedicated worktree. Record the base, sole writer, owned paths, reserved ports and shared contract dependencies. Coordinate shared refs, repository configuration and cross-lane changes with the integration owner. Review intervening main changes, merge without rewriting history and rerun affected checks before integration.

Follow [the development guide](docs/development.md). Use scripts.isolated_dev with separate dependencies, build output, browser profile, credentials, evidence, knowledge, checkpoints and evaluation output per worktree. Use synthetic fixtures and loopback services only. Keep secrets, operational data and signing keys out of CI. Preserve authorization, provenance, transactions, serialized checkpoint IDs and the import directions tested by test_architecture.

One designated owner coordinates API schema, examples and coverage. Land provider, mock and consumer changes together. Run `.venv/bin/python -m scripts.check --changed main` for local feedback and `.venv/bin/python -m scripts.check --all` for shared changes and integration. Set ELECTRON_ARCHIVE as documented. For robot_gateway.py and evidence_store.py run `--module evidence`. Keep device capabilities read-only and retain human confirmation.

Obtain explicit authorization for commits, publication, merges and releases. Preserve X.509/GPGSM signing conventions. Never change branch protections as part of a task.
