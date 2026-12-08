const $ = (id) => document.getElementById(id);
const STORE = "outfit-swap-settings-v1";
const GARMENT_TYPES = { auto: "garment", top: "top", bottom: "bottoms", dress: "dress / full outfit", outer: "outerwear / coat" };

const state = { person: null, garment: null };

/* ---------- 设置 ---------- */
const storage = (() => {
  try { localStorage.setItem("__t", "1"); localStorage.removeItem("__t"); return localStorage; }
  catch { const m = {}; return { getItem: (k) => m[k] ?? null, setItem: (k, v) => (m[k] = v) }; }
})();
function loadSettings() {
  let saved = {};
  try { saved = JSON.parse(storage.getItem(STORE) || "{}"); } catch {}
  return { provider: "demo", promptTpl: DEFAULT_PROMPT, proxy: "", apiKey: "", ...saved };
}
let settings = loadSettings();

const FIELDS = ["provider", "apiKey", "baseUrl", "model", "size", "customUrl", "customHeaders", "customBody", "customPath", "proxy", "promptTpl"];

function fillForm() {
  const d = PROVIDER_DEFAULTS[settings.provider] || {};
  for (const f of FIELDS) {
    const v = settings[`${settings.provider}:${f}`] ?? settings[f] ?? d[f] ?? "";
    $(f).value = f === "provider" ? settings.provider : v;
  }
  toggleFields();
}
function toggleFields() {
  const p = $("provider").value;
  document.querySelectorAll("[data-for]").forEach((el) => {
    el.style.display = el.dataset.for.split(" ").includes(p) ? "" : "none";
  });
}
function saveForm() {
  const p = $("provider").value;
  settings.provider = p;
  for (const f of FIELDS) {
    if (f === "provider") continue;
    if (["promptTpl", "proxy"].includes(f)) settings[f] = $(f).value;
    else settings[`${p}:${f}`] = $(f).value;
  }
  storage.setItem(STORE, JSON.stringify(settings));
  renderLabel();
}
function currentCfg() {
  const p = settings.provider, d = PROVIDER_DEFAULTS[p] || {};
  const cfg = { provider: p, promptTpl: settings.promptTpl || DEFAULT_PROMPT, proxy: settings.proxy || "" };
  for (const f of FIELDS) if (!(f in cfg)) cfg[f] = settings[`${p}:${f}`] || d[f] || "";
  cfg.garmentType = $("garmentType").value;
  return cfg;
}
function renderLabel() {
  const cfg = currentCfg();
  $("providerLabel").textContent = PROVIDER_LABELS[cfg.provider] + (cfg.model && cfg.provider !== "demo" ? ` · ${cfg.model}` : "");
}

$("openSettings").onclick = () => { fillForm(); $("settings").showModal(); };
$("provider").onchange = () => {
  // 切换接入方式时，显示该方式已保存的值或默认值
  const p = $("provider").value, d = PROVIDER_DEFAULTS[p] || {};
  for (const f of FIELDS) {
    if (["provider", "promptTpl", "proxy"].includes(f)) continue;
    $(f).value = settings[`${p}:${f}`] ?? d[f] ?? "";
  }
  toggleFields();
};
$("settings").addEventListener("close", () => { if ($("settings").returnValue === "ok") saveForm(); });
$("resetBtn").onclick = () => {
  const p = $("provider").value, d = PROVIDER_DEFAULTS[p] || {};
  for (const f of FIELDS) if (!["provider", "apiKey"].includes(f)) $(f).value = d[f] ?? "";
  $("promptTpl").value = DEFAULT_PROMPT;
};

