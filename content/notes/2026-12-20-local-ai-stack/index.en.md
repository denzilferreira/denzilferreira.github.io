---
title: "One GPU, four models: the full local AI stack on an RX 9070"
date: 2026-12-20
lastmod: 2026-12-20
summary: "What a complete self-hosted AI box looks like on one 16 GB AMD card: Mistral 5 Nano for text and vision, LFM3 Audio for speech recognition, Kokoro for voices, and Z-Image Turbo for images — four services, one API key, one OpenCode client, and the VRAM etiquette that makes them coexist."
cover:
  image: images/banner.png
  relative: true
  hiddenInSingle: true
---

![Cinematic photo of a coffee cup on a wooden table by a rainy window](images/zimage-coffee.png)

[The previous note](../2026-12-20-mistral-5-nano-rx9070) covered the language model on this box. This one is the whole picture: four AI services running side by side on a Fedora machine with one Radeon RX 9070 (16 GB) and 64 GB of DDR5, all reachable from anywhere through Tailscale, all consumed daily from OpenCode.

## The stack

| Port | Engine | Model | Job |
| --- | --- | --- | --- |
| 8080 | llama.cpp (Vulkan) | NemoChonk-Nano-95B-A7B, UD-IQ3_XXS | chat, agent work, vision |
| 8081 | llama.cpp (Vulkan) | LFM3 Audio 2B, Q4_K_M | speech recognition |
| 8082 | Kokoro FastAPI (Docker, CPU) | Kokoro-82M | text-to-speech |
| 8083 | stable-diffusion.cpp (Vulkan) | Z-Image Turbo, Q4_K | image generation |

Four different runtimes, one pattern: each is a systemd user unit, `enabled` at boot, listening with the same API key, exposing an OpenAI-compatible endpoint. Nothing talks to a cloud API; the laptop and phone reach the box over Tailscale and it might as well be a SaaS.

{{< mermaid >}}
flowchart LR
  laptop["💻 Laptop — OpenCode"]
  phone["📱 Phone"]

  subgraph koivo["koivo — Fedora · RX 9070 16 GB · DDR5 64 GB"]
    direction TB
    subgraph VRAM["GPU VRAM ≈ 11.9 / 16 GB resident"]
      nl["Nano attention + dense + q8_0 vision encoder"]
      asrm["LFM3 Audio 2B (~2 GB)"]
      sdb["Z-Image weights — burst only,<br>released after 5 min idle"]
    end
    subgraph RAM["System RAM"]
      exp["Nano experts, IQ3_XXS ≈ 41 GB"]
      sdw["Z-Image Q4_K + Qwen3-4B encoder"]
      pcache[("NVMe prompt-cache tier")]
    end
    p8080[":8080 llama.cpp Vulkan<br/><b>Mistral 5 Nano</b> 95B-A7B · chat + vision"]
    p8081[":8081 llama.cpp Vulkan<br/><b>LFM3 Audio 2B</b> · speech recognition"]
    p8082[":8082 Docker, CPU only<br/><b>Kokoro-82M</b> · text-to-speech"]
    p8083[":8083 stable-diffusion.cpp Vulkan<br/><b>Z-Image Turbo</b> Q4_K · images"]
  end

  laptop -->|one shared API key| p8080 & p8081 & p8082 & p8083
  phone --> p8080

  p8080 -.stream per token.-> exp
  p8080 --- nl
  p8080 --- pcache
  p8081 --- asrm
  p8083 --- sdw --> sdb
{{< /mermaid >}}

The language model gets [its own write-up](../2026-12-20-mistral-5-nano-rx9070) — ~24 t/s decode, ~400 t/s prefill, 256K context, experts streamed from RAM. The other three are small enough to describe honestly in one sitting.

## Speech in: LFM3 Audio 2B

Liquid AI's LFM3 Audio is a 2B audio-language model, and llama.cpp serves it exactly like a vision model — the audio encoder rides on the `--mmproj` slot:

```bash
llama-server \
  --model LFM3-Audio-2B-Q4_K_M.gguf \
  --mmproj mmproj-LFM3-Audio-2B-Q8_0.gguf \
  --host 0.0.0.0 --port 8081 --api-key $KEY \
  --temp 0 -ngl 99 --ctx-size 8192
```

Whole model in VRAM (~2 GB), `temp 0` for transcription determinism, 8K context because an audio prompt is just a few thousand tokens. Transcription requests go to the standard `/v1/chat/completions` with the audio attached — the same API shape as any hosted transcription service, so clients don't special-case it.

## Speech out: Kokoro on the CPU

Kokoro is an 82M-parameter TTS model that punches far above its size. It runs in Docker (`ghcr.io/remsky/kokoro-fastapi-cpu`) on **purpose**: CPU inference is already real-time-plus for an 82M model, so it costs zero VRAM and zero DDR5 bandwidth contention with the language model's expert streaming. Port 8082, OpenAI-compatible `/v1/audio/speech`, voices switched by name. The division of labor is deliberate — GPU for things that need it, CPU for things that don't.

## Images: Z-Image Turbo, tonight's addition

The image-generation slot was the last gap. The candidate list for a 16 GB card in late 2026 is short and clear: Qwen-Image 2512 is heavier and slower (20B, ~50 steps, minutes per image on this class of hardware); FLUX.2 klein 4B is fast but weak at in-image text. **Z-Image Turbo** — Alibaba's 6B, 8-step distilled model, Apache-2.0 — is the one whose model card says "fits comfortably within 16 GB" and whose community benchmarks happen to be run on this exact GPU.

