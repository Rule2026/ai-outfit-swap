# 一键换装 · AI Outfit Swap

上传一张人物照片 + 一张服装图，一键生成上身效果。模型可自由接入：OpenAI 兼容接口、Google Gemini、OpenRouter 等多模态对话接口，或任意自定义 HTTP 接口。

![示例](samples/result.jpg)

## 功能

- 拖拽 / 点击 / `Ctrl+V` 粘贴上传人物照和服装图
- 选择服装部位（上衣、下装、连衣裙、外套、自动）
- 补充要求（例如「衣服敞开穿」「保持裤子不变」）
- 一键生成、计时、下载结果
- **演示模式**：无需 API Key 即可体验（示例图返回预先生成的 AI 结果，其他图片做本地叠加预览）
- API Key 只保存在浏览器 `localStorage`，纯前端，不经过任何第三方服务器

## 支持的模型接入方式

| 接入方式 | 接口 | 默认模型 | 说明 |
|---|---|---|---|
| OpenAI 兼容 · 图像编辑 | `POST {baseUrl}/images/edits` | `gpt-image-1` | 多图输入（人物 + 服装），兼容各类 OpenAI 网关 |
| OpenAI 兼容 · 多模态对话 | `POST {baseUrl}/chat/completions` | `google/gemini-2.5-flash-image` | 适配 OpenRouter 等返回图片的对话模型 |
| Google Gemini | `models/{model}:generateContent` | `gemini-2.5-flash-image` | Gemini 原生接口 |
| 自定义 HTTP | 任意 URL | 任意 | 用 JSON 模板拼请求，用字段路径取结果 |

### 自定义 HTTP 接口

请求头和请求体都是 JSON 模板，支持占位符：

| 占位符 | 含义 |
|---|---|
| `{{prompt}}` | 换装提示词 |
| `{{person_base64}}` / `{{garment_base64}}` | 图片 base64（不含前缀） |
| `{{person_data_url}}` / `{{garment_data_url}}` | 图片 data URL |
| `{{api_key}}` / `{{model}}` | 设置里的 Key 和模型名 |

「结果图片字段路径」如 `data.0.b64_json`、`output.image_url`。返回值可以是 base64、data URL 或图片链接；路径没填对时，程序也会在整个返回 JSON 里自动搜索图片。

### 新增一个模型

在 `providers.js` 的 `PROVIDERS` 里加一个函数即可：

```js
PROVIDERS.my_model = async ({ person, garment, prompt, cfg }) => {
  // person/garment: { dataUrl, base64, mime, blob }
  const res = await httpJson("https://...", { method: "POST", headers: {...}, body: ... }, cfg);
  return { src: res.image_url };   // 返回 data URL 或图片链接
};
```

再在 `PROVIDER_DEFAULTS`、`PROVIDER_LABELS` 和 `index.html` 的下拉框里加上对应项。

## 运行

纯静态页面，直接打开 `index.html` 就能用。

如果你的模型接口不允许浏览器跨域（CORS）调用，用自带的零依赖本地服务器：

```bash
node server.js
# 打开 http://localhost:5173 ，在「模型设置」里把 CORS 代理填成 /proxy
```

也可以部署到 GitHub Pages：仓库 Settings → Pages → Source 选 `main` 分支根目录。

## 文件结构

```
index.html     页面
style.css      样式
app.js         交互、设置、图片处理
providers.js   模型适配层（在这里接入新模型）
server.js      可选：静态服务 + CORS 代理（Node.js，无依赖）
samples/       示例人物、服装和结果图
```

## 隐私说明

图片只会发送到你在设置里配置的模型接口。使用代理时，请求经过你自己运行的 `server.js`。
