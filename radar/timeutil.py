from datetime import datetime, timedelta, timezone

# Shanghai has used UTC+08:00 throughout the supported monitoring period.
SHANGHAI = timezone(timedelta(hours=8), "Asia/Shanghai")


def now():
    return datetime.now(SHANGHAI)


def stamp(value=None):
    return (value or now()).astimezone(SHANGHAI).isoformat(timespec="seconds")


def parse(value):
    dt = datetime.fromisoformat(value)
    return dt.replace(tzinfo=SHANGHAI) if dt.tzinfo is None else dt.astimezone(SHANGHAI)


def next_boundary(dt, minutes):
    """Natural wall-clock intervals, anchored to Shanghai midnight."""
    start = dt.replace(hour=0, minute=0, second=0, microsecond=0)
    elapsed = (dt - start).total_seconds()
    return start + timedelta(minutes=(int(elapsed // (minutes * 60)) + 1) * minutes)
