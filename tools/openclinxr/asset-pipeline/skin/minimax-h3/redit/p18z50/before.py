"""Write HEAD's Kevin GLB (133.5 px iris) beside this file for the before grade capture."""
import pathlib
import subprocess

out = pathlib.Path(__file__).with_name("kevin-before.glb")
out.write_bytes(subprocess.run(["git", "show", "HEAD:apps/ui-xr/public/generated-humanoids/mpfb-peds-nurse-kevin.glb"],
                               capture_output=True, check=True).stdout)
print(out, out.stat().st_size)
