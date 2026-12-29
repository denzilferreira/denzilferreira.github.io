---
title: "Strata v0.8.6 on Mistral 5 Nano: decode parity and 59% faster long-context prefill"
date: 2026-12-29
lastmod: 2026-12-29
summary: "Switching Mistral 5 Nano from llama.cpp b13735's fit-selected MoE cache to Strata v0.8.6 holds short decode near parity at 42.5 vs 42.1 tok/s, lifts 47K-context prefill by 59% (1,350 to 2,147 tok/s), and leaves ~0.7 GiB more VRAM free while keeping 262K context, tools, vision, and long-context retrieval."
cover:
  image: images/benchmark.png
  relative: true
  hiddenInSingle: true
---

![Benchmark chart: short decode is near parity at 42.5 tok/s for Strata v0.8.6 versus 42.1 tok/s for llama.cpp fit-cache, while 47K depth prefill is 59% faster at 2,147 versus 1,350 tok/s](images/benchmark.png)

The [fit-selected MoE cache](../2026-12-28-moe-cache-fit-mistral-nano) took Mistral 5 Nano's llama.cpp decode from 29.3 to 42.1 tok/s on the RX 9070. The next question was whether a different runtime — Strata v0.8.6 running the native Ultra `.strata` model — could beat that without giving up the 262,144-token context, native tools, vision, or the existing API surface.

Short answer: **not a universal decode win**. Short decode lands at parity: 42.5 tok/s mean across the isolated Strata runs versus 42.1 tok/s mean across llama.cpp's seven categories. Long-context prefill is the clear improvement — **1,350 to 2,147 tok/s (+59%)** — with about **0.7 GiB more free VRAM**. Decode on a long prompt is slower (52.2 vs 63.5 tok/s), and the shared short workloads are mixed. Production validation passed every client-facing check.

## What changed

| | llama.cpp fit baseline | Strata v0.8.6 |
| --- | --- | --- |
| Engine | llama.cpp b13735, HIP + Vulkan | Strata v0.8.6, HIP (gfx1201) |
| Model | NemoChonk Nano 95B-A7B UD-IQ3_XXS GGUF | NemoChonk Nano 95B-A7B Ultra `.strata` |
| Vision | mmproj on `Vulkan0` | CPU Vision `.strata` shard |
| Placement | `--moe-cache-fit --fit-target 1536` (6,337 MiB GPU expert cache) | `--vram-gib 14 --ram-gib 36 --cpu-experts 16` |
| Speculation | `--spec-type ngram-mod` | no draft decoding |
| Context / parallel | 262,144 / 1 | 262,144 / 1 |

Strata v0.8.6 was built from `dardeaw/strata-mxfp4-rdna` tag `v0.8.6` (commit `471b2c0`) for gfx1201; the only source change was linking `hipblaslt` in `engine/src/nemochonk/hip/CMakeLists.txt` for this RX 9070 build. The runtime keeps `STRATA_NO_UI=1` via a small local server patch so `/` stays 404, maps `LFM3_API_KEY` to `STRATA_API_KEY` in the environment only (no key in argv), and keeps the llama.cpp-specific watchdog timer disabled. The previous unit is saved at `mistral-nano.service.pre-strata-v086-20261229`.

An earlier Strata trial was rolled back after weak tool/code output and an out-of-memory combination with vision and FastWan. On v0.8.6 the draft-model path was also screened and rejected: it was slower on this setup and produced weaker tool/code output, so production uses plain no-draft decoding. The Ultra model plus CPU vision shard passed the full compatibility suite.

## Benchmark methodology

All measurements are local on the RX 9070 (16 GB VRAM) with the production sampling parameters: `temperature 1.0`, `top_p 1.0`, `min_p 0.005`, `reasoning_effort: none`. The production Nano unit was stopped only for the isolated runs; no live client workload was competing.

- **Strata v0.8.6:** isolated server on port 8090, two warmups, then three short prompts (prose, code, tools JSON) × three runs each, one repeat-copy request, and one ~47.5K-token depth prompt built from local Markdown files. That is 11 requests total; the nine short runs are summarized both as an overall mean and as per-category medians.
- **llama.cpp b13735 baseline:** seven-category suite with two runs per category (median reported), `--moe-cache-fit --fit-target 1536 --spec-type ngram-mod`, plus a 47,671-token needle-retrieval depth run.
- **Caveat:** the suites overlap on prose, code, tools JSON, repeat copy, and long-context depth, but run counts, sampling state, and depth prompt shapes differ. Treat this as an engine-level comparison, not a single-variable A/B. The three other llama.cpp categories (short chat, 4K context Q&A, and a native tool-call prompt) were not rerun in the isolated Strata suite.

## Short decode: parity with trade-offs

