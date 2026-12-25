---
title: "Mistral 5 Nano stops: what the HIP logs actually show"
date: 2026-12-25
lastmod: 2026-12-25
summary: "A stability follow-up to the HIP+Vulkan experiment: systemd stop timeouts, AMD MES/KFD errors, KV-cache and context failures, the updated single-slot HIP stack, and a fresh benchmark comparison."
cover:
  image: images/benchmark-vs.png
  relative: true
  hiddenInSingle: true
---

[The earlier HIP+Vulkan note](../2026-12-24-hip-vulkan-mistral-nano) documented a successful benchmark, not a stability guarantee. After Mistral 5 Nano began stopping, I checked the systemd and kernel logs. The service is healthy now, but the earlier failure chain is visible in the journal.

## What the logs show

### 1. Several stops were shutdown timeouts, not clean exits

The unit uses `TimeoutStopSec=20`, with systemd's stop-failure mode set to kill. During the December 24 tests, the journal recorded repeated `stop-sigterm timed out` messages followed by `SIGKILL`. This happened with both the HIP+Vulkan and Vulkan configurations, so the evidence does **not** support blaming HIP alone.

A particularly messy cycle occurred around 21:15. systemd reported that processes were still around after SIGKILL; the next server could not bind port 8080, exited with an HTTP server error, and was restarted automatically. That explains how a shutdown problem can look like a repeated stop/restart loop.

### 2. The kernel shows an AMD driver and memory-allocation failure

At 21:15:42, the kernel reported that the AMD GPU's MES could not respond to a TLB-invalidation message. Then, at 21:16:08 and 21:17:22, `llama-server` had page-allocation failures while inside the AMD KFD ioctl path. The strongest interpretation is a GPU-driver shutdown/restart problem under memory pressure, with the HIP/ROCm path exposed. The logs do not establish a HIP-specific decode crash.

### 3. Long prompts caused separate KV/context failures

The same logs also contain `failed to find free space in the KV cache`, `failed to prepare attention ubatches`, and `Context size has been exceeded`. One historical request reported 162,361 tokens against an available context of 131,072. Those errors explain rejected or stalled requests, but they are not the same thing as the service process stopping.

## What changed in the updated stack

The current unit is a different configuration from the one used for the benchmark in the previous post. It now uses the combined b13678 binary with:

- target and vision projector on `ROCm0`;
- one server slot (`-np 1`);
- `--n-cpu-moe 38` and `--ctx-size 262144`;
- `-ub 2048` and `-cram 4096`;
- an image-token cap of 1024;
- n-gram drafting (`--spec-type ngram-mod`, `n_min=1`, `n_max=3`).

Sampling remains `temp=1.0`, `top_p=1.0`, and `min_p=0.005`.

At the time of this check, the service had been active since 00:17 on December 25, health was 200, and systemd reported no automatic restarts for that invocation. That is a useful stability signal, but it is not proof that the configuration is permanently stable. Also, the earlier benchmark used `-ub 8192`, `-cram 1024`, a projector on `Vulkan0`, and no n-gram draft; its numbers should not be presented as measurements of the current unit.

## Current-stack benchmark

![Benchmark versus chart comparing the current stack with the original Vulkan and HIP+Vulkan results; the current stack includes n-gram drafting](images/benchmark-vs.png)

I ran two fresh isolated instances of the current unit on port 8090, using the same prompts, seeds, and production sampling as the original benchmark. The first run included the depth and repeat tests; the confirmation repeated the short and repeat tests. Production was stopped only for each isolated run and was restored afterward with health 200.

| Measurement | Original Vulkan | Original combined HIP+Vulkan, no draft | Current updated stack, n-gram draft |
| --- | ---: | ---: | ---: |
| Short decode mean, 18 runs | 27.06 tok/s | 26.64 tok/s | **28.19 tok/s** |
| Short decode median, 18 runs | 27.14 tok/s | 27.38 tok/s | 27.76 tok/s |
| Short prefill mean, first 9-run run | 31.6 tok/s | 64.0 tok/s | 66.1 tok/s |
| Depth prefill, 47,539 tokens | 417.6 tok/s | 847.5 tok/s | **851.5 tok/s** |
| Depth decode | 25.08 tok/s | 25.28 tok/s | 25.08 tok/s |
| Repeat prefill, 163 tokens | 68.2 tok/s | 153.9 tok/s | 148.6 full / 128.0 confirm |
| Repeat decode, 512 tokens | 27.04 tok/s | 27.39 tok/s (confirm) | 34.71 full / 35.10 confirm |
| RX 9070 VRAM used / free during run | 7,580 / 8,724 MB | 9,530 / 6,774 MB | 10,943 / 5,361 MB full; 10,795 / 5,509 MB confirm |

At face value, the current stack's short decode mean is 5.8% above the original combined run, while depth prefill is essentially unchanged (+0.5%). **This is not a controlled backend comparison.** The current unit also changes the prompt batch, KV-cache allocation, CPU MoE count, and projector placement, and it enables n-gram drafting. Drafting was present on 16 of the 18 short runs with 81.4% mean acceptance; repeat acceptance was 99.1–99.6%. The repeat decode gain is therefore especially confounded.

The current run also used about 1.41 GB more RX 9070 VRAM than the original combined benchmark, so FastWan coexistence margin should be rechecked before treating this as a production recommendation. A no-draft run with the other current flags held constant is needed to isolate the backend effect.

## Conclusion

The immediate failure chain was **memory pressure + GPU-driver shutdown behavior + systemd's forced kill**, with a secondary port-bind/restart failure. Long-context KV exhaustion was a separate request-level problem. HIP is part of the observed MES/KFD path, but Vulkan also had stop timeouts, so switching backends alone is not a justified fix.

This investigation did not change the service configuration. The next useful test is to keep one Nano server resident at a time, avoid concurrent model/FastWan loads during shutdown testing, and capture both the user journal and kernel journal if the timeout recurs. The original HIP post remains the benchmark record; this note is the stability follow-up.
