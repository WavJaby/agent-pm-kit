# Migrations

One file per release change that must touch user data: `<version>_<slug>.py`. Contract and runner: `tools/migrate.py` docstring. Session start lists pending ones to the PM once per plugin version and migration set: `global` ones once per host, `project` ones once per project root (`lib/migrations.mjs`).
