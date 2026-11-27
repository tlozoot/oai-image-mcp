var __defProp = Object.defineProperty;
var __name = (target, value) => __defProp(target, "name", { value, configurable: true });

// src/index.js
var IMAGE_TTL_SECONDS = 60 * 60 * 24 * 30;
var MAX_INLINE_B64 = 48e5;
var MAX_INPUT_BYTES = 25 * 1024 * 1024;
var MAX_INPUT_IMAGES = 16;
var EXT_BY_MIME = { "image/png": "png", "image/jpeg": "jpeg", "image/webp": "webp" };
var MODEL_GUIDE = "Model choice: by default images are made with gpt-image-2.6-flare (fast, good for drafts and iterating). When the user is happy with a direction, asks for a final/polished/high-quality version, or needs fine detail or legible text, call again with model gpt-image-2.6-sunburst (slower, more detailed). Both cost the same per token.";
var INPUT_GUIDE = "Input images must be passed as URLs. Images attached directly in chat cannot be passed to this tool; ask the user to upload them at UPLOAD_URL (or give a public image URL) and paste the resulting links. Links returned by generate_image/edit_image can be reused as inputs to keep iterating on an image.";
var COMMON_PROPS = {
  prompt: { type: "string", description: "Detailed description of the image to produce." },
  size: {
    type: "string",
    description: "auto (default), 1024x1024 (square), 1536x1024 (landscape) or 1024x1536 (portrait)."
  },
  quality: {
    type: "string",
    enum: ["auto", "low", "medium", "high"],
    description: "Higher quality is slower and costs more. Default auto."
  },
  background: {
    type: "string",
    enum: ["auto", "opaque", "transparent"],
    description: "Use transparent for logos/stickers. Default auto."
  },
  model: {
    type: "string",
    description: "Leave empty for drafts (server default: gpt-image-2.6-flare). Use gpt-image-2.6-sunburst for the final version."
  }
};
function tools(origin) {
  const inputGuide = INPUT_GUIDE.replace("UPLOAD_URL", `${origin}/upload`);
  return [
    {
      name: "generate_image",
      description: "Generate an image from a text prompt with OpenAI's image models. Returns the full-resolution image plus a download link (kept 30 days). " + MODEL_GUIDE,
      inputSchema: { type: "object", properties: COMMON_PROPS, required: ["prompt"] }
    },
    {
      name: "edit_image",
      description: "Create a new image from a text prompt plus 1-16 input images: edit a photo, restyle it, combine several images, or use them as references (characters, products, style). Optionally pass a mask to change only part of the first image. " + inputGuide + " " + MODEL_GUIDE,
      inputSchema: {
        type: "object",
        properties: {
          ...COMMON_PROPS,
          image_urls: {
            type: "array",
            items: { type: "string" },
            minItems: 1,
            maxItems: MAX_INPUT_IMAGES,
            description: "1-16 HTTPS URLs of PNG, JPEG or WebP input images. Refer to them in the prompt by order (first image, second image...)."
          },
          mask_url: {
            type: "string",
            description: "Optional URL of a PNG mask the same size as the first image; fully transparent areas are the parts to change."
          }
        },
        required: ["prompt", "image_urls"]
      }
    }
  ];
}
__name(tools, "tools");
function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" }
  });
}
__name(json, "json");
function timingSafeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
__name(timingSafeEqual, "timingSafeEqual");
function bearerToken(request) {
  return (request.headers.get("authorization") || "").match(/^Bearer\s+(.+)$/i)?.[1];
}
__name(bearerToken, "bearerToken");
function b64ToBytes(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}
__name(b64ToBytes, "b64ToBytes");
async function storeImage(env, origin, bytes, mimeType, meta) {
  const path = `${crypto.randomUUID()}.${EXT_BY_MIME[mimeType] || "png"}`;
  await env.IMAGES.put(path, bytes, {
    expirationTtl: IMAGE_TTL_SECONDS,
    metadata: { mimeType, ...meta }
  });
  return `${origin}/img/${path}`;
}
__name(storeImage, "storeImage");
async function loadImage(rawUrl, env, origin, name) {
  let u;
  try {
    u = new URL(rawUrl);
  } catch {
    throw new Error(`Not a valid URL: ${rawUrl}`);
  }
  if (u.origin === origin) {
    const m = u.pathname.match(/^\/img\/([0-9a-f-]{36}\.(png|jpeg|webp))$/);
    if (!m) throw new Error(`Not an image link: ${rawUrl}`);
    const { value, metadata } = await env.IMAGES.getWithMetadata(m[1], "arrayBuffer");
    if (!value) throw new Error(`Image expired or not found: ${rawUrl}`);
    return new File([value], `${name}.${m[2]}`, { type: metadata?.mimeType || "image/png" });
  }
  if (u.protocol !== "https:") throw new Error(`Only https URLs are supported: ${rawUrl}`);
  const res = await fetch(u.toString(), { headers: { "user-agent": "oai-image-mcp/1.0" } });
  if (!res.ok) throw new Error(`Could not download ${rawUrl} (HTTP ${res.status})`);
  const type = (res.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
  if (!EXT_BY_MIME[type]) throw new Error(`${rawUrl} is ${type || "unknown type"}; need PNG, JPEG or WebP`);
  const buf = await res.arrayBuffer();
  if (buf.byteLength > MAX_INPUT_BYTES) throw new Error(`${rawUrl} is larger than 25 MB`);
  return new File([buf], `${name}.${EXT_BY_MIME[type]}`, { type });
}
__name(loadImage, "loadImage");
async function callOpenAI(env, endpoint, body) {
  const headers = { authorization: `Bearer ${env.OPENAI_API_KEY}` };
  if (!(body instanceof FormData)) headers["content-type"] = "application/json";
  const res = await fetch(`https://api.openai.com/v1/images/${endpoint}`, {
    method: "POST",
    headers,
    body: body instanceof FormData ? body : JSON.stringify(body)
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(`OpenAI error ${res.status}: ${data?.error?.message || JSON.stringify(data)}`);
  }
  return data;
}
__name(callOpenAI, "callOpenAI");
async function toToolResult(data, model, prompt, env, origin) {
  const item = data.data?.[0];
  if (!item?.b64_json) throw new Error("OpenAI returned no image data");
  const mimeType = `image/${data.output_format || "png"}`;
  const url = await storeImage(env, origin, b64ToBytes(item.b64_json), mimeType, {
    prompt: prompt.slice(0, 500),
    model
  });
  const details = [
    `Full-resolution image: ${url}`,
    `Model: ${model}, size: ${data.size || "auto"}, quality: ${data.quality || "auto"}`,
    item.revised_prompt ? `Revised prompt: ${item.revised_prompt}` : null,
    model.includes("flare") ? "This is a fast draft. For a final, more detailed version, call again with model gpt-image-2.6-sunburst (to refine this exact image, use edit_image with this link as input)." : null
  ].filter(Boolean).join("\n");
  const content = [];
  if (item.b64_json.length <= MAX_INLINE_B64) {
    content.push({ type: "image", data: item.b64_json, mimeType });
  } else {
    content.push({ type: "text", text: "(Image too large to show inline; use the link below.)" });
  }
  content.push({ type: "text", text: details });
  return { content };
}
__name(toToolResult, "toToolResult");
function commonParams(args, env) {
  const prompt = (args.prompt || "").trim();
  if (!prompt) throw new Error("prompt is required");
  const model = args.model || env.DEFAULT_MODEL || "gpt-image-2.6-flare";
  const opts = {};
  for (const k of ["size", "quality", "background"]) {
    if (args[k] && args[k] !== "auto") opts[k] = args[k];
  }
  return { prompt, model, opts };
}
__name(commonParams, "commonParams");
async function generateImage(args, env, origin) {
  const { prompt, model, opts } = commonParams(args, env);
  const data = await callOpenAI(env, "generations", { model, prompt, ...opts });
  return toToolResult(data, model, prompt, env, origin);
}
__name(generateImage, "generateImage");
async function editImage(args, env, origin) {
  const { prompt, model, opts } = commonParams(args, env);
  const urls = Array.isArray(args.image_urls) ? args.image_urls.filter(Boolean) : [];
  if (!urls.length) throw new Error("image_urls needs at least one image URL");
  if (urls.length > MAX_INPUT_IMAGES) throw new Error(`At most ${MAX_INPUT_IMAGES} input images`);
  const images = await Promise.all(urls.map((u, i) => loadImage(u, env, origin, `image${i + 1}`)));
  const form = new FormData();
  form.append("model", model);
  form.append("prompt", prompt);
  for (const [k, v] of Object.entries(opts)) form.append(k, v);
  for (const img of images) form.append("image[]", img);
  if (args.mask_url) form.append("mask", await loadImage(args.mask_url, env, origin, "mask"));
  const data = await callOpenAI(env, "edits", form);
  return toToolResult(data, model, prompt, env, origin);
}
__name(editImage, "editImage");
var TOOL_HANDLERS = { generate_image: generateImage, edit_image: editImage };
async function handleRpc(msg, env, origin) {
  const { id, method, params } = msg || {};
  const isNotification = id === void 0 || id === null;
  const reply = /* @__PURE__ */ __name((result) => ({ jsonrpc: "2.0", id, result }), "reply");
  const fail = /* @__PURE__ */ __name((code, message) => ({ jsonrpc: "2.0", id, error: { code, message } }), "fail");
  if (isNotification) return null;
  switch (method) {
    case "initialize":
      return reply({
        protocolVersion: params?.protocolVersion || "2025-06-18",
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "openai-image", version: "1.1.0" },
        instructions: "Use generate_image to create images from text, and edit_image to work from input images. " + INPUT_GUIDE.replace("UPLOAD_URL", `${origin}/upload`) + " " + MODEL_GUIDE
      });
    case "ping":
      return reply({});
    case "tools/list":
      return reply({ tools: tools(origin) });
    case "tools/call": {
      const handler = TOOL_HANDLERS[params?.name];
      if (!handler) return fail(-32602, `Unknown tool: ${params?.name}`);
      try {
        return reply(await handler(params.arguments || {}, env, origin));
      } catch (e) {
        return reply({ isError: true, content: [{ type: "text", text: String(e.message || e) }] });
      }
    }
    default:
      return fail(-32601, `Method not found: ${method}`);
  }
}
__name(handleRpc, "handleRpc");
async function handleUpload(request, env, origin) {
  if (!env.AUTH_TOKEN || !timingSafeEqual(bearerToken(request), env.AUTH_TOKEN)) {
    return json({ error: "Wrong or missing token" }, 401);
  }
  let form;
  try {
    form = await request.formData();
  } catch {
    return json({ error: "Expected multipart form data" }, 400);
  }
  const files = form.getAll("files").filter((f) => f && typeof f === "object");
  if (!files.length) return json({ error: "No files" }, 400);
  if (files.length > MAX_INPUT_IMAGES) return json({ error: `At most ${MAX_INPUT_IMAGES} files` }, 400);
  const out = [];
  for (const f of files) {
    if (!EXT_BY_MIME[f.type]) return json({ error: `${f.name}: only PNG, JPEG or WebP` }, 400);
    if (f.size > MAX_INPUT_BYTES) return json({ error: `${f.name}: larger than 25 MB` }, 400);
    const url = await storeImage(env, origin, await f.arrayBuffer(), f.type, {
      upload: (f.name || "").slice(0, 200)
    });
    out.push({ name: f.name, url });
  }
  return json({ files: out });
}
__name(handleUpload, "handleUpload");
var UPLOAD_PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Image upload</title>
<style>
:root{--bg:#fafaf9;--fg:#1c1917;--muted:#78716c;--card:#fff;--line:#e7e5e4;--accent:#2563eb}
@media (prefers-color-scheme:dark){:root{--bg:#1c1917;--fg:#f5f5f4;--muted:#a8a29e;--card:#292524;--line:#44403c;--accent:#60a5fa}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.5 system-ui,sans-serif}
main{max-width:640px;margin:0 auto;padding:32px 16px}h1{font-size:22px;margin:0 0 4px}p{color:var(--muted);margin:0 0 20px}
label{display:block;font-weight:600;margin:16px 0 6px}input[type=password]{width:100%;padding:10px;border:1px solid var(--line);border-radius:8px;background:var(--card);color:var(--fg)}
#drop{border:2px dashed var(--line);border-radius:12px;padding:36px 16px;text-align:center;background:var(--card);cursor:pointer;color:var(--muted)}
#drop.over{border-color:var(--accent);color:var(--fg)}
button{padding:10px 16px;border:0;border-radius:8px;background:var(--accent);color:#fff;font-weight:600;cursor:pointer}
button:disabled{opacity:.5;cursor:default}
#out{margin-top:20px}.row{display:flex;gap:10px;align-items:center;padding:8px;border:1px solid var(--line);border-radius:8px;background:var(--card);margin-bottom:8px}
.row img{width:56px;height:56px;object-fit:cover;border-radius:6px}.row code{font-size:12px;word-break:break-all;flex:1}
#status{margin-top:12px;color:var(--muted);min-height:1.5em}
</style></head><body><main>
<h1>Upload input images</h1>
<p>Drop up to 16 PNG, JPEG or WebP images, then paste the links into your Claude chat. Links expire after 30 days.</p>
<label for="tok">Access token</label>
<input id="tok" type="password" autocomplete="off" placeholder="The bearer token from your connector settings">
<label>Images</label>
<div id="drop">Click, drop, or paste images here</div>
<input id="file" type="file" accept="image/png,image/jpeg,image/webp" multiple hidden>
<div id="status"></div>
<div id="out"></div>
<p style="margin-top:12px"><button id="copy" hidden>Copy all links</button></p>
</main><script>
const tok=document.getElementById('tok'),drop=document.getElementById('drop'),file=document.getElementById('file'),
status=document.getElementById('status'),out=document.getElementById('out'),copy=document.getElementById('copy');
let links=[];
try{tok.value=localStorage.getItem('tok')||''}catch(e){}
tok.addEventListener('change',()=>{try{localStorage.setItem('tok',tok.value.trim())}catch(e){}});
drop.onclick=()=>file.click();
file.onchange=()=>upload([...file.files]);
drop.ondragover=e=>{e.preventDefault();drop.classList.add('over')};
drop.ondragleave=()=>drop.classList.remove('over');
drop.ondrop=e=>{e.preventDefault();drop.classList.remove('over');upload([...e.dataTransfer.files])};
document.addEventListener('paste',e=>{const f=[...e.clipboardData.files];if(f.length)upload(f)});
copy.onclick=async()=>{await navigator.clipboard.writeText(links.join('\\n'));copy.textContent='Copied';setTimeout(()=>copy.textContent='Copy all links',1500)};
async function upload(files){
  files=files.filter(f=>/^image\\/(png|jpeg|webp)$/.test(f.type));
  if(!files.length){status.textContent='Only PNG, JPEG or WebP images.';return}
  if(!tok.value.trim()){status.textContent='Enter the access token first.';tok.focus();return}
  const fd=new FormData();files.forEach(f=>fd.append('files',f));
  status.textContent='Uploading '+files.length+' image(s)\u2026';
  try{
    const r=await fetch('/upload',{method:'POST',headers:{authorization:'Bearer '+tok.value.trim()},body:fd});
    const j=await r.json();
    if(!r.ok){status.textContent=j.error||('Error '+r.status);return}
    try{localStorage.setItem('tok',tok.value.trim())}catch(e){}
    j.files.forEach(f=>{links.push(f.url);const d=document.createElement('div');d.className='row';
      const i=document.createElement('img');i.src=f.url;i.alt='';const c=document.createElement('code');c.textContent=f.url;
      d.append(i,c);out.append(d)});
    copy.hidden=false;status.textContent='Done. Copy the links into your chat.';
  }catch(e){status.textContent='Upload failed: '+e.message}
}
<\/script></body></html>`;
var index_default = {
  async fetch(request, env) {
    const url = new URL(request.url);
    const img = url.pathname.match(/^\/img\/([0-9a-f-]{36}\.(png|jpeg|webp))$/);
    if (img && request.method === "GET") {
      const { value, metadata } = await env.IMAGES.getWithMetadata(img[1], "arrayBuffer");
      if (!value) return new Response("Not found (images expire after 30 days)", { status: 404 });
      return new Response(value, {
        headers: {
          "content-type": metadata?.mimeType || "image/png",
          "cache-control": "public, max-age=86400"
        }
      });
    }
    if (url.pathname === "/upload") {
      if (request.method === "GET") {
        return new Response(UPLOAD_PAGE, { headers: { "content-type": "text/html; charset=utf-8" } });
      }
      if (request.method === "POST") return handleUpload(request, env, url.origin);
      return new Response("Method not allowed", { status: 405 });
    }
    const isMcp = /^\/mcp\/?$/.test(url.pathname);
    if (!isMcp || !env.AUTH_TOKEN || !timingSafeEqual(bearerToken(request), env.AUTH_TOKEN)) {
      return new Response("Not found", { status: 404 });
    }
    if (request.method === "GET") {
      return new Response("Method not allowed", { status: 405, headers: { allow: "POST" } });
    }
    if (request.method === "DELETE") return new Response(null, { status: 204 });
    if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });
    let payload;
    try {
      payload = await request.json();
    } catch {
      return json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, 400);
    }
    if (Array.isArray(payload)) {
      const out2 = (await Promise.all(payload.map((m) => handleRpc(m, env, url.origin)))).filter(Boolean);
      return out2.length ? json(out2) : new Response(null, { status: 202 });
    }
    const out = await handleRpc(payload, env, url.origin);
    return out ? json(out) : new Response(null, { status: 202 });
  }
};
export {
  index_default as default
};
