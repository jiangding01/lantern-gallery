#!/usr/bin/env python3
"""
Extract pixel-aligned 16:9 Depth Map & OpenGL Tangent-Space Normal Map
from user-supplied base images using ~/.env.ai (custom BASE_URL supported).
Source images are resolved relative to --src-dir; outputs are WebP.
Never logs or prints API keys.
"""

import argparse
import base64
import io
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from PIL import Image


WEBP_QUALITY = 90

SCENES = {
    "dunhuang": {
        "src": "scene1/001.png",
        "depth_prompt": (
            "Edit this exact 16:9 photograph to produce a pixel-aligned grayscale Depth Map. "
            "Preserve the EXACT 16:9 composition, framing, camera angle, and every single sculptural "
            "element, pillar, flying apsara, lotus petal, and bronze incense burner position pixel-for-pixel. "
            "Zero cropping, scaling, or drifting. Output ONLY a clean continuous grayscale depth map "
            "(no color, no text, no outlines, no baked textures). "
            "Pure white (#FFFFFF) = closest foreground elements (left and right carved stone pillars and the front bronze incense burner). "
            "Mid-bright gray = central Bodhisattva statue, lotus pedestal, flying apsaras, and wall relief carvings. "
            "Dark gray to near-black (#101010-#000000) = deepest recessed grotto background crevices and shadowed niches."
        ),
        "normal_prompt": (
            "Edit this exact 16:9 photograph to produce a pixel-aligned OpenGL Tangent-Space Normal Map. "
            "Preserve the EXACT 16:9 composition, framing, and every single sculpture, pillar, flying apsara, "
            "lotus petal, and bronze incense burner position pixel-for-pixel. Zero cropping, scaling, or drifting. "
            "Use standard OpenGL tangent-space normal map color encoding: flat camera-facing surfaces are lavender-blue (#8080FF); "
            "surfaces facing right shift pink/red (+X), surfaces facing left shift cyan (-X), "
            "upward-facing surfaces shift green (+Y), downward-facing surfaces shift purple/violet (-Y). "
            "Encode both large 3D sculptural contours AND fine carved relief grooves, stone grain, and bronze ornament. "
            "Pure normal map ONLY — zero original pigment color, zero baked shadows, no text."
        ),
    },
    "cyber": {
        "src": "scene2/001.png",
        "depth_prompt": (
            "Edit this exact 16:9 photograph to produce a pixel-aligned grayscale Depth Map. "
            "Preserve the EXACT 16:9 composition, framing, and every single pipe, red vending machine, shutter, "
            "vertical signboard, AC unit, cable, wet cobblestone, and distant misty skyscraper pixel-for-pixel. "
            "Zero cropping, scaling, or drifting. Output ONLY a clean continuous grayscale depth map "
            "(no color, no text, no outlines). "
            "Pure white (#FFFFFF) = immediate closest foreground (left corrugated shutter, foreground iron pipes, red vending machine, right foreground wall and yellow-black pipe, bottom street edge). "
            "Smooth continuous darkening gradient receding down the narrow alley walls, signs, and wet cobblestones toward the vanishing point. "
            "Pure black (#000000) = farthest distant misty skyscrapers and sky gap."
        ),
        "normal_prompt": (
            "Edit this exact 16:9 photograph to produce a pixel-aligned OpenGL Tangent-Space Normal Map. "
            "Preserve the EXACT 16:9 composition, framing, and every single object position pixel-for-pixel. "
            "Zero cropping, scaling, or drifting. Standard OpenGL tangent-space normal map color encoding: "
            "flat camera-facing surfaces are lavender-blue (#8080FF); "
            "left alley walls facing right into the street shift strongly red/pink (+X); "
            "right alley walls facing left into the street shift strongly cyan (-X); "
            "upward-facing wet cobblestones shift green (+Y); downward-facing awnings shift purple (-Y). "
            "Crisply encode corrugated shutter ridges, cylindrical pipes, vending machine bevels, signboards, AC louvers, and cobblestone bumps. "
            "Pure normal map ONLY — zero original color, zero baked shadows, no text."
        ),
    },
    "watch": {
        "src": "scene3/004.png",
        "depth_prompt": (
            "Edit this exact 16:9 photograph to produce a pixel-aligned grayscale Depth Map. "
            "Preserve the EXACT 16:9 composition, framing, open hinged lid on the left, pocket watch case, "
            "every gear, baroque bridge, ruby bearing, screw, brass loupe, screwdriver, and velvet fold pixel-for-pixel. "
            "Zero cropping, scaling, or drifting. Output ONLY a clean continuous grayscale depth map "
            "(no color, no text, no outlines). "
            "Pure white (#FFFFFF) = highest raised objects closest to camera (raised outer rim of the open hinged gold lid on left, upper rim of brass loupe top-right, raised watch bezel, crown, and topmost engraved bridges). "
            "Bright-to-medium gray = layered overlapping brass cogwheels, coiled mainspring, balance wheel, loose gears, screwdriver, and velvet ridges. "
            "Dark gray to black (#101010-#000000) = deepest recessed hollows inside the watch movement and deep troughs of the dark velvet cloth."
        ),
        "normal_prompt": (
            "Edit this exact 16:9 photograph to produce a pixel-aligned OpenGL Tangent-Space Normal Map. "
            "Preserve the EXACT 16:9 composition, framing, open hinged gold lid on left, watch case, gears, "
            "baroque engravings, screws, loupe, screwdriver, and velvet folds pixel-for-pixel. Zero cropping, scaling, or drifting. "
            "Standard OpenGL tangent-space normal map color encoding: flat camera-facing surfaces are lavender-blue (#8080FF); "
            "surfaces tilting right shift pink/red (+X), left shift cyan (-X), upward shift green (+Y), downward shift purple (-Y). "
            "Ultra-crisp high-frequency normal detail capturing the raised hinged lid bevels, intricate floral engravings, gear teeth, screw slots, domed ruby bearings, knurled screwdriver handle, and velvet ripples. "
            "Pure normal map ONLY — zero original gold/blue/velvet color, zero baked reflections, no text."
        ),
    },
}


