/*
 * 模型适配层：每个 provider 接收统一的输入，返回一张图片（data URL 或 http 链接）。
 * 新增模型只需在 PROVIDERS 里加一项。
 *
 * 输入 ctx = {
 *   person:  { dataUrl, base64, mime, blob },
 *   garment: { dataUrl, base64, mime, blob },
 *   prompt:  string,
 *   cfg:     设置面板里的全部配置
 * }
 */

const DEFAULT_PROMPT =
  "Virtual try-on. Image 1 is a person, image 2 is a garment ({{garment_type}}). " +
  "Dress the person from image 1 in the garment from image 2. Keep the person's face, identity, hairstyle, " +
  "body shape, pose, background, lighting and camera framing exactly the same. Reproduce the garment's color, " +
  "material, pattern, buttons and details faithfully, with natural fit, drape, wrinkles and shadows. " +
  "Only change the clothing that the new garment replaces. Photorealistic, no text, no watermark. {{extra}}";

const PROVIDER_DEFAULTS = {
  demo: {},
  openai_images: { baseUrl: "https://api.openai.com/v1", model: "gpt-image-1", size: "1024x1536" },
  openai_chat: { baseUrl: "https://openrouter.ai/api/v1", model: "google/gemini-2.5-flash-image" },
  gemini: { model: "gemini-2.5-flash-image" },
  custom: {
    customUrl: "",
    customHeaders: JSON.stringify({ "Content-Type": "application/json", Authorization: "Bearer {{api_key}}" }, null, 2),
    customBody: JSON.stringify(
      { model: "{{model}}", prompt: "{{prompt}}", person_image: "{{person_base64}}", garment_image: "{{garment_base64}}" },
      null, 2),
    customPath: "data.0.b64_json",
  },
};

const PROVIDER_LABELS = {
  demo: "演示模式",
  openai_images: "OpenAI 兼容 · images/edits",
  openai_chat: "OpenAI 兼容 · chat/completions",
  gemini: "Google Gemini",
  custom: "自定义 HTTP 接口",
};

/* ---------- 工具函数 ---------- */

function withProxy(url, cfg) {
  const p = (cfg.proxy || "").trim();
  if (!p) return { url, headers: {} };
  // 代理约定：把真实地址放在 X-Target-URL 头里（见 server.js）
  return { url: p, headers: { "X-Target-URL": url } };
}

async function httpJson(url, init, cfg) {
  const { url: finalUrl, headers: extra } = withProxy(url, cfg);
  const res = await fetch(finalUrl, { ...init, headers: { ...(init.headers || {}), ...extra } });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = null; }
  if (!res.ok) {
    const msg = data?.error?.message || data?.message || text.slice(0, 300) || res.statusText;
    throw new Error(`接口返回 ${res.status}：${msg}`);
  }
  if (data === null) throw new Error("接口返回的不是 JSON：" + text.slice(0, 200));
  return data;
}

function getPath(obj, path) {
  return path.split(".").filter(Boolean).reduce((o, k) => (o == null ? o : o[/^\d+$/.test(k) ? +k : k]), obj);
}

