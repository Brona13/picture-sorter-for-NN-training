"""The small pictures a DS collection carries (``AvatarImage``): one for the collection and one for every dataset.

The user sets them on the Models page. Whatever comes in (a photo, a screenshot, a clipboard picture; PNG, JPEG, WebP, BMP, GIF) is cut to
the shape DS has and made small: the collection's picture is a PNG of 109 x 72, a dataset's is a JPEG of 200 x 200 (the sizes of a real
DS export, see ``ds_assets``). They are kept as base64 text, which is also what the DS file holds. Without one the placeholders of
``ds_assets`` are written.
"""
from __future__ import annotations

import base64
import binascii
import io

import ds_assets

COLLECTION = "collection"
DATASET = "dataset"
SIZES = {COLLECTION: (109, 72), DATASET: (200, 200)}
MAX_BYTES = 20 * 1024 * 1024


class ThumbError(ValueError):
    """The picture cannot be used; the message says why."""


def _kind(kind: str) -> str:
    if kind not in SIZES:
        raise ThumbError("The thumbnail is for a collection or a dataset.")
    return kind


def make(data: bytes, kind: str) -> str:
    """The picture ``data`` as the thumbnail of ``kind``: centred, cut to the shape and scaled down, as base64 text."""
    from PIL import Image, ImageOps  # noqa: PLC0415

    kind = _kind(kind)
    if not data:
        raise ThumbError("The picture is empty.")
    if len(data) > MAX_BYTES:
        raise ThumbError("The picture is larger than 20 MB.")
    try:
        with Image.open(io.BytesIO(data)) as im:
            im = ImageOps.exif_transpose(im)
            if im.mode in ("RGBA", "LA", "P"):  # transparent parts become white, as a logo on a list would show them
                im = im.convert("RGBA")
                flat = Image.new("RGB", im.size, "white")
                flat.paste(im, mask=im.getchannel("A"))
                im = flat
            im = ImageOps.fit(im.convert("RGB"), SIZES[kind], Image.LANCZOS)
    except ThumbError:
        raise
    except Exception:  # noqa: BLE001 - anything PIL cannot read is "not a picture" for the user
        raise ThumbError("That is not a picture I can read (use PNG, JPEG, WebP, BMP or GIF).") from None
    out = io.BytesIO()
    if kind == COLLECTION:
        im.save(out, "PNG")
    else:
        im.save(out, "JPEG", quality=88)
    return base64.b64encode(out.getvalue()).decode("ascii")


def clean(value: object, kind: str) -> str:
    """A stored thumbnail as it is kept: ``""`` for none (the placeholder), else base64 text of a readable picture of the right size."""
    kind = _kind(kind)
    if value is None or value == "":
        return ""
    if not isinstance(value, str):
        raise ThumbError("The thumbnail is not base64 text.")
    try:
        raw = base64.b64decode(value, validate=True)
    except (binascii.Error, ValueError):
        raise ThumbError("The thumbnail is not base64 text.") from None
    from PIL import Image  # noqa: PLC0415

    try:
        with Image.open(io.BytesIO(raw)) as im:
            same = im.size == SIZES[kind]
    except Exception:  # noqa: BLE001
        raise ThumbError("The thumbnail is not a readable picture.") from None
    return value if same else make(raw, kind)


def placeholder(kind: str) -> str:
    """The base64 text of the placeholder DS files have when the user set none."""
    return ds_assets.AVATAR_PNG if _kind(kind) == COLLECTION else ds_assets.AVATAR_JPEG


def mime(kind: str) -> str:
    return "image/png" if _kind(kind) == COLLECTION else "image/jpeg"
