---
title: "HIP + Vulkan on an RX 9070: doubling Mistral 5 Nano prefill with ROCm"
date: 2026-12-24
lastmod: 2026-12-24
summary: "llama.cpp b13678 rebuilt with both HIP and Vulkan: the 95B MoE target runs on ROCm0 while the vision projector stays on the Raphael iGPU (Vulkan0). Prefill roughly doubles — 418 to 848 tok/s on a 47,539-token prompt — while decode stays ~27 tok/s, for ~1.95 GB more RX 9070 VRAM. The numbers, the FastWan coexistence test, and why production switched."
cover:
  image: images/benchmark.png
  relative: true
  hiddenInSingle: true
---

![Benchmark chart: HIP + Vulkan on an RX 9070 — prefill 417.6 to 847.5 tok/s at 47K depth, short decode 27.06 to 26.64 tok/s, VRAM used 7,580 to 9,530 MB](images/benchmark.png)

[The earlier Mistral 5 Nano note](../2026-12-20-mistral-5-nano-rx9070) settled on llama.cpp's Vulkan backend for a 95B-A7B MoE with `--cpu-moe`: the experts stay in system RAM and stream per token, so decode is bounded by DDR5 bandwidth (~27 tok/s on this box), while prefill runs the dense attention and dense layers on the RX 9070. That made ~418 tok/s prefill at 47K context the number to beat — and the one place where the GPU backend still had real headroom.

The Vulkan-only setup left one obvious experiment: try the HIP/ROCm path on `gfx1201` for b13678. The catch is that the isolated HIP build could not keep the vision projector on the Raphael iGPU's Vulkan device. The answer was to build **both backends into one llama.cpp binary** — target on `ROCm0`, vision projector on `Vulkan0`.

## The combined build

Exact upstream **b13678** (`8fc662071`), ROCm/HIP 7.2.1 on Fedora, built from source with both backends enabled:

```bash
HIPCXX="$(hipconfig -l)/clang" HIP_PATH="$(hipconfig -R)" \
  cmake -S llama.cpp -B build-hip-vulkan -G Ninja \
  -DCMAKE_BUILD_TYPE=Release \
  -DGGML_HIP=ON -DGGML_VULKAN=ON \
  -DGPU_TARGETS=gfx1201 \
  -DLLAMA_CURL=OFF -DLLAMA_BUILD_TESTS=OFF

cmake --build build-hip-vulkan --target llama-server -j 8
```

The resulting server exposes four devices:

```text
ROCm0:  AMD Radeon RX 9070 (16304 MiB, 16236 MiB free)
ROCm1:  AMD Ryzen 7 7800X3D 8-Core Processor
Vulkan0: AMD Ryzen 7 7800X3D 8-Core Processor (RADV RAPHAEL_MENDOCINO)
Vulkan1: AMD Radeon RX 9070 (RADV GFX1201)
```

Runtime placement keeps every production flag and sampling value unchanged:

```bash
llama-server \
  --model NemoChonk-Nano-95B-A7B-Preview-UD-IQ3_XXS.gguf \
  --mmproj mmproj-Q8_0.gguf \
  --device ROCm0 --mmproj-device Vulkan0 \
  --ctx-size 262144 --cpu-moe --n-gpu-layers 99 \
  -ub 8192 -cram 1024 --cache-reuse 256 \
  --cache-type-k q8_0 --cache-type-v q8_0 \
  --temp 1.0 --top-p 1.0 --min-p 0.005
```

`ROCm0` takes the main model on the discrete RX 9070; the vision projector stays on the iGPU's `Vulkan0`, so it adds no discrete-GPU VRAM.

## Fresh-instance benchmark

Method: stop only the Nano service, start a fresh server on an isolated port, warm up twice, and run the same production sampling. Short results are nine prompts per full run (three domains × three seeds); the table uses the combined 18-run figures across two fresh instances. Also run: a 47,539-token depth prompt and a 512-token repeat generation.

| Measurement | Vulkan b13678 | Combined HIP+Vulkan | Delta |
| --- | ---: | ---: | ---: |
| Short decode mean, 18 runs | **27.06 tok/s** | 26.64 tok/s | -1.6% |
| Short decode median | 27.14 tok/s | **27.38 tok/s** | +0.9% |
| Short decode range | 26.53–27.39 | 22.79–27.58 | occasional HIP dips |
| Short prefill mean | 31.6 tok/s | **64.0 tok/s** | **+103%** |
| Depth prefill (47,539 tokens) | 417.6 tok/s | **847.5 tok/s** | **+103%** |
| Depth decode | 25.08 tok/s | **25.28 tok/s** | +0.8% |
| Repeat prefill (163 tokens) | 68.2 tok/s | **153.9 tok/s** | **+126%** |
| Repeat decode (512 tokens) | 27.04 tok/s | **27.39 tok/s** | +1.3% |
| RX 9070 VRAM used | 7,580 MB | 9,530 MB | **+1,950 MB** |
| RX 9070 VRAM free | 8,724 MB | 6,774 MB | **-1,950 MB** |

