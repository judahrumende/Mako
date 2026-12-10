# OpenRouter GLM 5.3 Flash cutover

## Routing decision

The [OpenRouter endpoint catalog](https://openrouter.ai/api/v1/models/z-ai/glm-5.3-flash/endpoints) lists the model alias and its dated snapshot. Prices below are the listed USD per million tokens on December 5, 2026.

| Route | Uncached input | Output | Cache reads |
| --- | ---: | ---: | ---: |
| Relace FP4, synchronous | $0.0356 | $0.0815 | $0.0300 |
| Pareto Inference NVFP4, synchronous | $0.0375 | $0.1250 | $0.0075 |
| Wafer US, synchronous | $0.0420 | $0.1840 | $0.0410 |
| Near AI, TEE | $0.0800 | $0.5000 | $0.0120 |
| Together, batch | $0.0230 | $0.0680 | $0.0090 |

Relace has the lowest listed uncached input and output rates for synchronous requests and supports tools and structured responses. Pareto may cost less when cache hits are high. At three input tokens per output token, its listed rates break even at about 67% cached input. That ratio is an example, not a measured workload. The app resends instructions, tool definitions, history, and tool results, so input is expected to dominate token count. The usage ledger records input, output, and cache hits to check that assumption on real workloads.

The [batch route](https://openrouter.ai/api/v1/models/z-ai/glm-5.3-flash:batch/endpoints) has lower nominal prices but its asynchronous completion window does not fit sequential tool calls or the current job deadline. Use synchronous Chat Completions. Pin Relace and its published input/output rates to prevent more expensive routes. Reuse the prompt prefix, disable reasoning generation, and retain the existing per-call and per-job token bounds.

## Implementation plan

1. Replace provider dispatch and credential probes with OpenRouter. Keep historical usage and job state. Read old configurations against the new provider, without trying old keys or enabling previously manual agents for unattended dispatch.
2. Reuse the existing setup wizard and `DESIGN.md` controls. The first setup defaults to a Chief of Staff, one private key, and manual job dispatch. An owner can open a completed worker proposal in the same wizard. Require a separate capped key per worker to preserve credential and spending isolation.
3. Verify the paid request contract against a loopback fixture. Verify browser creation and proposal review in disposable state. Check the saved file mode, missing-key recovery, and no automatic job creation.
