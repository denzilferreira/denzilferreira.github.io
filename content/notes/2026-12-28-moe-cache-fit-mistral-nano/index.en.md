---
title: "Fit-selected MoE cache: 43% faster Mistral 5 Nano decode on an RX 9070"
date: 2026-12-28
lastmod: 2026-12-28
summary: "Replacing a hand-tuned --n-cpu-moe 32 with llama.cpp b13735's --moe-cache-fit and --fit-target 1536 lifted Mistral 5 Nano from 29.3 to 42.1 tok/s mean decode on the RX 9070, while keeping ~1.1 GiB free VRAM, 262K context, tools, vision, and 47K retrieval."
cover:
  image: images/benchmark.png
  relative: true
  hiddenInSingle: true
---

![Benchmark chart: manual --n-cpu-moe 32 at 29.3 tok/s versus fit-selected MoE cache at 42.1 tok/s mean decode across seven categories](images/benchmark.png)

[The HIP + Vulkan build](../2026-12-24-hip-vulkan-mistral-nano) made prefill fast enough to use interactively, but decode stayed around 29 tok/s. That is the ceiling of streaming experts from system RAM on this 95B-A7B MoE: the GPU held the attention and dense layers, and `--n-cpu-moe 32` put six MoE layers on the RX 9070 and left the rest on the CPU. The split was hand-tuned, not measured by the runtime.

llama.cpp **b13735** adds a different approach: keep all experts in host memory (`-cmoe`) but size a **GPU expert cache** automatically, using `--moe-cache-fit` and `--fit-target`. On the same model, context, sampling, and backend, replacing the manual `--n-cpu-moe 32` with that combination raised mean decode across seven workload categories from **29.3 to 42.1 tok/s (+43%)**, while keeping more than 1 GiB of VRAM free.

## The configuration change

Only the placement flags changed. The 262,144-token context, q8_0 KV cache, `-ub 2048`, `--spec-type ngram-mod`, multimodal projector on `Vulkan0`, and API hardening stayed the same.

```diff
- --n-cpu-moe 32 --n-gpu-layers 99
+ --n-gpu-layers 99 \
+ --moe-cache-fit --fit on --fit-target 1536 --load-mode mmap
```

At startup, `--moe-cache-fit` measures the model and device and picks the cache size itself:

```text
common_moe_cache_fit: MoE cache arguments, 35520 MiB of experts in the CPU:
common_moe_cache_fit:   experts in the CPU     : all, as -cmoe
      (the model needs 43664 MiB, the devices have 16090 MiB free)
common_moe_cache_fit:   --moe-cache-mib : 6337
      (16090 free - 3415 model - 1416 context - 3312 compute - 1536 margin - 72,
       at most the 36048 MiB of host weights)
common_moe_cache_fit: same as: -cmoe --moe-cache-mib 6337
      --moe-cache-cpu-share 0.00 -lm mmap -t 8 -tb 8 -ub 2048
```

That is a **6,337 MiB GPU cache holding about 26% of the experts**, with the other 74% remaining mmapped in host RAM. `--moe-cache-cpu-share` stays at `0.00`; `--load-mode none` could pin much more of the 39 GB model in RAM than this 61 GB host should spare, so `mmap` remains the safe choice.

## Benchmark

Method: stop only the Nano service, start a fresh server on an isolated port, warm it up, and run the production sampling parameters. Each category is the median of two runs, using the same seven prompts and seeds on both configurations. The 47,671-token needle prompt was added to the fit run as a long-context check.

| Category (median decode) | Manual `--n-cpu-moe 32` | Fit-selected MoE cache | Delta |
| --- | ---: | ---: | ---: |
| Chat, short | 25.19 tok/s | **38.29 tok/s** | +52.0% |
| Code | 27.70 tok/s | **42.99 tok/s** | +55.2% |
| Context Q&A, 4K | 32.73 tok/s | **38.76 tok/s** | +18.4% |
| Prose | 25.92 tok/s | **38.30 tok/s** | +47.8% |
| Repeat copy | 34.58 tok/s | **48.39 tok/s** | +39.9% |
| Tool call | 29.17 tok/s | **43.61 tok/s** | +49.5% |
| Tools JSON | 30.06 tok/s | **44.16 tok/s** | +46.9% |
| **Mean across categories** | **29.34 tok/s** | **42.07 tok/s** | **+43.4%** |
| Minimum free VRAM | 1.785 GiB | 1.105 GiB | −0.68 GiB |
| Peak VRAM | 14.14 GiB | 14.82 GiB | +0.68 GiB |
| 47,671-token needle | not run | **pass** (63.5 tok/s decode) | — |

Every category got faster, not just repetitive or structured output. The biggest gains landed in the everyday categories — short chat, code, prose, tool calls, and JSON — which is exactly where the manual split had been leaving performance on the table. `ngram-mod` was already enabled on both sides, so the delta is placement and cache behavior, not speculation.

