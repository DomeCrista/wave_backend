import re


_INTEGRITY_FIELD = re.compile(
    r"CHECKSUM|CHKSUM|CRC|COUNTER|COMPTEUR|(?:^|_)ctESP\b",
    re.IGNORECASE,
)


def is_integrity_field(signal_name: str, comment: str = "") -> bool:
    """Identify integrity/ordering fields without altering their raw frame."""
    return _INTEGRITY_FIELD.search(f"{signal_name} {comment}") is not None
