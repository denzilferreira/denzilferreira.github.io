---
title: "One GPU, five models: local video generation and Remotion on an RX 9070"
date: 2026-12-22
lastmod: 2026-12-22
summary: "Adding a 5B video model and a local React-to-MP4 renderer to the self-hosted AI box: FastWan 2.2 at ~27 s for 2 s 480p and ~55 s for 5 s 480p with Nano still resident on 8.4 GiB, ~3 min for 5 s 720p, the ffmpeg-free H.264 fix, and a Remotion pipeline wired to the same stack."
cover:
  image: images/banner.png
  relative: true
  hiddenInSingle: true
---

![Wide cinematic banner with a film strip and GPU, reading WAN 2.2 + REMOTION and ONE GPU FIVE MODELS](images/banner.png)

[The previous stack note](../2026-12-20-local-ai-stack) covered four models on one Radeon RX 9070: Mistral 5 Nano for chat and vision, LFM3 Audio for speech recognition, Kokoro for text-to-speech, and Z-Image Turbo for images. This one adds the motion half — a fifth model for generative video, plus something that is not a model at all: a local Remotion renderer for deterministic React-to-MP4 compositions. Same box, same API key, now on five ports, reachable over the LAN and the tailnet.

## The stack now

| Port | Runtime | Model | Job |
| --- | --- | --- | --- |
| 8080 | llama.cpp (Vulkan1 + iGPU vision) | Mistral 5 Nano (95B-A7B MoE), UD-IQ3_XXS | chat, agents, vision |
| 8081 | llama.cpp (CPU, `--device none`) | LFM3 Audio 2B, Q4_K_M | speech recognition |
| 8082 | Kokoro FastAPI (Docker, CPU) | Kokoro-82M | text-to-speech |
| 8083 | stable-diffusion.cpp (Vulkan1, bursty) | Z-Image Turbo, Q4_K + Qwen3-4B | image generation |
| 8084 | stable-diffusion.cpp (Vulkan1, 7 GiB budget) | FastWan 2.2 TI2V-5B, Q8_0 + UMT5-XXL Q8_0 + Wan2.2 VAE | video generation |

All five are systemd user units, enabled at boot, listening on `0.0.0.0` behind one shared bearer key. They answer on the LAN (`http://192.168.86.217:8084`) and over Tailscale, both by IP and by MagicDNS name (`http://koivo.tail525c0e.ts.net:8084`). Z-Image and FastWan run the same `sd-server` binary — stable-diffusion.cpp's server gained video generation, so video needed no new runtime at all.

The work is split three ways: the RX 9070 (Vulkan1) holds Nano's main model and bursts Z-Image and FastWan onto the card; the Ryzen 7800X3D's Raphael iGPU (Vulkan0, 2 CUs, 30.9 GiB of GTT) drives the desktop and holds Nano's vision projector; the CPU runs LFM3 Audio, Kokoro, and Remotion.

{{< mermaid >}}
flowchart LR
  laptop["💻 Laptop — OpenCode<br/>one shared API key"]
  phone["📱 Phone"]

  subgraph koivo["koivo — Fedora · RX 9070 16 GB + Raphael iGPU · DDR5 64 GB"]
    direction LR
    p8080[":8080 llama.cpp Vulkan1<br/><b>Mistral 5 Nano</b> · chat + vision"]
    p8081[":8081 llama.cpp CPU<br/><b>LFM3 Audio 2B</b> · speech recognition"]
    p8082[":8082 Docker, CPU only<br/><b>Kokoro-82M</b> · text-to-speech"]
    p8083[":8083 sd-server Vulkan1<br/><b>Z-Image Turbo</b> · images"]
    p8084[":8084 sd-server Vulkan1 · 7 GiB cap<br/><b>FastWan 2.2 TI2V-5B</b> · video"]
    rem["Remotion 4 — Node + headless Chromium + FFmpeg<br/>CPU only · deterministic MP4"]
    igpu["Raphael iGPU (Vulkan0) · 512 MiB + 30.9 GiB GTT<br/>desktop + Nano vision projector"]
    exp["Nano experts IQ3_XXS ≈ 41 GB<br/>in system RAM"]
    zw["Z-Image Q4_K + Qwen3-4B<br/>streamed from RAM, 5 min TTL"]
    ww["FastWan Q8_0 + UMT5-XXL + VAE ≈ 12 GB<br/>streamed from RAM, 7 GiB VRAM budget"]
  end

  laptop --> p8080 & p8081 & p8082 & p8083 & p8084
  laptop -->|writes compositions| rem
  phone --> p8080

  p8080 -.stream per token.-> exp
  p8080 -.vision projector.-> igpu
  p8083 --- zw
  p8084 --- ww
{{< /mermaid >}}