The runtime is [stable-diffusion.cpp](https://github.com/leejet/stable-diffusion.cpp), the diffusion sibling of llama.cpp: same GGUF world, same Vulkan backend, and since recently the same server style — `sd-server` ships as an official Linux Vulkan release binary and speaks three APIs (A1111-compatible `/sdapi/v1/txt2img`, OpenAI-compatible `/v1/images/generations`, and a native async API), plus a built-in web UI. The stack is three files:

```bash
sd-server \
  --diffusion-model z_image_turbo-Q4_K.gguf \
  --vae ae.safetensors \
  --llm Qwen3-4B-Instruct-2507-Q4_K_M.gguf \
  --offload-to-cpu \
  --attn-type diffusion=flash \
  --cfg-scale 1.0 \
  --weight-residency-ttl 300 \
  --listen-port 8083 --api-key-file ~/.config/lfm3-audio/api_key
```

The text encoder is literally a Qwen3-4B GGUF — prompt understanding via the same llama.cpp lineage. CFG 1.0 and 8 steps are the Turbo's tuned settings; no negative prompts, no sampler spelunking.

### VRAM etiquette

The interesting constraint: the language model keeps ~10 GB of VRAM resident *permanently*. Z-Image at full precision wants 13+. The truce has three clauses:

- **Q4_K quantization + `--offload-to-cpu`**: weights live in system RAM and stream to the GPU during sampling, keeping sd-server's footprint inside the ~5 GB of headroom. Measured total with both serving: 11.9 GB of 16.
- **`--weight-residency-ttl 300`**: five minutes after the last image, sd-server releases its weights and hands the memory back. Image generation is bursty; there is no reason to hold VRAM between bursts.
- **Q8_0 on disk for hero shots**: the full-quality diffusion weights are one path edit and a `systemctl --user stop mistral-nano` away. For anything that isn't a blog cover, the Q4_K output is indistinguishable at a glance.

Measured on the box, *while the language model stays up*: **12.8 s cold** (weights loading included), **8.3 s warm** at 1280×672. That matches the published RX 9070 XT numbers almost exactly.

### The quality that sold it

Two images from the first hour. A style test — watercolor fox, generated through the plugin below:

![Watercolor painting of a fox on a mossy rock](images/zimage-fox.png)

And the real acceptance test, in-image text, which is where small open models usually fall apart:

![Dark blog banner reading MISTRAL 5 NANO with a glowing neural network motif](images/banner.png)

Pixel-perfect lettering on the first attempt, from a Q4 quantization. (The coffee cup from the warm-run benchmark is equally respectable, but the banner is the one that stayed.)

## OpenCode as the one client

![Pixel-art cat typing at a glowing CRT that reads AI](images/pixel-cat.png)

(The cat is a local production too — the stack illustrating itself.)

All four services exist to be *used*, and the daily driver is OpenCode. Providers come from the discovery plugin (Nano shows up with its live capabilities, including vision); ASR and TTS are reached by the apps that need them. The new part is image generation as a **first-class agent tool** — a ~130-line plugin registers `zimage_generate` with a JSON-schema'd interface:

```ts
editor.add({
  name: "generate",
  description: "Generate an image with Z-Image Turbo (local stable-diffusion.cpp server)...",
  options: { namespace: "zimage" },
  input: {
    type: "object",
    properties: {
      prompt: { type: "string" },
      width:  { type: "integer" },
      height: { type: "integer" },
      seed:   { type: "integer" },
      steps:  { type: "integer" },
    },
    required: ["prompt"],
  },
  execute: async (input, context) => {
    const response = await fetch(`${baseURL}/sdapi/v1/txt2img`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ prompt: input.prompt, width: align(input.width ?? 1024),
                             height: align(input.height ?? 1024), steps: 8, cfg_scale: 1.0,
                             seed: input.seed ?? -1 }),
      signal: context.signal,
    })
    // decode base64 PNG, save to ~/Pictures/generated, return path + seed
  },
})
```

The model calls it like any other tool — asks for a size and a prompt, gets back `Saved …/2026-12-20T21-17-00-a-minimalist-blog-banner….png (1280x672, seed 3524815820882047000)`. The seed in the return value means "make it again but with the other hat" works. OpenCode hot-reloads plugins, so the tool appeared in the running session without a restart; both images above went through it.

## One honest caveat

While wiring the fourth service up I found the ASR unit dead — it had exited cleanly (`status 0/SUCCESS`) hours earlier and systemd's `Restart=on-failure` politely left it gone, because a clean exit is not a failure. `enabled` means "starts at boot", not "stays up". A service that should never die needs either `Restart=always` or a health-check watchdog; the ASR unit now has the former. Every service in the table got a curl-through smoke test before I called it done, which is how I'd recommend ending any "and one more thing" evening.

## Summary

A 95B-param MoE language model with vision, a speech recognizer, a voice, and an image generator — four models, four runtimes, one 16 GB AMD GPU, one key, one Tailscale hop, zero cloud calls. The glue is boring on purpose: systemd units, GGUF files, OpenAI-shaped endpoints. The interesting parts are the budgets — DDR5 bandwidth for the language model's experts, a five-minute VRAM lease for the diffusion model, and a CPU-only docker container for the thing that doesn't deserve GPU time at all. Total measured cost of the image stack joining the party: nobody notices. Eight seconds per picture, and the fox agrees.
