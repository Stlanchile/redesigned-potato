"""UTC wire timestamps shared by domain packages."""
import re
from datetime import datetime, timezone


def utc_now():
    return datetime.now(timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')


def timestamp(value):
    """Exact nanoseconds, including sub-microsecond acquisition times."""
    if not isinstance(value, str):
        raise ValueError("invalid spatial data")
    match = re.fullmatch(r'(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,9}))?Z', value)
    if not match:
        raise ValueError("invalid spatial data")
    seconds = datetime.fromisoformat(match[1]).replace(tzinfo=timezone.utc).timestamp()
    return int(seconds) * 10**9 + int((match[2] or '').ljust(9, '0'))