def load_env(env_path: Path) -> dict:
    env = {}
    if not env_path.exists():
        raise FileNotFoundError(f"Env file not found: {env_path}")
    for line in env_path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        k = k.strip()
        if k.startswith("export "):
            k = k[len("export "):].strip()
        v = v.strip().strip('"').strip("'")
        env[k] = v
    return env


def encode_image_for_api(src_path: Path, max_w: int = 1920) -> tuple[str, str]:
    im = Image.open(src_path).convert("RGB")
    if im.width > max_w:
        h = round(im.height * max_w / im.width)
        im = im.resize((max_w, h), Image.Resampling.LANCZOS)
    buf = io.BytesIO()
    im.save(buf, format="JPEG", quality=93)
    return "image/jpeg", base64.b64encode(buf.getvalue()).decode("ascii")


def extract_image_bytes_from_gemini(resp_json: dict) -> bytes | None:
    for cand in resp_json.get("candidates", []):
        parts = cand.get("content", {}).get("parts", [])
        for p in parts:
            inline = p.get("inlineData") or p.get("inline_data")
            if inline and inline.get("data"):
                return base64.b64decode(inline["data"])
    return None


def extract_image_bytes_from_openai(resp_json: dict) -> bytes | None:
    # OpenAI /v1/images/edits style
    if "data" in resp_json and isinstance(resp_json["data"], list):
        for item in resp_json["data"]:
            if item.get("b64_json"):
                return base64.b64decode(item["b64_json"])
            if item.get("url"):
                with urllib.request.urlopen(item["url"], timeout=120) as r:
                    return r.read()
    # OpenAI /v1/chat/completions style (with base64 data URI or image URL in markdown/content)
    for ch in resp_json.get("choices", []):
        msg = ch.get("message", {})
        # Some proxies put images list on message
        for img_item in msg.get("images", []) or []:
            url = img_item.get("image_url", {}).get("url") or img_item.get("url") or ""
            if url.startswith("data:image/"):
                return base64.b64decode(url.split(",", 1)[1])
            if url.startswith("http"):
                with urllib.request.urlopen(url, timeout=120) as r:
                    return r.read()
        content = msg.get("content", "")
        if isinstance(content, list):
            for part in content:
                if isinstance(part, dict):
                    url = (part.get("image_url") or {}).get("url", "")
                    if url.startswith("data:image/"):
                        return base64.b64decode(url.split(",", 1)[1])
                    if url.startswith("http"):
                        with urllib.request.urlopen(url, timeout=120) as r:
                            return r.read()
        elif isinstance(content, str):
            m = re.search(r"data:image/[a-zA-Z0-9.+-]+;base64,([A-Za-z0-9+/=\s]+)", content)
            if m:
                return base64.b64decode(re.sub(r"\s+", "", m.group(1)))
            m_url = re.search(r"https?://[^\s\)\"']+\.(?:png|jpg|jpeg|webp)(?:\?[^\s\)\"']*)?", content, re.I)
            if m_url:
                with urllib.request.urlopen(m_url.group(0), timeout=120) as r:
                    return r.read()
    return None


