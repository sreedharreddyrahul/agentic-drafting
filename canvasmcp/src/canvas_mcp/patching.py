"""Pure, stateless wrappers around diff-match-patch.

Every function takes inputs and returns outputs; nothing here touches the
database or holds state. Keeping patch logic isolated makes it unit-testable
and reusable independently of the store.
"""

from diff_match_patch import diff_match_patch

_dmp = diff_match_patch()


def make_patch(text1: str, text2: str) -> str:
    """Return a serialized patchset that transforms text1 into text2."""
    return _dmp.patch_toText(_dmp.patch_make(text1, text2))


def apply_patch(text: str, patch_text: str) -> tuple[str, list[bool]]:
    """Apply a serialized patchset to `text`.

    Returns (new_text, per_hunk_success). Application is best-effort
    (diff-match-patch tolerates context drift); a hunk is "successful" only
    when the library reports it as cleanly matched.
    """
    patches = _dmp.patch_fromText(patch_text)
    return _dmp.patch_apply(patches, text)


def diff(text1: str, text2: str) -> str:
    """Return the patchset between two texts (read-only alias of make_patch)."""
    return make_patch(text1, text2)