![Grouped bar chart: fit-selected cache versus manual --n-cpu-moe 32 for each of seven decode categories, with percentage gains on the right](images/categories.png)

The fit run also passed a 47,671-token retrieval test and a vision request on `Vulkan0` (13.1 s wall time for 374 prompt tokens and 121 generated tokens; image encoding remains the slow part on the iGPU).

## Why 1536 MiB of fit target?

The tuning knob was `--fit-target`, which is the free-VRAM margin the fit calculation reserves. I screened a few values in isolation, all with the same 262,144 context. The points below are single-run screening except for the manual baseline and the selected `1536` candidate, which used two runs per category.

| Candidate | Mean category decode | Min free VRAM | ~1 GiB headroom |
| --- | ---: | ---: | :---: |
| Manual `--n-cpu-moe 32` | 29.34 tok/s | 1.785 GiB | pass |
| Fit auto-placement only, target 1024 | 28.42 tok/s | 0.784 GiB | fail |
| `--moe-cache-fit`, margin 1280 | 38.63 tok/s | 0.936 GiB | fail |
| **`--moe-cache-fit`, margin 1536** | **42.07 tok/s** | **1.105 GiB** | **pass** |
| Fit auto + `--fit-ctx 262144` | 28.71 tok/s | 1.565 GiB | pass |
| Fit auto + `--fit-ctx 65536` | 30.59 tok/s | 1.194 GiB | pass |

![Scatter chart: mean category decode versus minimum free RX 9070 VRAM for each candidate; the fit-selected 6337 MiB cache is fastest while staying right of the 1 GiB headroom line](images/headroom.png)

The fit calculation subtracts the 1536 MiB margin from the device's free memory, then the runtime's actual peak lands lower than the model estimate: the isolated run measured **1.105 GiB free**, and the later production validation measured **1.142 GiB free**. Both clear the 1 GiB target. Dropping the margin to 1280 MiB left only 0.936 GiB free during the run, less headroom than Z-Image and the desktop need to coexist safely.

### What about `--fit-ctx`?

The new `--fit-ctx` flag sets a lower bound for automatic context reduction when `--ctx-size` is omitted. I tested whether letting fit shrink the context would leave room for a better layer split or a better cache.

It does not help here. `--fit-ctx` only works with automatic placement: adding an explicit `--n-gpu-layers 99` makes fit abort because it cannot reduce layers. It also does not combine cleanly with `--moe-cache-fit` at `-np 1`: with context omitted, the MoE-cache fit path measures the model's full 1M trained context, finds it does not fit, and gives up. The clean `--fit-ctx` runs therefore had to drop the MoE expert cache entirely.

At `--fit-ctx 262144`, fit reduced context from 1,048,576 to 262,144, placed 41 layers with 33 overflowing to CPU, left 1.565 GiB free, and passed the 47K needle — at **28.7 tok/s**, slower than the old manual baseline. Even at `--fit-ctx 65536`, where fit left 31 layers overflowing, decode only reached **30.6 tok/s** while giving up three quarters of the context window. The expert cache is doing the heavy lifting; shrinking context cannot replace it.

## Production validation

I backed up the pre-fit unit, switched the production service to the selected flags, and ran the full smoke suite against port 8080:

| Check | Result |
| --- | --- |
| Text generation | pass, 1.16 s |
| Tool call (`get_weather`) | pass, 2.88 s |
| Vision (`CHONK-7319-LIME`) | pass, 11.79 s |
| 47,341-token long-context retrieval | pass, 36.07 s |
| Alias `mistral-5-nano`, port 8080 | present / listening |
| Auth: unauthenticated `/v1/models` | 401 |
| CORS: disallowed origin | 403 |
| UI disabled: `/` | 404 |
| Prometheus `/metrics` | 200, spec counters present |
| API key absent from argv | confirmed (`--api-key-file`) |
| Peak VRAM | 14.78 GiB |
| Minimum free VRAM | **1.142 GiB** |
| Watchdog | active, healthy, no stalls |

The rest of the stack was left alone: Z-Image still runs on `--backend Vulkan0`, LFM3 Audio and the Nano watchdog remain active, FastWan stays stopped and disabled for rollback, and port 8084 stays closed.

## Takeaways

- On this 95B MoE with 16 GB of VRAM, **letting llama.cpp size the GPU expert cache beat hand-tuning `--n-cpu-moe` by 43% mean decode** across real request shapes.
- The fit log tells you exactly what it selected. Check `--moe-cache-mib` and the resulting minimum free VRAM instead of assuming the target margin equals runtime headroom.
- Keep `mmap` unless you have enough host RAM to pin the model; the expert cache is useful, pinning 39 GB of weights is a different trade.
- `--fit-ctx` is a context-floor tool, not a placement upgrade. On this machine it was slower than `--moe-cache-fit` at every context size worth keeping.
- The unglamorous part matters: validate text, tools, vision, long context, auth, CORS, metrics, and coexistence after the switch. A faster decode loop is only an improvement if the rest of the stack still works.
