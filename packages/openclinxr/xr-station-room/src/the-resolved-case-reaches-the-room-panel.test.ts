import type { StationContextView } from "@openclinxr/xr-station";
import { Group, Scene } from "three";
import { describe, expect, it, vi } from "vitest";
import { buildStationRoomShell } from "@openclinxr/xr-station-room";

/**
 * U7 — the room's own expectation panel reads the one resolved case.
 *
 * Known-good: the panel shows the selected case's title, chief concern
 * and vitals for built-in cases (bank lookups inside station-context).
 * Broken link: the shell built that context from the bundle id alone,
 * so an approved authored case not in the bank showed an id-mangled
 * title and "Not charted" rows in the 3D room while the side panel
 * (after step 2) showed the authored case.
 */
type StationRoomContext = Parameters<typeof buildStationRoomShell>[0];

vi.mock("@openclinxr/xr-asset-loading", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("@openclinxr/xr-asset-loading")>();
	return {
		...actual,
		addReusableExteriorPreEncounterRoom: (
			_ctx: unknown,
			scene: Scene,
			_theme: unknown,
			setAnteroom: (room: Group | null) => void,
		) => {
			const root = new Group();
			root.name = "openclinxr.reusable-pre-encounter-anteroom";
			scene.add(root);
			setAnteroom(root);
		},
	};
});

vi.mock("@openclinxr/xr-scene", () => ({
	// Empty env group (not the portal test's sentinel): the panel section
	// runs after the mount call, so the run must get past it to reach the panel.
	mountStationEnvironmentForRuntime: async () => {
		const { Group: ThreeGroup } = await import("three");
		return new ThreeGroup();
	},
	loadInfinigenEnvironmentIntoStation: vi.fn(),
}));

vi.mock("@openclinxr/xr-station", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("@openclinxr/xr-station")>();
	return {
		...actual,
		enableCaptureRendererShadowMap: vi.fn(),
		markFloorReceiveShadow: vi.fn(),
	};
});

const AUTHORED_ID = "authored_breathlessness_v1";
const resolvedCase = {
	status: "approved",
	title: "67-year-old man with acute breathlessness",
	chartInitialVitalsText: "HR 112 bpm",
	actors: [
		{
			actorId: "patient_james_okafor_v1",
			role: "patient",
			displayName: "James Okafor",
			openingUtterance: "Doctor, I have been wheezing all night",
		},
	],
};

function makeCtx(
	overrides: Partial<StationRoomContext> & { __scene: Scene },
): StationRoomContext {
	const { __scene: scene, ...rest } = overrides;
	const ctx = {
		scenarioId: () => AUTHORED_ID,
		encounterBundle: () => ({
			scenarioId: AUTHORED_ID,
			environment: {
				assetId: "e",
				blob: { blobName: `${AUTHORED_ID}-env` },
			},
		}),
		scenarioTheme: () => ({ floorColor: 0x111111 }),
		sceneObjectPrefix: () => "t",
		selectedCaptureMode: () => "normal",
		isCaptureShadowPath: () => false,
		hideRoomForCleanCapture: () => false,
		edBayVisibleCapture: () => false,
		selectedScenarioRuntimeMismatch: () => false,
		activeEnvironmentId: () => "ed_trauma_bay",
		stationInteriorLightingVariantId: () => "default",
		runtimeSceneObjectPrefix: () => "t",
		assetLoadingContext: () => ({
			clinicalPanel: () => ({}),
			shouldUseCleanSourceComparatorCapture: () => false,
			isEdBayVisibleComparatorCapture: () => true,
			selectedCaptureMode: () => "normal",
			scenarioId: () => AUTHORED_ID,
		}),
		iwsdkStationSceneObjects: {
			ambientLight: "a",
			keyLight: "k",
			floor: "f",
			environmentShell: "s",
			bed: "b",
			monitor: "m",
		},
		applyStationInteriorLightingForEnvironment: async () => ({
			rigApplied: true,
		}),
		addScenarioExpectationPanel: () => {},
		resolveEmulatorRuntimeAssetUrl: () => "",
		isDynamicGeneratedEncounterSceneMode: () => false,
		...rest,
	} as unknown as StationRoomContext;
	void scene;
	return ctx;
}

describe("the resolved case reaches the room panel (U7)", () => {
	it("the expectation panel context carries the authored title, chief concern, vitals and placeholder note", async () => {
		const scene = new Scene();
		let captured: StationContextView | undefined;
		const ctx = makeCtx({
			__scene: scene,
			resolvedScenario: () => resolvedCase,
			bundlePlaceholderMismatch: () => true,
			addScenarioExpectationPanel: (_scene: Scene, stationContext: StationContextView) => {
				captured = stationContext;
			},
		});
		// Later GLTF/env loading may fail either way; the panel section is
		// what this test pins, and it runs before those loads settle.
		await buildStationRoomShell(ctx, scene, {} as never, {} as never).catch(() => undefined);
		expect(captured?.title).toBe("67-year-old man with acute breathlessness");
		expect(captured?.chiefConcern).toBe("Doctor, I have been wheezing all night");
		expect(captured?.initialVitals).toBe("HR 112 bpm");
		expect(captured?.bundlePlaceholderNote).toBe("Room and people are placeholders for this case");
		const serialized = JSON.stringify(captured ?? {});
		expect(serialized).not.toContain("Robert Hayes");
		expect(serialized).not.toContain("chest");
	});
});
