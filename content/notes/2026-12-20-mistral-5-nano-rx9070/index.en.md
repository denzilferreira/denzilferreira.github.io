---
title: "Mistral 5 Nano on a single RX 9070: the llama.cpp config that works"
date: 2026-12-20
lastmod: 2026-12-20
summary: "Running NemoChonk-Nano-95B-A7B (Mistral 5 Nano) on one 16 GB AMD GPU with 64 GB of system RAM: the exact llama.cpp flags, measured numbers, and the optimizations that did and did not work — a vision-vs-prefix-cache mixup, a 62-second image, and dropping the MTP draft head."
cover:
  image: images/mistral-preview.png
  relative: true
  hiddenInSingle: true
---

![Mistral AI logo](images/mistral-logo.png)

Mistral 5 Nano (`NemoChonk-Nano-95B-A7B-Preview`) landed on December 17, 2026 — a 95 B-parameter mixture-of-experts model with only ~7 B active per token, native sparse attention, MTP, and vision. Three days later it runs as the daily driver on my Fedora box: one Radeon RX 9070 (16 GB VRAM) and 64 GB of DDR5. Here is the configuration that works, with measured numbers.

## The hardware math

The model ships as MXFP4 experts (~55 GB) — too big. The useful trick is llama.cpp's `--cpu-moe`: the 512 routed experts (98% of the weights) stay in system RAM and stream to the GPU per token, while attention and dense layers run on the GPU. That makes the **UD-IQ3_XXS** build (41.4 GB) fit in 64 GB of RAM:

```
Mem:  61 GB total | ~14 GB used | weights live in page cache, GPU holds ~9 GB
```

One warning from the community that held true: **never go below ~3 bits on the experts.** They were trained in 4-bit MXFP4, and 2-bit requantizations produce infinite reasoning loops. IQ3_XXS sits just above that cliff.

## The config

llama.cpp **b13534, Vulkan nightly** (the architecture merged in master on day one; ROCm nightlies are currently disabled upstream, so Vulkan is the AMD path). Served by a systemd user unit:

```bash
llama-server \
  --model NemoChonk-Nano-95B-A7B-Preview-UD-IQ3_XXS.gguf \
  --mmproj mmproj-Q8_0.gguf \
  --alias mistral-5-nano \
  --ctx-size 262144 --cpu-moe --n-gpu-layers 99 \
  --cache-type-k q8_0 --cache-type-v q8_0 \
  -ub 8192 \
  -cram 1024 --cache-disk ~/.cache/mistral-nano/prompts --cache-disk-max-size 131072 \
  --cache-reuse 256 \
  --temp 1.0 --top-p 1.0 --min-p 0.005
```

What each choice does:

- `--cpu-moe` + `-ngl 99` — experts from RAM, everything else on the GPU. The decode path is DDR5-bandwidth-bound no matter which GPU backend you use.
- `--mmproj mmproj-Q8_0.gguf` — vision enabled, encoder on the GPU, self-quantized from the shipped F16 (`llama-quantize mmproj-F16.gguf mmproj-Q8_0.gguf q8_0`). Why: see the encoder round below.
- `--ctx-size 262144` — the model officially supports 1M tokens, but its sparse attention (DSA) plus only 8 of 72 layers keeping KV makes context cheap: ~1.5 GB per 128K. 256K fits with headroom.
- `q8_0` KV cache — halves KV memory, near-lossless.
- `-ub 8192` — the single biggest prefill win: **180 → 380 t/s**. 16384 adds nothing more.
- `-cram` + `--cache-disk` — a small RAM prompt cache backed by a large NVMe tier. Exact prompt prefixes reload from disk instead of re-prefilling, even across restarts. **This is the one that matters for agent use** — see the vision mixup below.
- `--cache-reuse 256` — additional cross-request reuse via KV shifting, for prefixes that are *misaligned* in the slot. Silently disabled while a vision projector is loaded; harmless to keep.
- Sampling follows Mistral's model card: `temp 1.0, top_p 1.0, min-p 0.005`.

## Measured results

| Metric | Result |
| --- | ---: |
| Decode, short context | ~24 t/s |
| Decode, ~50K context loaded | ~24 t/s |
| Prefill, 4K prompt | ~400 t/s |
| Prefill, at 35K / 70K context depth | 397 / 399 t/s |
| Prefill, 4K prompt with vision projector loaded | ~315 t/s |
| Image encode, 1 MP (encoder on CPU / on GPU) | 62 s / 5.2 s |
| Prefix reuse (shared 16K prefix, different question) | 14,381 / 16,429 tokens reused (87%) |
| Same test after a full restart (cold RAM, disk tier only) | 16,425 / 16,429 tokens reused |

The row to care about is the prefill depth one: **throughput is flat with context depth.** Dense attention degrades as the cache grows; here it doesn't, because Nano's native sparse attention selects its top-k cells per token — and it works on Vulkan. MoE buys parameter efficiency, not context efficiency; the flat curve is the sparse attention doing its job.

## The controlled tests: a vision mixup, an encoder in the wrong place, and dropping MTP

My first working config had vision (`--mmproj`) and the MTP speculative draft head enabled. Testing the next day removed both — and then a further test put vision back, which is the more instructive story.

