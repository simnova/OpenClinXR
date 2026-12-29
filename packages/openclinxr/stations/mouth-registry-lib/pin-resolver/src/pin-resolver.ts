/**
 * Mouth-station registry pin resolution (MADR 0061 d5).
 *
 * The committed pin is resolved against the generated solver map before any
 * solve runs, so a pin mismatch never reaches a solver.
 */
import type { SolverModule } from "@openclinxr/station-mouth-objective";
import pinJson from "./pin.json" with { type: "json" };

/** Committed pin: exactly the solver id and version the registry resolves. */
export type RegistryPin = {
  /** Solver id the committed run resolves (MADR 0061 d5). */
  solverId: string;
  /** Solver version the committed run resolves (MADR 0061 d5). */
  solverVersion: string;
};

/** Committed pin the registry resolves before solving. */
export function loadPin(): RegistryPin {
  const pin = pinJson as RegistryPin;
  if (typeof pin.solverId !== "string" || typeof pin.solverVersion !== "string") {
    throw new Error("registry pin refused: pin.json must carry solverId and solverVersion strings");
  }
  return { solverId: pin.solverId, solverVersion: pin.solverVersion };
}

/**
 * Resolve the committed pin against the generated solver map.
 *
 * Fails when no mapped module carries the pinned id, and when the mapped
 * module's version differs from the pinned version. Runs before solve, so a
 * pin mismatch never reaches a solver [MADR 0061 d5].
 */
export function loadPinnedSolver(pin: RegistryPin, modules: readonly SolverModule[]): SolverModule {
  const module = modules.find((candidate) => candidate.id === pin.solverId);
  if (module === undefined) {
    throw new Error(
      `registry pin refused: solver id ${pin.solverId} is not in the generated map`,
    );
  }
  if (module.version !== pin.solverVersion) {
    throw new Error(
      `registry pin refused: solver ${pin.solverId} is at ${module.version}, pin wants ${pin.solverVersion}`,
    );
  }
  return module;
}