Two runtime notes from opening the ports. First, Z-Image and FastWan were originally bound to `127.0.0.1`; switching them to `0.0.0.0` was not enough for the MagicDNS hostname. `sd-server` has a DNS-rebinding guard that only accepts `Host` headers that are IP literals, `localhost`, or explicitly allowlisted origins, so a hostname request got `403 {"error":"Request origin is not allowed"}`. Adding `--cors-origins http://koivo.tail525c0e.ts.net:8083,https://koivo.tail525c0e.ts.net:8083` (and the `:8084` pair) fixed it. IP access worked the whole time.

## Video: FastWan 2.2 TI2V-5B

The 16 GB candidate list for late 2026 is honest about trade-offs. HunyuanVideo 1.5 brings better text rendering but an extra Qwen2.5-VL encoder and a heavier denoise; LTX-2.3/2.5 is 22B plus a 12B Gemma encoder plus audio VAEs and would be streaming from RAM for 10–30 minutes a clip; Wan 2.1 1.3B is tiny and draft-quality. **FastWan 2.2 TI2V-5B** is the one purpose-built for this class of card: a 5B Wan 2.2 variant, Apache-2.0, distilled to **3 LCM steps** with a fixed sigma schedule, supporting both text-to-video and image-to-video at 480p and 720p.

The weights are three GGUF/safetensors files, ~12 GB total:

- `FastWan2.2-TI2V-5B-q8_0.gguf` — 5.04 GiB diffusion model
- `umt5-xxl-encoder-Q8_0.gguf` — 5.63 GiB text encoder
- `wan2.2_vae.safetensors` — 1.31 GiB VAE

The unit mirrors Z-Image's burst pattern:

```bash
sd-server \
  --diffusion-model FastWan2.2-TI2V-5B-q8_0.gguf \
  --vae wan2.2_vae.safetensors \
  --t5xxl umt5-xxl-encoder-Q8_0.gguf \
  --offload-to-cpu --max-vram 7 \
  --attn-type diffusion=flash \
  --sampling-method lcm --steps 3 --cfg-scale 1.0 \
  --sigmas 1,0.757,0.522,0 \
  --vae-tiling --vae-tile-size 256x256 \
  --weight-residency-ttl 300 \
  --listen-ip 0.0.0.0 --cors-origins http://koivo.tail525c0e.ts.net:8084 \
  --listen-port 8084 --api-key-file ~/.config/lfm3-audio/api_key
```

`--offload-to-cpu` keeps the ~12 GB of weights in RAM and streams them in; `--max-vram 7` caps the device budget so the 5B diffusion model and tiled VAE decode fit beside Nano's 8.4 GiB on the 16 GB card.

The API is sd-server's native async family, not OpenAI-shaped: `POST /sdcpp/v1/vid_gen` returns a job, `GET /sdcpp/v1/jobs/{id}` reports progress, and the finished job carries a base64 MP4. Frames snap to `4n+1`, so 81 frames at 16 fps is a 5.06 s clip. (The OpenAI and A1111 endpoints on sd-server remain image-only.)

### The missing H.264 encoder

The first render finished its diffusion work in 26.7 s and then failed at the last step:

```text
FFmpeg exited with status 8: Unknown encoder 'libx264'
```

Fedora's `ffmpeg-free` ships decoders and `libopenh264`, but not `libx264`, and sd-server hardcodes `-c:v libx264` for MP4 output. Rather than installing a full third-party FFmpeg, the fix is a small wrapper selected with `SD_FFMPEG_PATH`:

```bash
#!/usr/bin/env bash
args=()
for a in "$@"; do
  case "$a" in
    libx264)    args+=("libopenh264") ;;
    libmp3lame) args+=("aac") ;;
    *)          args+=("$a") ;;
  esac
done
exec /usr/bin/ffmpeg "${args[@]}"
```

The output is H.264 Constrained Baseline in `yuv420p` — less compression-efficient than x264, but a perfectly ordinary MP4 that plays everywhere.

## Measured on the RX 9070

All video numbers below are with **all five services running** — `mistral-nano.service` resident at 8.4 GiB on the RX 9070 (vision projector on the iGPU), LFM3 Audio on CPU, Z-Image idle. Wall time is submit-to-saved-MP4; peak and free VRAM come from `/sys/class/drm/card1/device/mem_info_vram_*`.