**The vision-vs-cache mixup.** llama.cpp logs a warning whenever a vision projector is loaded: `cache_reuse is not supported by multimodal, it will be disabled`. Around the same time I watched an OpenCode chat cold-prefill ~155,000 tokens — its system prompt plus nine MCP servers' tool schemas — for eight and a half minutes before the first word. The warning looked like the obvious culprit: drop `--mmproj`, re-enable `--cache-reuse`, get fast starts. And it did get fast starts, so I wrote vision off as the price.

It was the wrong causal story. A controlled test with vision *back on* showed the warning is mostly noise for this workload: llama.cpp has two prefix-reuse mechanisms, and the multimodal path only disables one of them. `--cache-reuse` does KV *shifting* — rescuing a prefix that sits misaligned inside a slot, e.g. after a conversation branches. The **prompt cache** (`-cram` plus the `--cache-disk` NVMe tier) stores KV snapshots keyed by exact token prefix — and that is untouched by multimodal. Agent prompts are byte-identical up to the user message, so exact-match snapshots cover them. Measured with vision loaded: a shared 16K prefix reused 14,381 / 16,429 tokens (87%), and after a full restart with cold RAM the disk tier brought back 16,425 / 16,429. Decode and prefill unchanged (~24 and ~400 t/s). The real fix for the eight-minute starts was the disk cache tier, which simply did not exist yet when I made the vision call. Vision came back on — and with it, a second look at where the encoder should run, below.

The general lesson: when two changes land near each other and a symptom disappears, attribute carefully — I "fixed" the wrong thing and banked a false trade-off (fast chats *or* vision) for a day.

**Third round: where should the encoder live?** With vision back on, I had the F16 projector pinned to the CPU (`--no-mmproj-offload`) because early on it seemed to eat 3.3 GB of VRAM and slow prefill — and I claimed the CPU cost was "not measurable." That was lazy: I had never timed an actual image. When I finally did, a 1-megapixel image took **62 seconds** to encode on the CPU. Effectively, vision was broken.

Moving the encoder to the GPU (llama.cpp's default) made it **5.2 s — 12× faster** — with decode unchanged at ~24 t/s, VRAM up by 3.4 GB, and cold text prefill down ~20% (400 → 315 t/s). A better trade already, since the prompt cache makes cold prefills rare while every image pays the encode cost. But there was one more free lunch: no FP8 projector exists for this model (only F16/BF16 downloads, and FP8 matmuls are effectively NVIDIA-only in ggml anyway), yet `llama-quantize mmproj-F16.gguf mmproj-Q8_0.gguf q8_0` produces a **1.7 GB encoder that mtmd happily runs** — same 5 s encode, same decode, and quality held on every check (solid color, circle-on-blue, checkerboard, stripes). VRAM dropped from 13.3 to 9.9 GB total.

The honest wrinkle: the −20% prefill penalty is *identical* with the F16 and q8_0 encoders. So it is not VRAM pressure — it is mtmd graph overhead that appears whenever any projector is loaded. Shrinking the encoder doesn't recover it; only the prompt cache does, by making the penalty rare.

**MTP off, because it didn't earn its keep.** With the draft head and 2 draft tokens, acceptance was a healthy ~55% (mean length 2.1) — yet a fresh-instance A/B showed no gain:

| | MTP on | MTP off |
| --- | --- | --- |
| Decode, short (3 runs) | 23.7 / 25.7 / 24.3 | 23.3 / 25.1 |
| Decode, ~50K depth | 22.5 | 24.0 |

The reason is `--cpu-moe` again: the MTP draft head *also* streams its experts from RAM, so drafting spends the very bandwidth that its ~55% acceptance is trying to save — and at long context it's a small net loss. Dropped it; same speed, ~3.5 GB freed, simpler. (An earlier "+10–15%" I noted was a measurement artifact across different machine states; it did not survive a back-to-back test.)

## Things I tried that did not work

- **`--moe-cache-fit` (VRAM expert cache):** helped prefill less than `-ub 8192` and made decode *worse* — the big ubatch compute buffer and the cache fight over the same 16 GB. Mutually exclusive on this card.
- **chonk.cpp v1.2.1 (Vulkan release):** its headline 100+ t/s numbers are CUDA-specific (PCIe copy-engine overlap, CUDA graphs). On AMD it was ~20% slower than stock llama.cpp. Deleted.
- **ROCm/HIP for gfx1201:** upstream Linux ROCm nightlies are disabled, and the custom ops (GDP linear attention, DSA, IQ3 dequant) land Vulkan-first. The decode wall is RAM bandwidth anyway — at ~24 t/s we're already at 70–80% of what DDR5 can stream.
- **Concurrency:** 4 parallel requests only lift aggregate throughput from 24 to 29 t/s. Different tokens route to different experts, so every stream pays its own full RAM toll. This box is a single-operator machine.

## Summary

A 95B MoE at ~24 t/s with 256K context, usable vision and tool calling on one 16 GB consumer GPU and 64 GB of RAM — mostly thanks to `--cpu-moe`, a well-timed `-ub 8192`, the model's own sparse attention, a disk-backed prompt cache that makes agent session starts nearly free, and a self-quantized q8_0 vision encoder that fits in the spare gigabytes. Of the features I started experimenting by removing, only MTP stayed removed: the draft head pays the same RAM-bandwidth tax it was meant to dodge. Vision came back twice — first because the prompt cache, not `cache_reuse`, is what actually saves the prefix, then because a 62-second image turned out to be what "costs nothing measurable" really meant. The remaining ceiling is memory bandwidth, and no backend swap will negotiate with physics.
