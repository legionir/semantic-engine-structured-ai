"""Recognize explicit Unicode text encodings without guessing or replacement characters."""
from codecs import (BOM_UTF8, BOM_UTF16_BE, BOM_UTF16_LE, BOM_UTF32_BE,
                    BOM_UTF32_LE, getincrementaldecoder)
from dataclasses import dataclass


@dataclass(frozen=True)
class TextEncoding:
    label: str
    codec: str
    signature: bytes


UTF8 = TextEncoding('UTF-8', 'utf-8', b'')
MARKED = (TextEncoding('UTF-8 (BOM)', 'utf-8', BOM_UTF8),
          TextEncoding('UTF-16 LE (BOM)', 'utf-16-le', BOM_UTF16_LE),
          TextEncoding('UTF-16 BE (BOM)', 'utf-16-be', BOM_UTF16_BE))
INVALID = 'Choose valid UTF-8 text or UTF-16 text with a byte-order mark. NUL characters are not supported.'


def decode_text(payload, *, complete=True):
    if payload.startswith((BOM_UTF32_BE, BOM_UTF32_LE)):
        raise ValueError(INVALID)
    encoding = next((item for item in MARKED if payload.startswith(item.signature)), UTF8)
    try:
        decoder = getincrementaldecoder(encoding.codec)('strict')
        text = decoder.decode(payload[len(encoding.signature):], final=complete)
    except UnicodeError:
        raise ValueError(INVALID) from None
    if '\x00' in text:
        raise ValueError(INVALID)
    return text, encoding


def encode_text(text, encoding):
    if '\x00' in text:
        raise ValueError('Remove NUL characters before saving this text.')
    if encoding == UTF8 and text.startswith('\ufeff'):
        raise ValueError('Remove the leading byte-order mark character to keep this file as UTF-8 without a mark.')
    try:
        return encoding.signature + text.encode(encoding.codec, errors='strict')
    except UnicodeError:
        raise ValueError('The draft contains invalid Unicode characters.') from None
