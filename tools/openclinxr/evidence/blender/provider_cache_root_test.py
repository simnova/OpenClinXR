"""Bpy-free tests for per-file provider-cache resolution (R2 revision 2)."""

import ast
import os
import pathlib
import subprocess
import tempfile
import unittest
from unittest import mock

MATERIALIZER = pathlib.Path(__file__).with_name(
    "materialize_mpfb_humanoid_candidate.py"
)


def load_provider_cache_namespace(repo_root):
    tree = ast.parse(MATERIALIZER.read_text(encoding="utf-8"))
    names = {
        "_provider_cache_roots",
        "provider_cache_path",
        "provider_cache_glob",
        "_provider_cache_relpath",
        "mhmat_for_mhclo",
    }
    funcs = [
        node
        for node in tree.body
        if isinstance(node, ast.FunctionDef) and node.name in names
    ]
    assert {node.name for node in funcs} == names, "expected provider-cache helpers"
    namespace = {"os": os, "pathlib": pathlib, "REPO_ROOT": pathlib.Path(repo_root)}
    exec(
        compile(ast.Module(body=funcs, type_ignores=[]), str(MATERIALIZER), "exec"),
        namespace,
    )
    return namespace


def load_provider_cache_helpers(repo_root):
    namespace = load_provider_cache_namespace(repo_root)
    return namespace["provider_cache_path"], namespace["provider_cache_glob"]


def without_provider_env():
    return {
        key: value
        for key, value in os.environ.items()
        if key != "OPENCLINXR_PROVIDER_CACHE_ROOT"
    }


