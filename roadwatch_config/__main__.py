import argparse
import sqlite3

from roadwatch_rag.retrieval import readiness
from robot_gateway import RobotConfig

from roadwatch_app.readiness import live_problem
from . import check_storage, load


def main():
    parser = argparse.ArgumentParser(
        description="Validate local RoadWatch deployment settings"
    )
    parser.add_argument("command", choices=["check"])
    parser.parse_args()
    try:
        settings = load()
        RobotConfig.from_env(settings)
        knowledge = readiness(settings['rag.db_path'])
        check_storage(settings)
        reason = live_problem(settings)
    except (sqlite3.Error, ValueError, OSError, ImportError) as exc:
        parser.exit(1, f"Configuration check failed: {exc}\n")
    print(f"knowledge={knowledge['version']} ready={knowledge['ready']} guidance={knowledge['guidance']} "
          f"integrity_failures={knowledge['integrity_failures']} lexical={knowledge['lexical_synchronized']}")
    print(
        f"profile={settings.profile} authentication={settings['security.mode']} live={reason or 'enabled'}"
    )
    return int(bool(reason and settings["swarm.enabled"]))


if __name__ == "__main__":
    raise SystemExit(main())
