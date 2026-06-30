"""Minimal ULID generator (dependency-free).

ULID = 128-bit id = 48-bit millisecond timestamp + 80-bit randomness,
encoded as 26 Crockford base32 chars. Sortable by time across distinct
milliseconds, giving human-readable near-chronological ids for the trail.
Exact chronological ordering of revisions is handled by the store via SQLite's
insertion `rowid` (same-millisecond ULIDs fall back to randomness and are not
reliably ordered by their string form).

Spec: https://github.com/ulid/javascript (mirrored by python-ulid).
"""

import os
import time

# Crockford base32 alphabet (excludes I, L, O, U to avoid ambiguity).
_CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"


def _b32_encode(data: bytes) -> str:
    n = int.from_bytes(data, "big")
    chars = []
    for _ in range(26):
        chars.append(_CROCKFORD[n & 31])
        n >>= 5
    return "".join(reversed(chars))


def ulid() -> str:
    """Return a new ULID string (26 chars)."""
    ms = int(time.time() * 1000)
    rand = os.urandom(10)  # 80 bits of randomness
    return _b32_encode(ms.to_bytes(6, "big") + rand)