| Clip | Resolution | Frames | Prompt | Sampling | VAE decode | Peak card | Min free | Total wall |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 2.06 s text-to-video | 832×480 | 33 | 1.1–3.2 s cold / 28 ms cached | 3.2–6.4 s | 19.3–20.7 s | 14.24 GiB | 1.68 GiB | **~27–30 s** |
| 5.06 s text-to-video | 832×480 | 81 | 1.1 s | 6.4 s | 47.4 s | 14.59 GiB | 1.33 GiB | **55 s** |
| 5.06 s text-to-video | 1280×720 | 81 | 2.6 s | 16.0 s | 172.8 s | 14.80 GiB | 1.12 GiB | **193 s** (~3.2 min) |
| 2.06 s image-to-video | 832×480 | 33 | 1.1 s (+ image encode) | 3.2 s | 19.6 s | 14.32 GiB | 1.60 GiB | **25 s** |

**VAE decode is the bottleneck**, not the diffusion model: 70–90% of wall time goes into decoding latent frames back to pixels. Larger tiles made it worse — a single 832×480 tile decoded in 24.7 s versus 19.4 s at 256×256 — so the default small tiling stays. The practical rule: 480p clips are roughly a minute for five seconds; 720p is a patient coffee-break render, not a preview loop.

{{< video src="images/lantern.mp4" poster="images/lantern-poster.jpg" caption="FastWan 2.2 TI2V-5B — text-to-video, 81 frames at 832×480 (5.06 s), 55 s with Nano still resident." >}}

{{< video src="images/paper-boat.mp4" poster="images/paper-boat-poster.jpg" caption="FastWan 2.2 TI2V-5B — text-to-video, 81 frames at 1280×720 (5.06 s), 193 s with Nano still resident." >}}

Image-to-video takes a still as the first frame. Here the starting point is a Z-Image Turbo still (832×480, generated in ~8 s warm), animated by FastWan:

{{< video src="images/lantern-i2v.mp4" poster="images/lantern-i2v-poster.jpg" caption="Image-to-video: a Z-Image still of a snowy lantern street becomes a 33-frame, 2.06 s clip in ~25 s (including VAE encoding of the first frame), with Nano resident." >}}

## VRAM etiquette, updated

The earlier rule — stop Nano before a real clip — is gone. A few changes let all five services stay up while FastWan renders:

- **Nano's main model stays on the discrete GPU; its vision projector moves to the iGPU.** `--device Vulkan1` pins the 95B MoE's attention and dense layers to the RX 9070; `--mmproj-device Vulkan0` puts the 1.67 GiB mmproj on the Ryzen's Raphael iGPU. Nano's discrete-GPU footprint drops from 10.9 GiB to **8.4 GiB**, leaving ~6.6 GiB free at idle. The trade-off: encoding a 1 MP image takes ~59 s on the iGPU (62 s on CPU, 5 s on the dGPU), fine for occasional images. The iGPU has 512 MiB dedicated VRAM plus 30.9 GiB of GTT, and already drives the desktop (~2 GB); it is useful for small auxiliary pieces, but not for the big diffusion models — Z-Image on its 2 CUs did not finish a 1024×1024 image in 5 minutes. LFM3 on the iGPU was also slower than CPU (~2.9 s vs 2.1 s for a 17.7 s clip).
- **LFM3 Audio moved to the CPU.** `-ngl 0 --device none --no-mmproj-offload --no-op-offload` frees its 1.96 GiB of VRAM at zero GPU cost. CPU transcription is ~1.2–2.1 s for a 12–18 s clip versus 0.23 s warm on the GPU — a fair trade for freeing 2 GiB.
- **FastWan runs under a 7 GiB VRAM budget.** `--offload-to-cpu` keeps its ~12 GB of weights in RAM; `--max-vram 7` caps device allocations. With Nano still at 10.9 GiB, that cap was too tight: the VAE decode spilled to host memory and a 5 s 480p clip slowed from 56 s to 237 s. With Nano at 8.4 GiB, the same 7 GiB budget fits cleanly and restores baseline speed (55 s for 5 s 480p, 25 s for 2 s 480p, 193 s for 5 s 720p).
- **Z-Image and FastWan remain bursty, not co-resident.** `--weight-residency-ttl 300` releases weights from RAM and VRAM five minutes after the last job, and idle servers hold ~0 VRAM. Z-Image peaks around 4.2 GiB on top of Nano (~12.5 GiB card total), while FastWan peaks at 14.2–14.8 GiB; each fits alongside Nano, but running both diffusion jobs at once still does not — they share one 16 GB card with roughly 1–1.7 GiB to spare. The 64 GB of DDR5 is never the constraint: ~35 GiB stays available even with Nano, FastWan, and the rest loaded.

## One tool for both directions: `wan_generate`

The OpenCode plugin at `~/.config/opencode/plugins/wan-video/` registers a single `wan.generate` tool. It takes `prompt`, an optional image path for image-to-video, and optional `width`, `height`, `frames`, `fps`, and `seed`; it aligns dimensions to 32 and frames to `4n+1`, submits the async job, polls until done, decodes the MP4 to `~/Videos/generated/`, and returns the path, dimensions, frame count, duration, and seed:

```text
Saved ~/Videos/generated/2026-12-22T15-52-03-the-red-paper-lantern-sways-gently-in-the-evenin.mp4
  (832x480, 33 frames @ 16 fps, ~2.06 s, seed 4242)
```

Both text-to-video and image-to-video went through the tool end-to-end. The image path accepts PNG, JPEG, or WebP — typically the output of `zimage.generate` from the Z-Image plugin.

## Remotion: the non-model half

Remotion is not a model and does not use the GPU. It is a local Node/React renderer: every frame is a React component evaluated at a frame number in headless Chromium, captured as pixels, and piped to FFmpeg. That makes it deterministic and reproducible — the same props and frame produce the same output every time — and it runs happily on the CPU while Nano keeps the GPU.

The project lives at `~/Videos/remotion`, scaffolded with the official blank template and all 14 Remotion Agent Skills:

```bash
npx create-video@latest --yes --blank --skills remotion
```

The skills land in `.agents/skills/` (`remotion-best-practices`, `remotion-create`, `remotion-markup`, `remotion-render`, `remotion-captions`, `remotion-docs`, and eight more). Adding `"skills": ["~/Videos/remotion/.agents/skills"]` to `~/.config/opencode/opencode.json` makes OpenCode advertise them, so the agent writes compositions using Remotion's rules instead of reinventing them: frame-driven animation only, `useCurrentFrame` isolated in the smallest components, `spring` and `interpolate` with clamped extrapolation, no CSS transitions. The project's `AGENTS.md` documents the local stack for future agent sessions.

A short excerpt from the demo composition — every animated property is a pure function of the frame:

```tsx
const frame = useCurrentFrame();
const { fps } = useVideoConfig();
const progress = spring({
  frame: frame - start,
  fps,
  config: { damping: 18, stiffness: 140, mass: 0.8 },
});

return (
  <div style={{
    opacity: interpolate(progress, [0, 1], [0, 1], { extrapolateRight: "clamp" }),
    translate: interpolate(progress, [0, 1], ["0px 26px", "0px 0px"], {
      extrapolateRight: "clamp",
    }),
  }}>
```

The composition below is `LocalStackDemo`: 180 frames at 30 fps, 1280×720 (6 s), with staggered spring entrances for each service, a frame-driven radial sweep, and an animated ring halo. `npm run lint` (ESLint + `tsc`) passes, and a warm render takes **3.4 s** for the full 6 s 720p MP4 with the bundle cached — faster than realtime on the Ryzen 7 7800X3D, with the GPU left to Nano.

{{< video src="images/remotion-demo.mp4" poster="images/remotion-demo-poster.jpg" caption="Remotion 4 LocalStackDemo — 180 frames at 30 fps, 1280x720, rendered to H.264 MP4 in 3.4 s on the CPU." >}}

The commands are the usual Remotion ones:

```bash
cd ~/Videos/remotion
npm run dev                                  # Remotion Studio preview
npm run lint                                 # ESLint + TypeScript
npx remotion render LocalStackDemo out/local-stack-demo.mp4
npx remotion still LocalStackDemo out/preview.png --frame=90
```

## Where the two halves meet

The interesting part is that the deterministic renderer and the local models share one workspace:

- **Mistral 5 Nano + OpenCode** write the React composition — layout, typography, animation curves, tool calls.
- **Z-Image Turbo** (`:8083`) produces stills, backgrounds, and posters in ~8 s.
- **FastWan 2.2** (`:8084`) produces short generative B-roll, either text-to-video or image-to-video seeded with a Z-Image still.
- **Kokoro** (`:8082`) generates the voiceover from a script.
- **LFM3 Audio** (`:8081`) transcribes narration so the `remotion-captions` skill can turn it into synced subtitles.

Copy the chosen assets into the project's `public/` folder, reference them with `staticFile(...)`, and render. Titles, lower thirds, transitions, and subtitles stay deterministic and editable in code; the models supply the raw imagery, footage, and voice. No cloud API is involved at any point.

## Summary

All five services and the renderer stay up together, behind one key on ports 8080–8084, reachable across the LAN and tailnet. The new pieces fit the same pattern as the first four: GGUF weights, a systemd unit, an async HTTP job, and a thin OpenCode tool. The measured reality is modest and useful — with Nano still holding 8.4 GiB of the RX 9070, a 2 s 480p clip takes ~27 s, 5 s at 480p 55 s, 5 s at 720p about three minutes, and a 6 s 720p Remotion composition 3.4 s on the CPU, while LFM3 transcribes on CPU and Nano's vision projector lives on the iGPU. FastWan provides the motion; Remotion makes it presentable.
