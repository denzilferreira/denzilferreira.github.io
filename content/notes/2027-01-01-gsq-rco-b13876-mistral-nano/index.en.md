---
title: "Mistral 5 Nano in 2027: GSQ-RCO IQ3_XXS, b13876, and 82 tok/s on an RX 9070"
date: 2027-01-01
lastmod: 2027-01-01
summary: "The production stack moves to llama.cpp b13876 and the official ISTA-DASLab GSQ-RCO IQ3_XXS checkpoint: 82.3 tok/s steady decode (+16% on the matched test), 1,309 tok/s 47K prefill (+15%), 37 GB on disk, 256K context, and the rest of the local stack rebalanced around Nano."
cover:
  image: images/benchmark.png
  relative: true
  hiddenInSingle: true
---

![Matched benchmark chart: UD-IQ3_XXS to GSQ-RCO IQ3_XXS raised fixed-budget decode from 70.84 to 82.33 tok/s and 47K prefill validation from 1,133.6 to 1,308.8 tok/s](images/benchmark.png)

The production Mistral 5 Nano service now runs **llama.cpp b13876** (`1.3.0-dev`, commit `6ea86e8`) with the official **ISTA-DASLab GSQ-RCO IQ3_XXS** checkpoint. On the same runtime, flags, and 262,144-token context, swapping `UD-IQ3_XXS` for `GSQ-RCO IQ3_XXS` raised steady fixed-budget decode from **70.84 to 82.33 tok/s (+16.2%)** and the 47K retrieval validation prefill from **1,133.6 to 1,308.8 tok/s (+15.5%)**. The model also shrank from 41.4 GB to 37.01 GB on disk, which let `--moe-cache-fit` put **33% of the experts in a 7,236 MiB GPU cache** instead of 26% in 6,337 MiB.

The client-facing surface is unchanged: API-key auth, alias `mistral-5-nano`, `/` returning 404, Prometheus metrics, native tool calls, streaming, vision at 384 and 1024, 47K needle retrieval, and the full 262,144-token context all pass. The RX 9070 keeps about 1.1 GiB free because the rest of the local stack no longer competes for it: Z-Image runs on the iGPU, LFM3 Audio and Kokoro run on CPU, and FastWan remains stopped and disabled.

This note covers the llama.cpp production line. The [Strata v0.8.6 trial](../2026-12-29-strata-v086-mistral-nano) is documented separately and its rollback configuration stays on disk.

## The new production stack

![Stack diagram: Mistral 5 Nano on the RX 9070 under ROCm0 with a 7,236 MiB expert cache; vision and Z-Image on the Raphael iGPU; experts mmapped from system RAM; LFM3 Audio and Kokoro on CPU; FastWan disabled](images/stack.png)

| Layer | Production configuration |
| --- | --- |
| Model | Mistral 5 Nano (NemoChonk Nano 95B-A7B Preview) |
| Weights | ISTA-DASLab GSQ-RCO IQ3_XXS, 37,009,231,456 bytes, SHA-256 verified |
| Runtime | llama.cpp b13876, commit `6ea86e8`, custom HIP+Vulkan build (`gfx1201;gfx1036`) |
| Placement | Target on `ROCm0`; expert cache on GPU, experts in host RAM via `-cmoe` and `mmap` |
| Fit | `--moe-cache-fit --fit on --fit-target 1536 --load-mode mmap` selected 7,236 MiB GPU cache (33%) |
| Context | `--ctx-size 262144`, `-np 1`, q8_0 K/V cache |
| Batching | `-ub 4096` |
| Speculation | `--spec-type ngram-mod`, `n_min=1`, `n_max=3`; built-in MTP tested and rejected |
| Vision | Q8_0 `mmproj` on `Vulkan0` (iGPU), `--image-max-tokens 512` |
| Cache | `-cram 4096`, 128 GiB disk prompt cache, `--cache-reuse 256` |
| Sampling | temperature 1.0, top-p 1.0, min-p 0.005 |
| API and ops | Port 8080, alias `mistral-5-nano`, `--api-key-file`, CORS `localhost`, `--no-ui`, `--metrics`, progress watchdog |
| Other services | Z-Image Turbo Q4_K on iGPU/`Vulkan0` (8083); LFM3 Audio 2B CPU-only (8081); Kokoro-82M CPU (8082); FastWan inactive and disabled (8084 closed) |

