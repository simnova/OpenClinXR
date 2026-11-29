export const humanoidLodStudioPath = "/?humanoidLod=1";
export const humanoidLodEvidencePrefix = "/__humanoid-lod/";

export async function renderHumanoidLodEvidence(app: HTMLElement): Promise<void> {
  const viewer = humanoidLodEvidencePrefix + "inspect.html";
  let available = false;
  try {
    const response = await fetch(viewer, { method: "HEAD" });
    available = response.ok && response.headers.get("content-type")?.startsWith("text/html") === true;
  } catch {
    // Keep a way back to the Studio when the local verification run is unavailable.
  }

  document.title = "Humanoid LOD Evidence · OpenClinXR";
  app.innerHTML = `
    <main class="cagematch-report-shell">
      <header class="cagematch-report-hero">
        <nav class="report-nav"><a href="/">Model Vetting Studio</a></nav>
        <h1>Humanoid LOD evidence</h1>
        ${available ? `
          <p class="lede">Compare the full-detail actor with the measured candidate at the same distance, camera, lighting and pose.</p>
          <nav class="report-nav" aria-label="Evidence files">
            <a href="${humanoidLodEvidencePrefix}contact-sheet.png">Open contact sheet</a>
            <a href="${humanoidLodEvidencePrefix}results.json">Open measurements</a>
          </nav>
        ` : "<p>The local verification report is missing. Run the humanoid LOD station verification and reload this page.</p>"}
      </header>
      ${available ? `<iframe class="humanoid-lod-inspector" src="${viewer}"
        title="Humanoid LOD comparison" sandbox="allow-scripts"></iframe>` : ""}
    </main>
  `;
}
