---
title: "Radiance was faster. We shouldn't chase tokens per second."
date: 2026-12-27
lastmod: 2026-12-27
summary: "A fixed-budget RX 9070 comparison of NemoChonk GGUF and Radiance RDNA4: 111 versus 32 tok/s looked like an upgrade, but memory pressure, API compatibility, and real-world errors showed that a functional stack matters more."
cover:
  image: images/throughput.png
  relative: true
  hiddenInSingle: true
---

I tested Radiance RDNA4 against the existing NemoChonk Nano GGUF stack on my RX 9070. The short version: **Radiance looked like a large upgrade in the benchmark, but it was not a safe production upgrade for the work I needed to do.** I restored the previous Nano production afterward.

## The experiment

The comparison used the existing `UD-IQ3_XXS` GGUF target and Radiance 2.13.0 with `nemochonk-nano-iq2r-xl-mtp.rad`, TP1, host expert offload, and the same `mistral-5-nano` alias. These are different engines and model formats, not two interchangeable drops-in builds.

For the speed check, both servers received the same raw prompt with a 256-token cap. I used a warmup followed by three measured runs. Every measured response contained 256 tokens, ended with `finish_reason: length`, and had nonempty output.

| Configuration | Median end-to-end throughput |
| --- | ---: |
| Current GGUF stack | **31.87 tok/s** |
| Radiance RDNA4 | **111.48 tok/s** |

That is roughly **3.5×** the measured throughput. These are end-to-end request rates, including prompt processing, not isolated decode-only measurements. The different engine and quantization also mean this is not a controlled backend-only A/B test.

![Bar chart comparing 31.87 tok/s for the current GGUF stack with 111.48 tok/s for Radiance RDNA4](images/throughput.png)

## Why it could have looked like a good upgrade

The results had several signals that would normally justify a production move:

- The fixed-budget benchmark was dramatically faster.
- Isolated text generation, tool calling, and vision tests passed.
- The production validation preserved the alias and shared API authentication.
- A 47K-token retrieval check passed once the raw request used `ignore_eos: true`.

On paper, that was a tempting combination: much higher throughput, working multimodal and tool paths, and a compatible public interface.

## What the benchmark missed

![Infographic contrasting the promising benchmark signals with VRAM, API compatibility, and real-world production concerns](images/stack-check.png)

### The card was effectively full

During the Radiance run, `rocm-smi` reported about **16.9 GB used and only 187 MiB free** on the 16 GB-class card. That left essentially no headroom for another GPU workload. A faster model is not a useful production upgrade if it makes the rest of the stack impossible to run.

I did not run FastWan during the Radiance promotion, and I did not claim that Z-Image generation was validated there. Those omissions are exactly why a benchmark table is not enough.

### The API was not completely drop-in

Radiance required a separate engine and `.rad` model format. The raw long-context path also behaved differently: the default request returned an empty one-token completion, while `ignore_eos: true` allowed the retrieval check to pass. That is a compatibility issue to test explicitly, not a detail to hide behind a speed number.

### Real use produced errors

When I tested Radiance to resume work, **I got errors on the stack**. Those errors are the decisive result. A model can be fast and still be the wrong choice when it cannot support the work reliably.

I rolled back to the previous Nano production and revalidated the complete stack rather than treating the benchmark as proof of readiness.

## What the restored stack confirmed

The final Nano validation passed authentication, the alias, text generation, tool calls, vision, the raw benchmark, and 47K-token retrieval. After rollback:

- FastWan completed a video job in **41.4 seconds**.
- Z-Image produced a valid PNG.
- LFM3 returned a successful authenticated completion.

## The lesson

**We shouldn't chase tokens per second by itself.** Throughput is useful, but a production stack also needs memory headroom, API compatibility, working tools and vision, dependable long-context behavior, and error-free real workloads.

A benchmark can identify a candidate upgrade. It cannot declare one. The functional stack is the result that matters.
