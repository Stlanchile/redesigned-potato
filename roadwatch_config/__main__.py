import argparse
from . import load, check_storage, live_problem
from robot_gateway import RobotConfig
from roadwatch_rag.embeddings import ApiEmbedder


def main():
    parser = argparse.ArgumentParser(
        description="Validate local RoadWatch deployment settings"
    )
    parser.add_argument("command", choices=["check"])
    parser.parse_args()
    try:
        settings = load()
        RobotConfig.from_env(settings)
        ApiEmbedder.from_env(settings)
        check_storage(settings)
        reason = live_problem(settings)
    except (ValueError, OSError, ImportError) as exc:
        parser.exit(1, f"Configuration check failed: {exc}\n")
    print(
        f"profile={settings.profile} authentication={settings['security.mode']} live={reason or 'enabled'}"
    )
    return int(bool(reason and settings["swarm.enabled"]))


if __name__ == "__main__":
    raise SystemExit(main())