def http_post_json(url: str, headers: dict, payload: dict, timeout: int = 240) -> tuple[int, dict | str]:
    data = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(url, data=data, headers={"Content-Type": "application/json", **headers}, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
            try:
                return resp.status, json.loads(raw)
            except json.JSONDecodeError:
                return resp.status, raw[:400]
    except urllib.error.HTTPError as e:
        raw = e.read().decode("utf-8", errors="replace")
        return e.code, raw[:400]


def find_first_image_url_or_b64(obj):
    if isinstance(obj, str):
        if obj.startswith("data:image/"):
            return ("b64", obj.split(",", 1)[1])
        if obj.startswith("http://") or obj.startswith("https://"):
            return ("url", obj)
        return None
    if isinstance(obj, list):
        for item in obj:
            found = find_first_image_url_or_b64(item)
            if found:
                return found
        return None
    if isinstance(obj, dict):
        for key in ("url", "image_url", "b64_json", "images", "result", "data", "output"):
            if key in obj:
                val = obj[key]
                if key == "b64_json" and isinstance(val, str):
                    return ("b64", val)
                found = find_first_image_url_or_b64(val)
                if found:
                    return found
        for val in obj.values():
            found = find_first_image_url_or_b64(val)
            if found:
                return found
    return None


def download_url(url: str, timeout: int = 120) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read()


def http_get_json(url: str, headers: dict, timeout: int = 60) -> tuple[int, dict | str]:
    req = urllib.request.Request(url, headers=headers, method="GET")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
            try:
                return resp.status, json.loads(raw)
            except json.JSONDecodeError:
                return resp.status, raw[:400]
    except urllib.error.HTTPError as e:
        raw = e.read().decode("utf-8", errors="replace")
        return e.code, raw[:400]


def call_apimart_async(root: str, api_key: str, model: str, mime: str, b64_img: str, prompt: str) -> bytes:
    headers = {"Authorization": f"Bearer {api_key}"}
    submit_url = f"{root}/v1/images/generations"
    payload = {
        "model": model,
        "prompt": prompt,
        "size": "16:9",
        "resolution": "2K",
        "n": 1,
        "image_urls": [f"data:{mime};base64,{b64_img}"],
    }
    status, body = http_post_json(submit_url, headers, payload, timeout=120)
    if status != 200 or not isinstance(body, dict):
        raise RuntimeError(f"APIMart submit HTTP {status}: {str(body)[:300]}")

    # Check if synchronous image returned directly
    direct = find_first_image_url_or_b64(body)
    if direct and "task_id" not in json.dumps(body):
        kind, val = direct
        return base64.b64decode(val) if kind == "b64" else download_url(val)

    # Extract task_id
    data = body.get("data", body)
    task_id = None
    if isinstance(data, list) and data and isinstance(data[0], dict):
        task_id = data[0].get("task_id") or data[0].get("id")
    elif isinstance(data, dict):
        task_id = data.get("task_id") or data.get("id")
    if not task_id:
        raise RuntimeError(f"APIMart submit missing task_id: {str(body)[:300]}")

    print(f"  -> submitted task_id={task_id}, polling...", flush=True)
    poll_url = f"{root}/v1/tasks/{task_id}"
    deadline = time.time() + 240
    while time.time() < deadline:
        time.sleep(3)
        p_status, p_body = http_get_json(poll_url, headers)
        if p_status != 200 or not isinstance(p_body, dict):
            continue
        p_data = p_body.get("data", p_body)
        if isinstance(p_data, list) and p_data:
            p_data = p_data[0]
        state = str(p_data.get("status", "")).lower()
        if state in ("completed", "succeeded", "success", "done"):
            found = find_first_image_url_or_b64(p_data.get("result") or p_data)
            if not found:
                raise RuntimeError(f"Task {task_id} completed but no image URL found: {str(p_data)[:300]}")
            kind, val = found
            return base64.b64decode(val) if kind == "b64" else download_url(val)
        if state in ("failed", "cancelled", "error"):
            raise RuntimeError(f"Task {task_id} {state}: {str(p_data)[:300]}")

    raise RuntimeError(f"Task {task_id} timed out after 240s")


def call_image_edit(base_url: str, api_key: str, model: str, mime: str, b64_img: str, prompt: str) -> bytes:
    base = base_url.rstrip("/")
    # Normalize root host (strip trailing /v1 or /v1beta to build clean candidates)
    root = re.sub(r"/(v1beta|v1)$", "", base)

    # 0. APIMart async /v1/images/generations workflow
    if "apimart" in root.lower():
        return call_apimart_async(root, api_key, model, mime, b64_img, prompt)

    # 1. Try Gemini native generateContent first
    gemini_url = f"{root}/v1beta/models/{model}:generateContent"
    gemini_payload = {
        "contents": [
            {
                "role": "user",
                "parts": [
                    {"text": prompt},
                    {"inlineData": {"mimeType": mime, "data": b64_img}},
                ],
            }
        ],
        "generationConfig": {
            "responseModalities": ["IMAGE", "TEXT"],
            "imageConfig": {"aspectRatio": "16:9"},
        },
    }

    errors = []
    for auth_name, auth_headers in [
        ("x-goog-api-key", {"x-goog-api-key": api_key}),
        ("Bearer", {"Authorization": f"Bearer {api_key}"}),
    ]:
        status, body = http_post_json(gemini_url, auth_headers, gemini_payload)
        if status == 200 and isinstance(body, dict):
            img_bytes = extract_image_bytes_from_gemini(body)
            if img_bytes:
                return img_bytes
            errors.append(f"Gemini({auth_name}) 200 but no image in response: {str(body)[:220]}")
        else:
            errors.append(f"Gemini({auth_name}) HTTP {status}: {str(body)[:220]}")
            if status in (400, 404):
                break  # Don't repeat auth variant on 404/400

    # 2. Fallback: Try OpenAI-compatible /v1/chat/completions
    oai_url = f"{root}/v1/chat/completions"
    oai_payload = {
        "model": model,
        "messages": [
            {
                "role": "user",
                "content": [
                    {"type": "text", "text": prompt},
                    {"type": "image_url", "image_url": {"url": f"data:{mime};base64,{b64_img}"}},
                ],
            }
        ],
        "modalities": ["image", "text"],
    }
    status, body = http_post_json(oai_url, {"Authorization": f"Bearer {api_key}"}, oai_payload)
    if status == 200 and isinstance(body, dict):
        img_bytes = extract_image_bytes_from_openai(body)
        if img_bytes:
            return img_bytes
        errors.append(f"OpenAI-chat 200 but no image: {str(body)[:220]}")
    else:
        errors.append(f"OpenAI-chat HTTP {status}: {str(body)[:220]}")

    raise RuntimeError("All API protocol attempts failed:\n  - " + "\n  - ".join(errors))


def process_one(scene_id: str, map_type: str, base_url: str, api_key: str, model: str, src_dir: Path, out_dir: Path, target_size: tuple[int, int]):
    cfg = SCENES[scene_id]
    src = src_dir / cfg["src"]
    mime, b64_img = encode_image_for_api(src)
    prompt = cfg["depth_prompt"] if map_type == "depth" else cfg["normal_prompt"]
    print(f"[{scene_id}:{map_type}] Requesting from API...", flush=True)
    raw_bytes = call_image_edit(base_url, api_key, model, mime, b64_img, prompt)
    im = Image.open(io.BytesIO(raw_bytes)).convert("RGB")
    orig_size = im.size
    if im.size != target_size:
        im = im.resize(target_size, Image.Resampling.LANCZOS)
    out_path = out_dir / f"{scene_id}-{map_type}.webp"
    im.save(out_path, format="WEBP", quality=WEBP_QUALITY, method=6)
    print(f"[{scene_id}:{map_type}] Saved {out_path} (API={orig_size} -> aligned={im.size})", flush=True)
    return out_path


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--env", default=os.path.expanduser("~/.env.ai"))
    parser.add_argument("--src-dir", required=True, help="Directory containing scene1/001.png, scene2/001.png, scene3/004.png")
    parser.add_argument("--out-dir", default=str(Path(__file__).resolve().parent.parent / "public" / "assets"))
    parser.add_argument("--scenes", default="dunhuang,cyber,watch")
    parser.add_argument("--types", default="depth,normal")
    parser.add_argument("--width", type=int, default=1920)
    parser.add_argument("--workers", type=int, default=3)
    args = parser.parse_args()

    env = load_env(Path(args.env))
    base_url = env.get("GEMINI_BASE_URL") or env.get("OPENAI_BASE_URL") or env.get("BASE_URL")
    api_key = env.get("GEMINI_API_KEY") or env.get("OPENAI_API_KEY") or env.get("API_KEY")
    model = env.get("GEMINI_IMAGE_MODEL") or env.get("IMAGE_MODEL") or env.get("MODEL") or "gemini-nano-banana-3"

    if not base_url or not api_key:
        print(f"Missing BASE_URL or API_KEY in {args.env}. Found keys: {list(env.keys())}", file=sys.stderr)
        sys.exit(1)

    print(f"Loaded config from {args.env} | BASE_URL={base_url} | MODEL={model} | API_KEY=<redacted>", flush=True)

    src_dir = Path(args.src_dir).expanduser()
    out_dir = Path(args.out_dir).expanduser()
    out_dir.mkdir(parents=True, exist_ok=True)

    scene_list = [s.strip() for s in args.scenes.split(",") if s.strip()]
    type_list = [t.strip() for t in args.types.split(",") if t.strip()]

    # First export aligned high-res color plates
    target_sizes = {}
    for sid in scene_list:
        src = src_dir / SCENES[sid]["src"]
        im = Image.open(src).convert("RGB")
        target_h = round(im.height * args.width / im.width)
        target_size = (args.width, target_h)
        target_sizes[sid] = target_size
        color_out = out_dir / f"{sid}-color.webp"
        im_resized = im.resize(target_size, Image.Resampling.LANCZOS) if im.size != target_size else im
        im_resized.save(color_out, format="WEBP", quality=WEBP_QUALITY, method=6)
        print(f"[{sid}:color] Exported {color_out} ({im.size} -> {target_size})", flush=True)

    tasks = [(sid, mtype) for sid in scene_list for mtype in type_list]
    failed = []
    with ThreadPoolExecutor(max_workers=args.workers) as ex:
        futs = {
            ex.submit(process_one, sid, mtype, base_url, api_key, model, src_dir, out_dir, target_sizes[sid]): (sid, mtype)
            for sid, mtype in tasks
        }
        for fut in as_completed(futs):
            sid, mtype = futs[fut]
            try:
                fut.result()
            except Exception as e:
                print(f"[{sid}:{mtype}] FAILED: {e}", file=sys.stderr, flush=True)
                failed.append((sid, mtype))

    if failed:
        sys.exit(2)
    print("All assets extracted and aligned successfully!", flush=True)


if __name__ == "__main__":
    main()
