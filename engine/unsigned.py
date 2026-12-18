"""Build a separate, non-incremental PDF after the user opts out of signatures."""

from io import BytesIO

from pypdf import PdfReader, PdfWriter
from pypdf.generic import ArrayObject, DictionaryObject, NullObject


def _get(node, key):
    return node[key] if key in node else None


def _signature(value):
    return isinstance(value, DictionaryObject) and (
        value.get("/Type") in ("/Sig", "/DocTimeStamp")
        or ("/ByteRange" in value and "/Contents" in value)
    )


def _strip_signatures(writer):
    root = writer.root_object
    form = _get(root, "/AcroForm")
    if form is not None and "/XFA" in form:
        raise ValueError("XFA forms cannot be converted to an unsigned copy.")

    # Work on the cloned object graph. A signature can be a combined field
    # and widget, or a parent with several widgets on different pages.
    removed = set()
    visiting = set()
    signed = False

    def mark(field, inherited=False):
        nonlocal signed
        key = id(field)
        if key in removed:
            return True
        if key in visiting or not isinstance(field, DictionaryObject):
            raise ValueError("The PDF has a malformed form field tree.")
        visiting.add(key)
        value = _get(field, "/V")
        remove = inherited or field.get("/FT") == "/Sig" or _signature(value)
        if remove and value is not None and not isinstance(value, NullObject):
            if not isinstance(value, DictionaryObject):
                raise ValueError("The PDF contains an unsupported signature field.")
            signed = True
            removed.add(id(value))
        children = _get(field, "/Kids")
        if children:
            decisions = [mark(child.get_object(), remove) for child in children]
            # Remove a now-empty grouping parent, never another field type.
            if all(decisions) and "/FT" not in field:
                remove = True
        if remove:
            removed.add(key)
        visiting.remove(key)
        return remove

    if form is not None:
        for ref in _get(form, "/Fields") or []:
            mark(ref.get_object())
        form.pop("/SigFlags", None)

    for page in writer.pages:
        for ref in _get(page, "/Annots") or []:
            annot = ref.get_object()
            if not isinstance(annot, DictionaryObject) or annot.get("/Subtype") != "/Widget":
                continue
            # Some writers repeat a direct field dictionary in /Annots or
            # reference only its parent instead of using the parent's /Kids.
            parent = _get(annot, "/Parent")
            if id(parent) in removed or mark(annot):
                removed.add(id(annot))

    permissions = _get(root, "/Perms")
    if permissions is not None:
        for name in ("/DocMDP", "/UR", "/UR3"):
            entry = _get(permissions, name)
            if entry is not None:
                if not _signature(entry) and id(entry) not in removed:
                    raise ValueError("The PDF contains unsupported document permissions.")
                signed = True
                removed.add(id(entry))
                permissions.pop(name)
        if permissions:
            raise ValueError("The PDF contains unsupported document permissions.")
        root.pop("/Perms")
    if not signed:
        raise ValueError("This PDF has no digital signature to remove.")
    root.pop("/DSS", None)

    def discard(obj):
        if id(obj) in removed or _signature(obj):
            return True
        return (isinstance(obj, DictionaryObject) and obj.get("/Type") == "/OBJR"
                and id(_get(obj, "/Obj")) in removed)

    # Widgets can also be referenced from /CO, tags or annotation replies.
    # Drop those references before collecting unreachable appearances and data.
    pending = [root]
    seen = set()
    while pending:
        obj = pending.pop()
        if id(obj) in seen:
            continue
        seen.add(id(obj))
        if isinstance(obj, DictionaryObject):
            for key, ref in list(obj.items()):
                child = ref.get_object()
                if discard(child):
                    obj.pop(key)
                elif isinstance(child, (ArrayObject, DictionaryObject)):
                    pending.append(child)
        elif isinstance(obj, ArrayObject):
            retained = []
            for ref in obj:
                child = ref.get_object()
                if not discard(child):
                    retained.append(ref)
                    if isinstance(child, (ArrayObject, DictionaryObject)):
                        pending.append(child)
            if len(retained) != len(obj):
                obj[:] = retained

    if form is not None and not _get(form, "/Fields"):
        root.pop("/AcroForm", None)
    for page in writer.pages:
        if not _get(page, "/Annots"):
            page.pop("/Annots", None)


def unsigned_copy(source: bytes) -> bytes:
    """Return new PDF bytes without active digital signatures or prior revisions."""
    try:
        reader = PdfReader(BytesIO(source))
        if reader.is_encrypted:
            raise ValueError("Protected PDFs cannot be converted to an unsigned copy.")
        writer = PdfWriter(clone_from=reader)
        _strip_signatures(writer)
        writer.compress_identical_objects(remove_duplicates=False, remove_unreferenced=True)
        output = BytesIO()
        writer.write(output)
        return output.getvalue()
    except ValueError:
        raise
    except Exception as error:
        raise ValueError("Unable to create a safe unsigned copy of this PDF.") from error
