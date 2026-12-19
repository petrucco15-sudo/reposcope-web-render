"""Linux compatibility wrapper delegating to the cross-platform entry point."""
from main import main


if __name__ == "__main__":
    raise SystemExit(main())
