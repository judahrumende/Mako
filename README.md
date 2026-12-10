# Archipelago

Archipelago runs independent Automatons as scheduled local processes. Each agent has its own goals, inbox, memory, SQLite database, and workspace. Up to four workers can run at the same time, with one active job per agent. The supervisor makes no model calls itself.

Archipelago uses paid GLM 5.3 Flash through OpenRouter. Set up the first agent as Chief of Staff with one capped OpenRouter key. The Chief of Staff can propose specialist workers. Review a proposal to prefill worker setup, then supply a separate capped key and create the worker.

## Start with an offline fixture

Use Node 22 and the pinned pnpm `10.28.1` from the checkout root.

```sh
./scripts/archipelago.sh --help
pnpm typecheck
pnpm test
node scripts/verify-standalone.mjs --fleet
```

The fixture uses a loopback server and temporary state directories. It queues jobs for 20 agents and checks that independent workers overlap without running more than one job per agent or exceeding four active workers. It does not use your OpenRouter account.

Use `node dist/index.js` from the checkout or `archipelago` after installing the runtime package. Run `archipelago --help` for commands. See the [operator guide](DOCUMENTATION.md) for the two-agent pilot, state import, and rollback.

## Local dashboard and invoices

On a Mac, double-click **Start Archipelago.command**. In Terminal, run `./scripts/archipelago.sh dashboard`. If it cannot start, open **Setup Help.html** for a guided fix that works without Node or internet. The [local dashboard](http://127.0.0.1:4173) starts on port 4173 by default. Setup saves the OpenRouter key separately from the workspace and does not queue a job. See [provider setup and migration](DOCUMENTATION.md#configure-a-local-agent) for spending limits and how to enable paid runs.

Open **Jobs → New job** or choose **Run a job** on an agent’s Overview. **Try a sample** runs entirely in the browser with example text. **Use my agent** needs the dashboard started with explicit supervised inference enabled (`ARCHIPELAGO_ALLOW_PAID=1 ./scripts/archipelago.sh dashboard`) and your existing provider configuration. Review the input and choose **Start job**. The dashboard draft sends only the reviewed task and agent instructions to the configured model provider. It cannot use tools or schedule another job. Open a job to follow its progress and view, copy, or download its result.

Use **Finance → Invoices** to issue AUD invoices and confirm Westpac deposits, and **Finance → Purchases** to review requests. Customers pay your bank directly. You pay approved purchases at the merchant’s checkout. Use `archipelago revenue --agent ID` to list confirmed receipts or `archipelago revenue` to inspect the fleet purchase budget.

Open **Work → Try a sample** to compare two example price lists without a provider key, account, or payment. In **Work**, use **Start with my files** for a USD supplier audit. Archipelago records customer payment after you check it in your invoice or bank service. These USD orders are separate from the AUD **Money** ledger.

Under **Work → Practice a customer order**, use example files and simulate a payment to see the verified report. Practice stays in memory, expires, and never enters the revenue ledger. Under **Finance → Goals → Locked USD goals**, start the fixed deadlines only when you intend to track actual sales. The clock counts eligible recorded USD customer receipts, not practice payments or AUD bank deposits. The dashboard keeps both the amount confirmed by each deadline and the result after later verified payments or refunds. If a deadline is missed or cannot be verified, new discretionary purchase approvals and proposed business workers pause.

On Apple Silicon, build an unsigned local test disk image with `sh scripts/package-macos.sh NEW_OUTPUT_DIRECTORY`. The app inside includes Node and its dependencies. This image is for local testing. A public download requires Developer ID signing and notarization.

## License

Archipelago continues the original MIT-licensed Automaton project. See [LICENSE](LICENSE) for the original copyright notice.
