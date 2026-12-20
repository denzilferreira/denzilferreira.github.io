---
title: "Mistral 5 Nano on a single RX 9070: the llama.cpp config that works"
date: 2026-12-20
lastmod: 2026-12-20
summary: "Running NemoChonk-Nano-95B-A7B (Mistral 5 Nano) on one 16 GB AMD GPU with 64 GB of system RAM: the exact llama.cpp flags, measured numbers, and the optimizations that did and did not work — including dropping vision and the MTP draft head."
---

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
- `--ctx-size 262144` — the model officially supports 1M tokens, but its sparse attention (DSA) plus only 8 of 72 layers keeping KV makes context cheap: ~1.5 GB per 128K. 256K fits with headroom.
- `q8_0` KV cache — halves KV memory, near-lossless.
- `-ub 8192` — the single biggest prefill win: **180 → 380 t/s**. 16384 adds nothing more.
- `-cram` + `--cache-disk` — a small RAM prompt cache backed by a large NVMe tier, so exact prompt prefixes reload from disk instead of re-prefilling, even across restarts.
- `--cache-reuse 256` — cross-request prefix reuse (KV shifting). This is the one that matters for agent use; see the vision trade-off below.
- Sampling follows Mistral's model card: `temp 1.0, top_p 1.0, min-p 0.005`.

## Measured results

| Metric | Result |
| --- | ---: |
| Decode, short context | ~24 t/s |
| Decode, ~50K context loaded | ~24 t/s |
| Prefill, 4K prompt | ~400 t/s |
| Prefill, at 35K / 70K context depth | 397 / 399 t/s |
| Prefix reuse (shared 16K prefix, different question) | 14,381 / 16,429 tokens reused (87%) |

The row to care about is the prefill depth one: **throughput is flat with context depth.** Dense attention degrades as the cache grows; here it doesn't, because Nano's native sparse attention selects its top-k cells per token — and it works on Vulkan. MoE buys parameter efficiency, not context efficiency; the flat curve is the sparse attention doing its job.

## Second round: dropping vision and the MTP draft head

My first working config had vision (`--mmproj`) and the MTP speculative draft head enabled. A controlled A/B the next day removed both.

**Vision off, on purpose.** llama.cpp disables cross-chat prefix reuse (`--cache-reuse`) whenever a vision projector is loaded. That was invisible until I watched an OpenCode chat cold-prefill ~155,000 tokens — its system prompt plus nine MCP servers' tool schemas — for eight and a half minutes before the first word. Within a single chat, follow-ups are fast (the slot keeps its KV), but every *new* chat re-prefilled the whole stable prefix because the only mechanism that could reuse it was switched off by the multimodal path. Dropping `--mmproj` re-enables `--cache-reuse`, and the shared-prefix test above (87% reused) confirms it. For a mostly-text agent box, fast session starts beat occasional image input. The `mmproj-F16.gguf` file stays on disk; re-enabling vision is one flag.

Worth noting what vision-on cost even aside from the cache: loading the F16 encoder on the GPU ate 3.3 GB of VRAM and *dropped* prefill from 380 to 257 t/s, so I had already pinned it to CPU (`--no-mmproj-offload`). Turning it off entirely just reclaimed the rest.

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

A 95B MoE at ~24 t/s with 256K context and tool calling on one 16 GB consumer GPU and 64 GB of RAM — mostly thanks to `--cpu-moe`, a well-timed `-ub 8192`, and the model's own sparse attention. The two features I started with, vision and MTP, both turned out to be net negatives *for this workload on this hardware*: vision because it disables the prefix reuse that agent chats depend on, MTP because the draft head pays the same RAM-bandwidth tax it was meant to dodge. The remaining ceiling is memory bandwidth, and no backend swap will negotiate with physics.
