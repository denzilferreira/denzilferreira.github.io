---
title: "Mistral 5 Nano stops: what the HIP logs actually show"
date: 2026-12-25
lastmod: 2026-12-25
summary: "A stability follow-up to the HIP+Vulkan experiment: systemd stop timeouts, AMD MES/KFD errors, KV-cache and context failures, and the updated single-slot HIP stack."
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

## Conclusion

The immediate failure chain was **memory pressure + GPU-driver shutdown behavior + systemd's forced kill**, with a secondary port-bind/restart failure. Long-context KV exhaustion was a separate request-level problem. HIP is part of the observed MES/KFD path, but Vulkan also had stop timeouts, so switching backends alone is not a justified fix.

This investigation did not change the service configuration. The next useful test is to keep one Nano server resident at a time, avoid concurrent model/FastWan loads during shutdown testing, and capture both the user journal and kernel journal if the timeout recurs. The original HIP post remains the benchmark record; this note is the stability follow-up.