/* ---------- 图片输入 ---------- */
async function fileToAsset(file, isSample = false) {
  // 统一压缩到长边 1536，转 PNG/JPEG，减少接口体积
  const url = URL.createObjectURL(file);
  const img = await loadImg(url);
  const scale = Math.min(1, 1536 / Math.max(img.naturalWidth, img.naturalHeight));
  const c = document.createElement("canvas");
  c.width = Math.round(img.naturalWidth * scale); c.height = Math.round(img.naturalHeight * scale);
  c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
  const mime = "image/png";
  const dataUrl = c.toDataURL(mime);
  const blob = await new Promise((r) => c.toBlob(r, mime));
  URL.revokeObjectURL(url);
  return { dataUrl, base64: dataUrl.split(",")[1], mime, blob, isSample };
}

function bindDrop(kind) {
  const drop = $(kind + "Drop"), input = $(kind + "Input");
  const set = async (file, isSample) => {
    if (!file || !file.type.startsWith("image/")) return;
    state[kind] = await fileToAsset(file, isSample);
    $(kind + "Preview").src = state[kind].dataUrl;
    drop.classList.add("has");
  };
  input.onchange = () => set(input.files[0], false);
  drop.ondragover = (e) => { e.preventDefault(); drop.classList.add("over"); };
  drop.ondragleave = () => drop.classList.remove("over");
  drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove("over"); set(e.dataTransfer.files[0], false); };
  return set;
}
const setPerson = bindDrop("person");
const setGarment = bindDrop("garment");

// 支持直接 Ctrl+V 粘贴图片：先填人物，再填服装
window.addEventListener("paste", (e) => {
  const f = [...(e.clipboardData?.files || [])].find((x) => x.type.startsWith("image/"));
  if (!f) return;
  (!state.person ? setPerson : setGarment)(f, false);
});

$("sampleBtn").onclick = async () => {
  const get = async (u) => { const b = await (await fetch(u)).blob(); return new File([b], u.split("/").pop(), { type: b.type }); };
  await setPerson(await get("samples/person.jpg"), true);
  await setGarment(await get("samples/garment.jpg"), true);
  $("garmentType").value = "outer";
  status("已载入示例图，点「一键换装」试试");
};

/* ---------- 换装 ---------- */
function status(msg, err = false) { $("status").textContent = msg; $("status").classList.toggle("err", err); }

$("swapBtn").onclick = async () => {
  if (!state.person || !state.garment) return status("请先上传人物照片和服装图片", true);
  const cfg = currentCfg();
  if (cfg.provider !== "demo" && !cfg.apiKey && cfg.provider !== "custom") {
    return status("请先在「模型设置」里填写 API Key，或切换到演示模式", true);
  }
  const prompt = cfg.promptTpl
    .replace("{{garment_type}}", GARMENT_TYPES[cfg.garmentType] || "garment")
    .replace("{{extra}}", $("extraPrompt").value ? "Additional request: " + $("extraPrompt").value : "");

  const out = $("output");
  out.classList.add("busy"); $("swapBtn").disabled = true;
  $("loadingText").textContent = `${PROVIDER_LABELS[cfg.provider]} 生成中…`;
  status(""); $("badge").textContent = "";
  const t0 = performance.now();
  try {
    const r = await PROVIDERS[cfg.provider]({ person: state.person, garment: state.garment, prompt, cfg });
    if (!r?.src) throw new Error("没有从接口结果里找到图片，请检查模型或「结果图片字段路径」");
    $("resultImg").src = r.src;
    out.classList.add("has");
    const dl = $("downloadBtn"); dl.href = r.src; dl.classList.remove("disabled");
    $("badge").textContent = `${((performance.now() - t0) / 1000).toFixed(1)}s`;
    status(r.note || "完成 ✓");
  } catch (e) {
    console.error(e);
    const hint = /Failed to fetch|NetworkError|CORS/i.test(e.message)
      ? "（可能是浏览器跨域限制：在设置里填写 CORS 代理，或本地运行 node server.js）" : "";
    status("生成失败：" + e.message + hint, true);
  } finally {
    out.classList.remove("busy"); $("swapBtn").disabled = false;
  }
};

$("garmentType").onchange = renderLabel;
renderLabel();