![Shared short workload chart: prose +10.5%, code -5.1%, tools JSON +9.8%, repeat copy +17.4% for Strata vs llama.cpp fit](images/workloads.png)

| Workload (short decode) | llama.cpp fit (median) | Strata v0.8.6 (median) | Delta |
| --- | ---: | ---: | ---: |
| Prose | 38.3 tok/s | **42.3 tok/s** | +10.5% |
| Code | 43.0 tok/s | 40.8 tok/s | −5.1% |
| Tools JSON | 44.2 tok/s | **48.5 tok/s** | +9.8% |
| Repeat copy * | 48.4 tok/s | **56.8 tok/s** | +17.4% |
| **All short runs** | **42.1 mean** (7 categories) | **42.5 mean** (9 runs) | **+1.0%** |

Strata medians are over three runs for prose, code, and tools JSON and one run for repeat copy; llama.cpp medians are over two runs per category. The Strata runs are noisy: tools JSON ranged from 27.8 to 52.0 tok/s (median 48.5, mean 42.77) and code from 31.4 to 48.4 tok/s (median 40.8, mean 40.2). The honest summary is parity with mixed per-category edges, not a clean sweep.

\* Repeat copy generated 394 tokens under Strata before EOS versus a 256-token cap in the llama.cpp run; treat the +17.4% as directional. On the three directly shared categories alone, the category-mean average is 42.5 tok/s for Strata versus 41.8 tok/s for llama.cpp.

## Long context and memory

![Long-context and VRAM chart: 47K prefill 2,147 vs 1,350 tok/s (+59%), 47K decode 52.2 vs 63.5 tok/s (-18%), minimum free VRAM 1.79 vs 1.11 GiB](images/depth.png)

The 47K depth run is where Strata separates. Isolated Strata prefill reached **2,146.8 tok/s** on a 47,529-token Markdown prompt versus **1,349.7 tok/s** on llama.cpp's 47,671-token needle prompt — **1.59× faster (+59.1%)**. Decode moved the other way: **52.2 vs 63.5 tok/s (−17.8%)**. Because the depth prompts are not identical, treat the size of the prefill gap as directional; the production needle test below confirms Strata handles the retrieval shape.

Memory improves in Strata's favor: compatibility sampling recorded a minimum of **1.79 GiB free VRAM** (peak 14.13 GiB used) versus **1.105 GiB** in the isolated llama.cpp fit run (production validation measured 1.142 GiB free; peak 14.82 GiB). That is about **+0.69 GiB more headroom** for the desktop, Z-Image, and the rest of the stack.

## Production validation

I switched the enabled `mistral-nano.service` to Strata and ran the smoke suite against port 8080:

| Check | Result |
| --- | --- |
| Text generation | pass, 0.276 s |
| Native tool call (`get_weather`) | pass, 0.978 s |
| CPU vision | pass, 8.43 s |
| 47,345-token long-context retrieval | pass, 55.5 decode / 3,221.7 prefill tok/s |
| Alias `mistral-5-nano` | present |
| Unauthenticated `/v1/models` | 401; authenticated 200 |
| Root UI `/` | 404 |
| Prometheus `/metrics` | 200, authenticated |
| API key in process args | absent |
| Minimum free VRAM (compatibility run) | 1.79 GiB |
| Ports | 8080 open; 8084 and 8090 closed |
| Watchdog | llama.cpp-specific watchdog disabled during Strata trial |

The 47,345-token production retrieval check is the same shape as the llama.cpp needle test and passed with the needle present and `finish_reason: stop`.

One trade-off is not shown in the decode charts: **cold start**. Strata took 104 s in the benchmark and 114 s in the compatibility validation to become healthy on a fresh server, versus 6.0 s for llama.cpp b13735. Restarts are noticeably slower; the saved rollback unit restores the llama.cpp configuration, and the llama.cpp watchdog should be re-enabled if rolling back.

## Takeaways

- **Strata v0.8.6 is a long-context and memory-headroom upgrade, not a short-decode upgrade** on this box: 42.5 vs 42.1 tok/s overall short mean, +59% prefill at 47K, and +0.7 GiB free VRAM.
- Shared short workloads are mixed: prose +10.5%, tools JSON +9.8%, repeat copy +17.4%, code −5.1%. With only three Strata runs per category, read this as parity with trade-offs.
- **No-draft decoding was the right call.** Drafting was slower and weaker on tools/code here; plain Ultra `.strata` passed the compatibility suite.
- **Mind the operational bill:** ~104–114 s cold start and the llama.cpp-specific watchdog disabled. Keep the previous unit for rollback and re-enable the watchdog when switching back.
- A faster engine is only usable if the rest of the stack survives: 47K needle retrieval, native tool calls, CPU vision, auth, `/` 404, and closed 8090/8084 were all verified on port 8080.