The important operational difference is that **the RX 9070 now belongs to Nano**. Z-Image moved to the Raphael iGPU with `--offload-to-cpu` and a five-minute weight-residency TTL; image jobs take about three minutes for 512x512 at 8 steps, but they do not reclaim the RX 9070. LFM3 Audio runs with `-ngl 0 --device none --no-mmproj-offload --no-op-offload` so its 2B audio model and projector stay in host RAM. Kokoro was already CPU-only. Stopping and disabling FastWan closed port 8084 and removed the last service that needed RX 9070 VRAM besides Nano.

## Why GSQ-RCO IQ3_XXS

I used the official ISTA-DASLab GSQ-RCO files, not the lookalike `EngineeringWithJay/...RCO-alloc-GGUF` builds. Those are stock `llama-quantize` approximations with RCO-style allocation names rather than the GSQ weights. The official IQ3_XXS point is 37.01 GB with 99.8% benchmark recovery, between IQ2_S (34.05 GB, 98.7%) and IQ3_S (39.97 GB, 99.9%). At 99.8% recovery, IQ3_XXS was the better trade than giving up another 1.3 points for 3 GiB with IQ2_S, or paying 3 GiB more for IQ3_S.

The checkpoint was hash-verified before use:

```text
2cf406d8e2e4d1ac09012c77a5e47a0933ff91d2a80b174dffa053b067285276
```

Its tokenizer metadata matches the previous checkpoint for the `nemochonk` architecture: BOS `1` (`<s>`), EOS `2` (`</s>`), padding `11` (`<pad>`), `add_bos_token=true`, `add_eos_token=false`. The chat template is shorter than the Unsloth one (4,958 versus 10,060 bytes), so I did not assume compatibility: chat, tool, streaming, and vision paths were all part of the validation suite.

The more useful difference is in the MoE fit. Because the model is 4.4 GB smaller, the same `--fit-target 1536` calculation needs less room for model weights and puts more of the experts into the GPU cache:

```text
common_moe_cache_fit: MoE cache arguments, 31224 MiB of experts in the CPU:
common_moe_cache_fit:   experts in the CPU     : all, as -cmoe
      (the model needs 38469 MiB, the devices have 16090 MiB free)
common_moe_cache_fit:   --moe-cache-mib        : 7236
      (16090 free - 2516 model - 1416 context - 3312 compute - 1536 margin - 72)
common_moe_cache_fit:   --moe-cache-host-mib   : 0 (the host experts fit in the RAM)
common_moe_cache_fit: the cache holds 33% of the experts in the CPU
```

Compare that with the previous checkpoint under the same flags: 35,520 MiB of host experts, a 43,664 MiB model footprint, and a 6,337 MiB GPU cache holding 26% of the experts. `--moe-cache-cpu-share` stays at `0.00`; the fit log notes it can be measured with `scripts/moe-cache-tune.py`, but this rollout kept the default.

## Matched benchmark: +16% decode, +15% prefill

The cleanest comparison in this change is the decode test. Both sides used the same llama.cpp b13876 binary, the same production flags, the same 262,144-token context, and the same 256-token raw completion request with `ignore_eos` enabled so neither side could stop early. Only the GGUF checkpoint changed.

Before promotion, the warm production baseline ran 70.78, 70.89, and 70.84 tok/s, with a 69.82 tok/s warmup: **70.84 tok/s median**. After promotion, the first request on the fresh server was cold at 41.29 tok/s, then 53.58, 62.70, 73.71, 79.68, and finally 82.38 and 82.33 tok/s as the mmap page cache warmed up: **82.33 tok/s steady-state median** on the last three runs. The isolated ten-run GSQ-RCO test settled higher still, with a last-five median of **82.71 tok/s** and peak **82.74 tok/s**. The slow first requests are page-cache warmup, not a throughput regression.

| Measurement | UD-IQ3_XXS (before) | GSQ-RCO IQ3_XXS (after) | Delta |
| --- | ---: | ---: | ---: |
| Fixed-budget steady decode | 70.84 tok/s | **82.33 tok/s** | **+16.2%** |
| 47K retrieval prefill (validation) | 1,133.6 tok/s | **1,308.8 tok/s** | **+15.5%** |
| Model file | 41.4 GB | **37.01 GB** | −4.4 GB |
| Host experts in fit | 35,520 MiB | **31,224 MiB** | −4,296 MiB |
| GPU expert cache | 6,337 MiB (26%) | **7,236 MiB (33%)** | +899 MiB |
| Free RX 9070 VRAM | 1,142 MiB | **1,150 MiB** | ~unchanged |

The prefill delta is a single validation pass on each side, both on the same 47,355-token retrieval prompt, so treat the exact percentage as directional. Decode is the matched comparison. In the production validation suite, warm chat decode with n-gram drafting reached 74.25 and 80.30 tok/s, accepting 83 of 84 and 87 of 87 drafts; the raw fixed-budget test reaches the higher 82 tok/s plateau.