The headline is prefill: **roughly 2× faster** on every prompt shape, including long-context depth. Decode is a statistical tie. The median is slightly higher with HIP, but the mean is slightly lower because HIP occasionally dips on a short run — 22.8 tok/s in the worst combined run versus a 26.5 tok/s floor on Vulkan. The first combined repeat run also produced a transient 22.27 tok/s decode; a fresh confirmation run read 27.39 tok/s. If you mostly stream long outputs, expect parity, not a speedup.

The cost is the extra ~1.95 GB of RX 9070 VRAM. Both the isolated HIP build and the combined build landed at 9,529–9,530 MB used during the benchmark; adding Vulkan for the iGPU projector cost nothing on the discrete card. The exact source of the extra HIP allocation was not isolated in this test.

## Vision still works — on the iGPU

The combined build was checked with a 512×512 test image containing a red square and a blue circle, served through the normal multimodal chat endpoint with the projector on `Vulkan0`. It answered correctly:

> "The image contains a red square and a blue circle."

The request reported 410 prompt tokens, 14.2 s prompt evaluation (vision encode on the 2-CU iGPU), and 24.5 tok/s decode. That preserves the earlier trade-off: image encoding is slow on the iGPU but uses iGPU GTT/RAM instead of competing for the RX 9070's VRAM, and it is fine for occasional images.

## FastWan coexistence: works, with less headroom

FastWan 2.2 video generation shares the same 16 GB card. It runs with `--offload-to-cpu --max-vram 7`, streaming its ~12 GB of weights from RAM and sizing device allocations to the live free VRAM. With the combined HIP+Vulkan Nano server resident, a 33-frame 832×480 FastWan job completed and Nano stayed healthy.

| Coexistence check (33 frames, 832×480) | Vulkan production resident | Combined HIP+Vulkan resident |
| --- | ---: | ---: |
| FastWan job status | completed | completed (both runs) |
| FastWan job time | 27.6 s | 26.2–37.0 s |
| RX 9070 peak VRAM used | 13,732 MB | 15,518–15,590 MB |
| RX 9070 minimum free VRAM | **2,572 MB** | **714–786 MB** |
| Nano server healthy afterward | yes | yes |

The video job still finishes, but minimum free VRAM drops from about 2.6 GB to under 0.8 GB — the direct consequence of Nano's ~1.95 GB larger footprint. That is the real trade-off for anyone co-hosting other GPU workloads: larger or longer renders will have less room and more CPU offload. On this box the iGPU drives the desktop and the RX 9070 is the dedicated inference card, so the extra VRAM was acceptable.

One non-HIP gotcha observed while testing: after a FastWan job, the first Nano request can be very slow if its mmapped CPU expert pages are cold (3–5 tok/s until page cache refills; production Vulkan showed the same thing after a cold start). Repeating a request warms it back to ~27 tok/s. It is a memory/page-cache effect from juggling a 41 GB target and FastWan's ~12 GB of CPU weights, not a backend regression.

## What did not work: Vulkan's MoE VRAM cache

Before the HIP test, b13678's `--moe-cache-fit` was re-tested on Vulkan. It selected a 3,512 MiB cache and helped long-prompt prefill slightly, but destroyed decode:

| Vulkan b13678 | Baseline | `--moe-cache-fit` |
| --- | ---: | ---: |
| Short decode mean | **27.03 tok/s** | 17.59 tok/s (-34.9%) |
| Depth decode | **25.08 tok/s** | 15.97 tok/s (-36.3%) |
| Repeat decode | **27.04 tok/s** | 17.21 tok/s (-36.4%) |
| Depth prefill | 417.6 tok/s | 440.3 tok/s (+5.4%) |
| RX 9070 VRAM used | 7,580 MB | 11,076 MB (+3,496 MB) |

On Vulkan the cache lookup/fill still runs through host-side operations in b13678, so every token pays the lookup overhead while gaining almost no prefill. Not viable.

## Production switch

The combined HIP+Vulkan build is now the production service: the systemd unit points at the combined binary and uses `--device ROCm0 --mmproj-device Vulkan0`. The previous Vulkan-only install is kept for rollback. After the switch, the live endpoint showed:

- Health 200, startup ~9 s.
- Four 128-token short generations: **27.36 tok/s mean decode**, 53–56 tok/s prefill.
- Multimodal request correctly described the test image; 27.04 tok/s decode on the vision path.
- RX 9070 VRAM: ~9,486 MB used / 6,818 MB free while idle and warmed.

The bottom line: a backend swap will not negotiate with DDR5 on decode — ~27 tok/s remains the memory-bandwidth ceiling for this 95B MoE with experts in RAM. But moving the target to HIP and keeping the vision projector on Vulkan roughly **halves time-to-first-token on cold prompts**, which is the number that makes an agent loop feel responsive. Worth the extra 1.95 GB on this card; measure your own co-resident GPU workload before copying the trade.
