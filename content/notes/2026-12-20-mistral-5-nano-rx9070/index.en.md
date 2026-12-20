---
title: "Mistral 5 Nano on a single RX 9070: the llama.cpp config that works"
date: 2026-12-20
summary: "Running NemoChonk-Nano-95B-A7B (Mistral 5 Nano) on one 16 GB AMD GPU with 64 GB of system RAM: the exact llama.cpp flags, measured numbers, and the optimizations that did not work."
---

Mistral 5 Nano (`NemoChonk-Nano-95B-A7B-Preview`) landed on December 17, 2026 — a 95 B-parameter mixture-of-experts model with only ~7 B active per token, native sparse attention, MTP, and vision. Three days later it runs as the daily driver on my Fedora box: one Radeon RX 9070 (16 GB VRAM) and 64 GB of DDR5. Here is the configuration that works, with measured numbers.

## The hardware math

The model ships as MXFP4 experts (~55 GB) — too big. The useful trick is llama.cpp's `--cpu-moe`: the 512 routed experts (98% of the weights) stay in system RAM and stream to the GPU per token, while attention and dense layers run on the GPU. That makes the **UD-IQ3_XXS** build (41.4 GB) fit in 64 GB of RAM:

```
Mem:  61 GB total | ~16 GB used | weights live in page cache, GPU holds ~13 GB
```

One warning from the community that held true: **never go below ~3 bits on the experts.** They were trained in 4-bit MXFP4, and 2-bit requantizations produce infinite reasoning loops. IQ3_XXS sits just above that cliff.

## The config

llama.cpp **b13534, Vulkan nightly** (the architecture merged in master on day one; ROCm nightlies are currently disabled upstream, so Vulkan is the AMD path). Served by a systemd user unit:

```bash
llama-server \
  --model NemoChonk-Nano-95B-A7B-Preview-UD-IQ3_XXS.gguf \
  --mmproj mmproj-F16.gguf --no-mmproj-offload \
  --alias mistral-5-nano \
  --ctx-size 262144 --cpu-moe --n-gpu-layers 99 \
  --cache-type-k q8_0 --cache-type-v q8_0 \
  --spec-draft-model mtp-NemoChonk-Nano-95B-A7B-Preview-Q8_0.gguf \
  --spec-draft-n-max 2 \
  -ub 8192 \
  -cram 1024 --cache-disk ~/.cache/mistral-nano/prompts \
  --temp 1.0 --top-p 1.0 --min-p 0.005
```

What each choice does:

- `--cpu-moe` + `-ngl 99` — experts from RAM, everything else on the GPU. The decode path is DDR5-bandwidth-bound no matter which GPU backend you use.
- `--ctx-size 262144` — the model officially supports 1M tokens, but its sparse attention (DSA) plus only 8 of 72 layers keeping KV makes context cheap: ~1.5 GB per 128K. 256K fits with headroom.
- `q8_0` KV cache — halves KV memory, near-lossless.
- The **MTP draft head** with 2 draft tokens — ~50% acceptance, worth +10–15% decode.
- `-ub 8192` — the single biggest prefill win: **180 → 380 t/s**. 16384 adds nothing more.
- `--no-mmproj-offload` — the vision encoder runs on CPU. On-GPU it ate 3.3 GB of VRAM and *dropped* prefill from 380 to 257 t/s. Image prompts cost a few extra seconds of encode; text is the workhorse.
- Sampling follows Mistral's model card: `temp 1.0, top_p 1.0, min_p 0.005`.

## Measured results

| Metric | Result |
| --- | ---: |
| Decode, short context | 21–24 t/s |
| Decode, 48K context loaded | 21–22 t/s |
| Prefill, 4K prompt | ~400 t/s |
| Prefill, at 35K / 70K context depth | 397 / 399 t/s |
| Vision round-trip (CPU encoder) | ~6 s encode, correct OCR |

The number to care about is the last prefill row: **throughput is flat with context depth.** Dense attention degrades as the cache grows; here it doesn't, because Nano's native sparse attention selects its top-k cells per token — and it works on Vulkan. MoE buys parameter efficiency, not context efficiency; the flat curve is the sparse attention doing its job.

## Things I tried that did not work

- **`--moe-cache-fit` (VRAM expert cache):** helped prefill less than `-ub 8192` and made decode *worse* — the big ubatch compute buffer and the cache fight over the same 16 GB. Mutually exclusive on this card.
- **chonk.cpp v1.2.1 (Vulkan release):** its headline 100+ t/s numbers are CUDA-specific (PCIe copy-engine overlap, CUDA graphs). On AMD it was ~20% slower than stock llama.cpp. Deleted.
- **ROCm/HIP for gfx1201:** upstream Linux ROCm nightlies are disabled, and the custom ops (GDP linear attention, DSA, IQ3 dequant) land Vulkan-first. The decode wall is RAM bandwidth anyway — at ~22 t/s we're already at 70–80% of what DDR5 can stream.
- **Concurrency:** 4 parallel requests only lift aggregate throughput from 24 to 29 t/s. Different tokens route to different experts, so every stream pays its own full RAM toll. This box is a single-operator machine.

## One honest caveat

llama.cpp's cross-chat prompt-prefix reuse (`--cache-reuse`) is **disabled when a vision projector is loaded**. Within a chat, follow-ups are fast (the slot keeps its KV cache), and exact prompt reloads come off the disk cache — but a *new* chat with a large agent system prompt (OpenCode sends ~100K+ tokens including MCP tool schemas) re-prefills the whole thing: minutes, not seconds. Trimming MCP servers is the real fix. Vision and instant agent-session starts are mutually exclusive in llama.cpp today; pick per use case.

## Summary

A 95B MoE at 22 t/s with 256K context, vision, and tool calling on one 16 GB consumer GPU and 64 GB of RAM — mostly thanks to `--cpu-moe`, a well-timed `-ub 8192`, and the model's own sparse attention. The remaining ceiling is memory bandwidth, and no backend swap will negotiate with physics.
