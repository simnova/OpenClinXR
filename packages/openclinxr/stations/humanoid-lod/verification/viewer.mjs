const labels = { w2: "W2", tara: "Tara", full: "Full detail", room: "Room GLB", regional: "Room + face region", approach: "Approach GLB" };
const css = `
  * { box-sizing:border-box }
  body { margin:0; background:#1c1a19; color:#f0eae3; font:15px/1.4 system-ui,sans-serif }
  main { max-width:1440px; margin:auto; padding:24px }
  h1 { margin:0 0 12px; font-size:32px }
  h2 { margin:22px 0 8px; font-size:18px }
  a { color:#ffcca3 }
  form { display:flex; flex-wrap:wrap; align-items:center; gap:14px; margin:15px 0 }
  select,input { font:inherit }
  label { display:inline-flex; align-items:center; gap:6px }
  figure { min-width:0; margin:0 }
  figcaption { margin-top:4px }
  img { width:100%; aspect-ratio:1; display:block; background:#6c6c6c }
  .row { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:12px }
  .wipe { position:relative; width:min(100%,1024px); aspect-ratio:1; background:#6c6c6c; overflow:hidden }
  .wipe img.alt { position:absolute; inset:0; clip-path:inset(0 calc(100% - var(--wipe,50%)) 0 0) }
  .wipe #bar { position:absolute; inset:0 auto 0 var(--wipe,50%); width:1px; background:#fff }
  [hidden] { display:none !important }
`;
const fixture = [["3in/oblique/studio/oo", "3 inches, 55°, original key, rounded vowel", "regional"],
  ["1ft/front/mirrored/blink", "1 foot, front, mirrored key, blink", "regional"],
  ["3ft/front/studio/aa", "3 feet, front, original key, open vowel", "approach"],
  ["10ft/oblique/mirrored/neutral", "10 feet, 55°, mirrored key, neutral", null]];
const sizes = [["3in","3 inches"], ["1ft","1 foot"], ["3ft","3 feet"], ["10ft","10 feet"]];

export function viewer(report, receipt, sheet = false) {
  const html = '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
    + '<title>Humanoid distance detail</title><style>' + css + '</style><main><h1>Humanoid distance detail</h1>';
  if (sheet) {
    return html + '<p>Only the treatment changes within a row. Full detail is specific to each actor.</p>'
      + Object.entries(report.actors).map(([actor, state]) => fixture.map(([key, text, candidate]) =>
        '<h2>' + labels[actor] + ' · ' + text + '</h2><div class="row">'
        + ["full", "room", ...(candidate && state.rows[candidate] ? [candidate] : [])].map(arm => {
          const row = state.rows[arm][key];
          return '<figure><img src="' + row.filename + '" alt="' + labels[arm] + '"><figcaption>' + labels[arm] + '</figcaption></figure>';
        }).join("") + '</div>').join("")).join("") + '</main>';
  }

  const choices = Object.keys(report.actors).map(id => [id, labels[id]]);
  const compact = Object.fromEntries(Object.entries(report.actors).map(([actor, state]) =>
    [actor, Object.fromEntries(Object.entries(state.rows).filter(([arm]) => arm !== "rollback").map(([arm, rows]) =>
      [arm, Object.fromEntries(Object.entries(rows).map(([key, row]) => [key,
        { src: row.filename, face: row.frameMetrics.face.meanRgb, foreground: row.frameMetrics.foreground.meanRgb }]))]))]));
  function select(id, label, items) {
    return '<label>' + label + '<select id="' + id + '">' + items.map(([key, text]) =>
      '<option value="' + key + '">' + text + '</option>').join("") + '</select></label>';
  }
  return html + '<p>Compare each actor against its own full-detail GLB.</p><form>'
    + select("actor", "Actor", choices) + select("radius", "Distance", sizes)
    + select("view", "View", [["front","Front"], ["oblique","55°"]])
    + select("light", "Key light", [["studio","Original"], ["mirrored","Mirrored"]])
    + select("pose", "Pose", [["neutral","Neutral"], ["aa","Open vowel"], ["oo","Rounded vowel"], ["blink","Blink"]])
    + select("candidate", "Wipe candidate", [["regional",labels.regional], ["room",labels.room], ["approach",labels.approach]])
    + '</form><div class="row">' + ["full", "room", "regional", "approach"].map(arm =>
      '<figure id="tile-' + arm + '"><img id="img-' + arm + '" alt="' + labels[arm] + '">'
      + '<figcaption><a id="png-' + arm + '">' + labels[arm] + '</a></figcaption></figure>').join("")
    + '</div><h2>Native-image wipe</h2><p id="stats"></p>'
    + '<label>Full detail on left<input type="range" min="0" max="100" value="50" id="slider"></label>'
    + '<div class="wipe" id="wipe"><img id="end" alt="Candidate"><img class="alt" id="start" alt="Full detail"><span id="bar"></span></div>'
    + '<p><a href="' + receipt + '">Full measurements</a></p></main>'
    + '<script>const catalog=' + JSON.stringify(compact) + ';const labels=' + JSON.stringify(labels) + `;
    const el = id => document.getElementById(id);
    function update() {
      const rows = catalog[el("actor").value];
      const key = ["radius","view","light","pose"].map(id => el(id).value).join("/");
      for (const arm of ["full","room","regional","approach"]) {
        const row = rows[arm]?.[key];
        el("tile-" + arm).hidden = !row;
        if (row) el("png-" + arm).href = el("img-" + arm).src = row.src;
      }
      for (const option of el("candidate").options) option.disabled = !rows[option.value]?.[key];
      const chosen = el("candidate").disabled ? "room" :
        rows[el("candidate").value]?.[key] ? el("candidate").value : "room";
      el("candidate").value = chosen;
      const row = rows[chosen][key];
      el("end").src = row.src;
      el("start").src = rows.full[key].src;
      el("stats").textContent = labels[chosen] + " · Mean RGB error against full detail, projected face "
        + (row.face?.toFixed(3) ?? "—") + ", visible foreground " + (row.foreground?.toFixed(3) ?? "—");
    }
    document.querySelector("form").addEventListener("change", update);
    el("slider").addEventListener("input", () => el("wipe").style.setProperty("--wipe", el("slider").value + "%"));
    update();
  </script>`;
}