class ProviderCacheRootTest(unittest.TestCase):
    def test_env_absolute_file_wins(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            env_root = root / "env-cache"
            repo = root / "repo"
            rel = pathlib.Path("eyes/default/low-poly.obj")
            (env_root / rel).parent.mkdir(parents=True)
            (env_root / rel).write_text("env", encoding="utf-8")
            repo_file = repo / ".openclinxr-local/provider-cache" / rel
            repo_file.parent.mkdir(parents=True)
            repo_file.write_text("repo", encoding="utf-8")
            resolve, _glob = load_provider_cache_helpers(repo)
            with mock.patch.dict(
                os.environ, {"OPENCLINXR_PROVIDER_CACHE_ROOT": str(env_root)}
            ):
                with mock.patch.object(subprocess, "check_output", side_effect=RuntimeError):
                    self.assertEqual(resolve(rel), env_root / rel)

    def test_env_relative_refuses(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo = pathlib.Path(tmp) / "repo"
            repo.mkdir()
            resolve, glob = load_provider_cache_helpers(repo)
            with mock.patch.dict(
                os.environ, {"OPENCLINXR_PROVIDER_CACHE_ROOT": "relative/cache"}
            ):
                with self.assertRaisesRegex(RuntimeError, "must be absolute"):
                    resolve("eyes/default/low-poly.obj")
                with self.assertRaisesRegex(RuntimeError, "must be absolute"):
                    glob("eyes/default", "*.obj")

    def test_repo_local_exact_file_when_no_env(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo = pathlib.Path(tmp) / "repo"
            rel = pathlib.Path("eyes/default/low-poly.obj")
            local_file = repo / ".openclinxr-local/provider-cache" / rel
            local_file.parent.mkdir(parents=True)
            local_file.write_text("repo", encoding="utf-8")
            resolve, _glob = load_provider_cache_helpers(repo)
            with mock.patch.dict(os.environ, without_provider_env(), clear=True):
                with mock.patch.object(subprocess, "check_output", side_effect=RuntimeError):
                    self.assertEqual(resolve(rel), local_file)

    def test_git_common_dir_fallback_absolute(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            repo = root / "worktree"
            repo.mkdir()
            common_dir = root / "main/.git"
            rel = pathlib.Path("visemes/pack/targets/viseme-aa.target")
            shared_file = common_dir.parent / ".openclinxr-local/provider-cache" / rel
            shared_file.parent.mkdir(parents=True)
            shared_file.write_text("target", encoding="utf-8")
            resolve, _glob = load_provider_cache_helpers(repo)
            with mock.patch.dict(os.environ, without_provider_env(), clear=True):
                with mock.patch.object(
                    subprocess, "check_output", return_value=str(common_dir)
                ):
                    self.assertEqual(resolve(rel), shared_file)

    def test_git_common_dir_fallback_relative(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            repo = root / "worktree"
            repo.mkdir()
            rel = pathlib.Path("visemes/pack/targets/viseme-aa.target")
            shared_file = root / "main/.openclinxr-local/provider-cache" / rel
            shared_file.parent.mkdir(parents=True)
            shared_file.write_text("target", encoding="utf-8")
            resolve, _glob = load_provider_cache_helpers(repo)
            with mock.patch.dict(os.environ, without_provider_env(), clear=True):
                with mock.patch.object(
                    subprocess, "check_output", return_value="../main/.git"
                ):
                    self.assertEqual(resolve(rel), shared_file)

    def test_partial_repo_files_and_common_mhmat_resolve_per_file(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            repo = root / "worktree"
            repo.mkdir()
            common_dir = root / "main/.git"
            rel_dir = pathlib.Path(
                "garments/sources/makehuman-shirts01/toigo_basic_tucked_t-shirt"
            )
            repo_dir = repo / ".openclinxr-local/provider-cache" / rel_dir
            repo_dir.mkdir(parents=True)
            obj = repo_dir / "t_shirt_basic_tucked.obj"
            mhclo = repo_dir / "toigo_basic_tucked_t-shirt.mhclo"
            obj.write_text("tracked obj", encoding="utf-8")
            mhclo.write_text(
                "material toigo_basic_tucked_t-shirt.mhmat\n", encoding="utf-8"
            )
            common_cache_dir = (
                common_dir.parent / ".openclinxr-local/provider-cache" / rel_dir
            )
            common_cache_dir.mkdir(parents=True)
            mhmat = common_cache_dir / "toigo_basic_tucked_t-shirt.mhmat"
            mhmat.write_text("diffuseTexture shirt.png", encoding="utf-8")
            namespace = load_provider_cache_namespace(repo)
            resolve = namespace["provider_cache_path"]
            glob = namespace["provider_cache_glob"]
            with mock.patch.dict(os.environ, without_provider_env(), clear=True):
                with mock.patch.object(
                    subprocess, "check_output", return_value=str(common_dir)
                ):
                    self.assertEqual(resolve(rel_dir / obj.name), obj)
                    self.assertEqual(glob(rel_dir, "*.mhmat"), [mhmat])
                    self.assertEqual(namespace["mhmat_for_mhclo"](mhclo), mhmat)

    def test_file_miss_names_every_candidate(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            repo = root / "repo"
            repo.mkdir()
            common_dir = root / "main/.git"
            env_root = root / "env-cache"
            resolve, _glob = load_provider_cache_helpers(repo)
            rel = pathlib.Path("eyes/default/missing.obj")
            with mock.patch.dict(
                os.environ, {"OPENCLINXR_PROVIDER_CACHE_ROOT": str(env_root)}
            ):
                with mock.patch.object(
                    subprocess, "check_output", return_value=str(common_dir)
                ):
                    with self.assertRaises(RuntimeError) as ctx:
                        resolve(rel)
            message = str(ctx.exception)
            for candidate in (
                env_root / rel,
                repo / ".openclinxr-local/provider-cache" / rel,
                common_dir.parent / ".openclinxr-local/provider-cache" / rel,
            ):
                self.assertIn(str(candidate), message)

    def test_glob_miss_names_every_root(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            repo = root / "repo"
            repo.mkdir()
            common_dir = root / "main/.git"
            env_root = root / "env-cache"
            _resolve, glob = load_provider_cache_helpers(repo)
            rel_dir = pathlib.Path("garments/sources/missing")
            with mock.patch.dict(
                os.environ, {"OPENCLINXR_PROVIDER_CACHE_ROOT": str(env_root)}
            ):
                with mock.patch.object(
                    subprocess, "check_output", return_value=str(common_dir)
                ):
                    with self.assertRaises(RuntimeError) as ctx:
                        glob(rel_dir, "*.mhmat")
            message = str(ctx.exception)
            for directory in (
                env_root / rel_dir,
                repo / ".openclinxr-local/provider-cache" / rel_dir,
                common_dir.parent / ".openclinxr-local/provider-cache" / rel_dir,
            ):
                self.assertIn(str(directory), message)

    def test_relative_path_guards(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo = pathlib.Path(tmp) / "repo"
            repo.mkdir()
            resolve, glob = load_provider_cache_helpers(repo)
            with self.assertRaisesRegex(RuntimeError, "must be relative"):
                resolve("/absolute.obj")
            with self.assertRaisesRegex(RuntimeError, "must be relative"):
                resolve("../escape.obj")
            with self.assertRaisesRegex(RuntimeError, "must be relative"):
                glob("../escape", "*.mhmat")
            with self.assertRaisesRegex(RuntimeError, "glob must be relative"):
                glob("garments", "../*.mhmat")


if __name__ == "__main__":
    unittest.main()