![Decode progression timeline: original Vulkan 27.1 tok/s, HIP+Vulkan 26.6, fit-selected MoE cache 42.1, and b13876 with GSQ-RCO IQ3_XXS 82.3, with a note that the milestones used different suites](images/timeline.png)

## b13876 and what stayed out

llama.cpp b13876 was built from source for this machine with HIP+Vulkan support for `gfx1201;gfx1036` and installed alongside the earlier runtimes. It brings built-in NemoChonk MTP support (`--spec-type draft-mtp`) and recurrent rollback, so I tested MTP before deciding whether to replace n-gram speculation. It was a clear regression on this stack: the MTP trial landed around **13.2 tok/s** against roughly **42.9 tok/s** for the n-gram baseline, with about 70% draft acceptance. The MoE draft head still streams experts on this `-cmoe` configuration, and the extra draft work costs more than the accepted tokens save. Production keeps `ngram-mod`.

The API hardening from December stays as it was: API key comes from `--api-key-file`, CORS is restricted to `localhost`, the web UI is disabled so `/` returns 404, Prometheus metrics are on, and the 30-second progress watchdog remains active. No API key appears in process arguments.

## Validation and caveats

The isolated candidate and the promoted production unit both ran the full validation suite:

| Check | Result |
| --- | --- |
| Authenticated `/v1/models` | 200, alias `mistral-5-nano` present |
| Unauthenticated `/v1/models` | 401 |
| Root `/` | 404 |
| Prometheus `/metrics` | 200, authenticated |
| Native tool call (`get_weather`) | pass |
| Streaming | 65 data chunks, complete |
| Vision, 384 and 1024 inputs | pass, both answered `Red` |
| 47K needle retrieval | pass, needle present, 47,355 prompt tokens |
| Context and slots | `n_ctx_slot = 262144`, `total_slots = 1` |
| Startup, isolated runs | healthy in 12–19 s |
| Production RX 9070 VRAM | 15,154 MiB used, 1,150 MiB free |
| Ports | 8080, 8081, 8082, 8083 listening; 8084 and 8090 closed |
| Services | Nano, Z-Image, LFM3 Audio, and watchdog active; FastWan inactive and disabled |

One caveat is specific to raw completions. On `/v1/completions` without a chat template and without `ignore_eos`, the GSQ-RCO checkpoint emitted EOS after 10 tokens on the probe prompt (`finish_reason: stop`, text `" Use a diagram to illustrate the scattering process."`). With `ignore_eos` every fixed-budget run generated all 256 tokens, and all chat, tool, streaming, vision, and retrieval tests passed. If you have a client that sends raw completions and relies on long unconstrained continuations, test that path; for chat and agent traffic the chat template applies and this did not appear.

The other caveat is that the chat template is not the same as the Unsloth checkpoint's. The functional tests cover the request shapes this box serves, but a prompt that depends on exact system-prompt serialization is worth re-checking if it was tuned for the old template.

Rollback is preserved: the previous unit was saved as `mistral-nano.service.before-gsq-rco-iq3-xxs-20270101-134425`, the Unsloth `UD-IQ3_XXS` file is still on disk, and the unit change touched only the model path and the description/documentation lines. All flags, authentication, caching, alias, and service hardening remain identical.

## Takeaways

- **GSQ-RCO IQ3_XXS is a real win on this stack, not just a smaller file.** On the same b13876 runtime and flags, steady decode rose **70.84 → 82.33 tok/s (+16.2%)**, 47K prefill validation rose **1,133.6 → 1,308.8 tok/s (+15.5%)**, and the smaller checkpoint let fit move more experts onto the GPU without taking VRAM from the rest of the box.
- **The fit interaction is the second half of the gain.** A 4.4 GB smaller model changed `--moe-cache-fit` from a 6,337 MiB cache holding 26% of experts to a 7,236 MiB cache holding 33%, while host experts dropped by 4.2 GiB.
- **One GPU, one primary tenant.** Z-Image on the iGPU, LFM3 Audio and Kokoro on CPU, and FastWan disabled keep Nano at ~15.2 GiB used with ~1.1 GiB free on the RX 9070.
- **MTP still loses to n-gram here.** b13876 has built-in NemoChonk MTP, but on this `-cmoe` setup it was no match for `ngram-mod`; testing the feature is not the same as adopting it.
- **Re-run the whole contract after a model swap.** Auth, `/` 404, metrics, streaming, tool calls, two vision sizes, 47K retrieval, 262K context, and closed staging ports all had to pass—and a raw-completion caveat is exactly the kind of thing a benchmark-only check would miss.