function toImageSrc(v) {
  if (!v || typeof v !== "string") return null;
  if (v.startsWith("data:image") || /^https?:\/\//.test(v)) return v;
  if (/^[A-Za-z0-9+/=\s]+$/.test(v.slice(0, 200))) return "data:image/png;base64," + v.replace(/\s/g, "");
  return null;
}

// 在任意 JSON 里深度搜索第一张图片（兜底用）
function findImageDeep(obj, depth = 0) {
  if (depth > 8 || obj == null) return null;
  if (typeof obj === "string") {
    if (obj.startsWith("data:image")) return obj;
    if (/^https?:\/\/\S+\.(png|jpe?g|webp)(\?|$)/i.test(obj)) return obj;
    return null;
  }
  if (typeof obj === "object") {
    for (const k of ["b64_json", "image_base64", "base64"]) {
      if (typeof obj[k] === "string" && obj[k].length > 500) return toImageSrc(obj[k]);
    }
    if (obj.inlineData?.data) return `data:${obj.inlineData.mimeType || "image/png"};base64,${obj.inlineData.data}`;
    if (obj.inline_data?.data) return `data:${obj.inline_data.mime_type || "image/png"};base64,${obj.inline_data.data}`;
    for (const v of Object.values(obj)) {
      const r = findImageDeep(v, depth + 1);
      if (r) return r;
    }
  }
  return null;
}

function fill(tpl, vars) {
  return tpl.replace(/\{\{(\w+)\}\}/g, (_, k) => (k in vars ? vars[k] : ""));
}

/* ---------- 各模型 ---------- */

const PROVIDERS = {
  // 1) 演示模式：示例图返回预先生成的 AI 结果；其他图片用 Canvas 做简单叠加预览
  async demo(ctx) {
    if (ctx.person.isSample && ctx.garment.isSample) {
      await new Promise((r) => setTimeout(r, 1200));
      return { src: "samples/result.jpg", note: "示例结果（预先用 AI 生成）" };
    }
    return { src: await canvasPreview(ctx), note: "演示模式：本地叠加预览，非 AI 生成。在设置中接入模型获得真实效果" };
  },

  // 2) OpenAI 兼容 /images/edits（gpt-image-1 及各类兼容网关）
  async openai_images({ person, garment, prompt, cfg }) {
    const fd = new FormData();
    fd.append("model", cfg.model);
    fd.append("prompt", prompt);
    fd.append("image[]", person.blob, "person.png");
    fd.append("image[]", garment.blob, "garment.png");
    if (cfg.size) fd.append("size", cfg.size);
    const data = await httpJson(`${cfg.baseUrl.replace(/\/$/, "")}/images/edits`, {
      method: "POST", headers: { Authorization: `Bearer ${cfg.apiKey}` }, body: fd,
    }, cfg);
    const d = data?.data?.[0];
    return { src: toImageSrc(d?.b64_json) || d?.url || findImageDeep(data) };
  },

  // 3) OpenAI 兼容 /chat/completions，适配会返回图片的多模态模型（OpenRouter、各类网关）
  async openai_chat({ person, garment, prompt, cfg }) {
    const body = {
      model: cfg.model,
      modalities: ["image", "text"],
      messages: [{
        role: "user",
        content: [
          { type: "text", text: prompt },
          { type: "image_url", image_url: { url: person.dataUrl } },
          { type: "image_url", image_url: { url: garment.dataUrl } },
        ],
      }],
    };
    const data = await httpJson(`${cfg.baseUrl.replace(/\/$/, "")}/chat/completions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${cfg.apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }, cfg);
    const msg = data?.choices?.[0]?.message;
    let src = msg?.images?.[0]?.image_url?.url;
    if (!src && Array.isArray(msg?.content)) {
      const part = msg.content.find((p) => p.type === "image_url" || p.image_url);
      src = part?.image_url?.url;
    }
    if (!src && typeof msg?.content === "string") {
      const m = msg.content.match(/(data:image\/[a-z]+;base64,[A-Za-z0-9+/=]+|https?:\/\/\S+\.(?:png|jpe?g|webp))/i);
      src = m?.[1];
    }
    return { src: src || findImageDeep(data) };
  },

  // 4) Google Gemini 原生接口
  async gemini({ person, garment, prompt, cfg }) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(cfg.model)}:generateContent`;
    const body = {
      contents: [{
        parts: [
          { text: prompt },
          { inline_data: { mime_type: person.mime, data: person.base64 } },
          { inline_data: { mime_type: garment.mime, data: garment.base64 } },
        ],
      }],
      generationConfig: { responseModalities: ["IMAGE", "TEXT"] },
    };
    const data = await httpJson(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": cfg.apiKey },
      body: JSON.stringify(body),
    }, cfg);
    const parts = data?.candidates?.[0]?.content?.parts || [];
    const img = parts.find((p) => p.inlineData || p.inline_data);
    const d = img?.inlineData || img?.inline_data;
    const src = d ? `data:${d.mimeType || d.mime_type || "image/png"};base64,${d.data}` : findImageDeep(data);
    if (!src) {
      const txt = parts.map((p) => p.text).filter(Boolean).join(" ");
      throw new Error("模型没有返回图片" + (txt ? "：" + txt.slice(0, 200) : ""));
    }
    return { src };
  },

  // 5) 自定义 HTTP：用模板拼请求，用路径取结果，任何模型都能接
  async custom({ person, garment, prompt, cfg }) {
    const vars = {
      prompt: JSON.stringify(prompt).slice(1, -1),
      person_base64: person.base64, garment_base64: garment.base64,
      person_data_url: person.dataUrl, garment_data_url: garment.dataUrl,
      api_key: cfg.apiKey || "", model: cfg.model || "",
    };
    let headers, body;
    try { headers = JSON.parse(fill(cfg.customHeaders || "{}", vars)); }
    catch (e) { throw new Error("请求头不是合法 JSON：" + e.message); }
    try { body = fill(cfg.customBody || "{}", vars); JSON.parse(body); }
    catch (e) { throw new Error("请求体模板不是合法 JSON：" + e.message); }
    if (!cfg.customUrl) throw new Error("请填写自定义接口的请求地址");
    const data = await httpJson(cfg.customUrl, { method: "POST", headers, body }, cfg);
    const v = cfg.customPath ? getPath(data, cfg.customPath) : null;
    return { src: toImageSrc(v) || findImageDeep(data) };
  },
};

/* ---------- 演示模式的本地叠加 ---------- */

async function loadImg(src) {
  return new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = src; });
}

async function canvasPreview({ person, garment, cfg }) {
  const [p, g] = await Promise.all([loadImg(person.dataUrl), loadImg(garment.dataUrl)]);
  const c = document.createElement("canvas");
  c.width = p.naturalWidth; c.height = p.naturalHeight;
  const x = c.getContext("2d");
  x.drawImage(p, 0, 0);
  // 去掉服装图的白底
  const gc = document.createElement("canvas");
  gc.width = g.naturalWidth; gc.height = g.naturalHeight;
  const gx = gc.getContext("2d");
  gx.drawImage(g, 0, 0);
  const id = gx.getImageData(0, 0, gc.width, gc.height);
  for (let i = 0; i < id.data.length; i += 4) {
    const [r, gg, b] = [id.data[i], id.data[i + 1], id.data[i + 2]];
    if (r > 235 && gg > 235 && b > 235) id.data[i + 3] = 0;
  }
  gx.putImageData(id, 0, 0);
  // 按部位估算放置区域
  const t = cfg.garmentType || "auto";
  const box = { top: [0.17, 0.42], outer: [0.17, 0.62], dress: [0.17, 0.7], bottom: [0.4, 0.95], auto: [0.17, 0.6] }[t];
  const h = c.height * (box[1] - box[0]);
  const w = h * (g.naturalWidth / g.naturalHeight);
  x.globalAlpha = 0.92;
  x.drawImage(gc, (c.width - w) / 2, c.height * box[0], w, h);
  x.globalAlpha = 1;
  return c.toDataURL("image/png");
}
