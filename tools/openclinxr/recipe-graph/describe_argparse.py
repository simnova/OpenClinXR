#!/usr/bin/env python3
"""Describe a station tool's command-line parameters from its own argparse parser.

  mise exec -- python3 tools/openclinxr/recipe-graph/describe_argparse.py <tool.py>

Runs <tool.py> as __main__ with ArgumentParser.parse_args/parse_known_args patched:
the first parse call prints the parser's actions as JSON on stdout and exits 0, so
the tool's own body never runs. Blender modules (bpy, bmesh, mathutils, ...) are
stubbed so Blender-only tools can be described under plain Python. This is the
single source of a recipe step's parameter schema: nothing re-declares the flags.
"""
from __future__ import annotations

import argparse
import hashlib
import importlib.abc
import importlib.machinery
import json
import runpy
import sys
import types
from pathlib import Path

STUB_ROOTS = {"bpy", "bmesh", "mathutils", "addon_utils", "bpy_extras", "gpu", "gpu_extras", "bl_math", "idprop"}


class _Stub(types.ModuleType):
    def __getattr__(self, name: str):  # any attribute is another stub (classes, functions, submodules)
        if name.startswith("__"):
            raise AttributeError(name)
        child = _Stub(f"{self.__name__}.{name}")
        setattr(self, name, child)
        return child

    def __call__(self, *a, **k):
        return _Stub(f"{self.__name__}()")

    def __mro_entries__(self, bases):  # allows `class X(bpy.types.Operator)`
        return (object,)

    def __iter__(self):
        return iter(())


class _StubFinder(importlib.abc.MetaPathFinder, importlib.abc.Loader):
    def find_spec(self, fullname, path, target=None):
        if fullname.split(".")[0] in STUB_ROOTS:
            return importlib.machinery.ModuleSpec(fullname, self, is_package=True)
        return None

    def create_module(self, spec):
        mod = _Stub(spec.name)
        mod.__path__ = []
        return mod

    def exec_module(self, module):
        return None


def _jsonable(v):
    if v is None or isinstance(v, (bool, int, float, str)):
        return v
    if isinstance(v, (list, tuple)):
        return [_jsonable(x) for x in v]
    if isinstance(v, Path):
        return str(v)
    return repr(v)


def _jsonable_dict(d: dict) -> dict:
    return {str(k): _jsonable(v) for k, v in d.items()}


def _type_name(action: argparse.Action) -> str:
    if isinstance(action, (argparse._StoreTrueAction, argparse._StoreFalseAction)):
        return "boolean"
    if isinstance(action, argparse._CountAction):
        return "integer"
    t = action.type
    if t is int:
        return "integer"
    if t is float:
        return "number"
    if t is Path or getattr(t, "__name__", "") in ("Path", "PosixPath"):
        return "path"
    if action.choices is not None:
        return "enum"
    if t is None or t is str:
        return "string"
    return getattr(t, "__name__", "string")


def describe(parser: argparse.ArgumentParser) -> list[dict]:
    out = []
    for a in parser._actions:
        if isinstance(a, (argparse._HelpAction, argparse._VersionAction)):
            continue
        out.append({
            "dest": a.dest,
            "flags": list(a.option_strings),
            "positional": not a.option_strings,
            "type": _type_name(a),
            "required": bool(a.required) if a.option_strings else a.nargs not in ("?", "*"),
            "default": _jsonable(a.default),
            "choices": _jsonable(list(a.choices)) if a.choices is not None else None,
            "nargs": _jsonable(a.nargs),
            "repeatable": isinstance(a, argparse._AppendAction),
            "help": a.help if isinstance(a.help, str) else None,
        })
    return out


class _Described(BaseException):
    pass


def main() -> None:
    if len(sys.argv) != 2:
        print("usage: describe_argparse.py <tool.py>", file=sys.stderr)
        sys.exit(2)
    tool = Path(sys.argv[1]).resolve()
    sha = hashlib.sha256(tool.read_bytes()).hexdigest()
    result: dict = {}

    def capture(self, *a, **k):
        result["args"] = describe(self)
        result["description"] = self.description
        # Default tables the tool resolves per reference (e.g. LOWER_GARMENT_BY_REFERENCE)
        # or per output stem (e.g. LOWER_GARMENT_BY_OUTPUT_STEM): read from the tool's
        # own module globals, the frame that defined main(). Values always come from
        # the tool: never re-declared here or in TS.
        frame = sys._getframe(1)
        while frame is not None and frame.f_globals.get("__file__") != str(tool):
            frame = frame.f_back
        if frame is not None:
            tables = {k: _jsonable_dict(v) for k, v in frame.f_globals.items()
                      if k.isupper() and (k.endswith("_BY_REFERENCE") or k.endswith("_BY_OUTPUT_STEM")
                                          or k in ("GARMENTS_BY_FILE", "GARMENT_FIT_OK")) and isinstance(v, dict)}
            if tables:
                result["tables"] = tables
        raise _Described()

    argparse.ArgumentParser.parse_args = capture  # type: ignore[method-assign]
    argparse.ArgumentParser.parse_known_args = capture  # type: ignore[method-assign]
    sys.meta_path.insert(0, _StubFinder())
    sys.argv = [str(tool)]
    sys.path.insert(0, str(tool.parent))
    try:
        runpy.run_path(str(tool), run_name="__main__")
    except _Described:
        pass
    except SystemExit as e:
        if "args" not in result:
            print(f"describe_argparse: {tool} exited ({e.code}) before parsing arguments", file=sys.stderr)
            sys.exit(3)
    if "args" not in result:
        print(f"describe_argparse: {tool} never called parse_args", file=sys.stderr)
        sys.exit(3)
    print(json.dumps({"schema": "openclinxr.recipe-argparse.v1", "tool": str(tool), "toolSha256": sha, **result}))


if __name__ == "__main__":
    main()
