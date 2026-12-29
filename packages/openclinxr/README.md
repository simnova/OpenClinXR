# OpenClinXR Packages

Stable product packages and support packages live directly under this directory. They provide app, domain, persistence, gateway, review, runtime, asset-commons, validation, and build-governance contracts.

Support packages such as `architecture-rules`, `agent-loop`, `test-harness`, and `config-rolldown` stay here because they protect, validate, or coordinate the production system. They are not capability trials.

Experimental packages live under `packages/openclinxr/arena/`. Arena packages encode cage-match policy, evidence contracts, and spike implementations. Production apps and stable packages should not import arena packages unless an architecture rule explicitly allows a read-only policy/test exception.

## Parts that belong to one package

When a package grows an internal piece that deserves its own public interface and tests, and nothing else needs that piece, put it in a `<package>-lib/` folder beside the package:

```
packages/openclinxr/room-building/                   @openclinxr/room-building
packages/openclinxr/room-building-lib/stage-cache/   @room-building-lib/stage-cache
```

- The folder only groups parts. It has no `package.json` of its own.
- A part is named `@<package>-lib/<folder>` and is private.
- Only the owning package and its other parts may import it or list it as a dependency.
- When a second package needs a part, move it up beside its owner and give it an `@openclinxr/` name.

`public-interface-boundaries.test.ts` in architecture-rules checks all of this.
